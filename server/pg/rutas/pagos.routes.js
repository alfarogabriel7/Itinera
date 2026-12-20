// /api/pagos (cobros al cliente) en Postgres. Mismo comportamiento que server/routes/pagos.routes.js.
//
// Regla de operación: cualquier usuario de la empresa puede consultar la cuenta
// de una reservación y registrar el abono del cliente. Cada abono guarda quién
// lo capturó (`agente`) y queda en la bitácora; cancelarlo es exclusivo del Administrador.
import { Router } from 'express';
import { and, asc, desc, eq, gt, gte, lt, lte, or, inArray, sql, sum } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import { reservaciones, clientes, agentes, empresas, pagos } from '../../../database/pg/esquema.js';
import { registrarCambios, registrarEvento } from '../../../database/pg/bitacora.js';
import { validarPago, limpiarReferencia, cargarComprobantes, cargarComprobante, aApi } from '../../../database/pg/modelos/pagos.js';
import { logoDe } from '../../../database/pg/modelos/empresas.js';
import { requiereAutorizacion, porAutorizarCliente, crearSeguimientoAutorizacion, rechazarPago } from '../autorizaciones.js';
import { refrescarCobroAutomatico } from '../pendientesAutomaticos.js';
import { completarTerminadas, reactivarSiTieneSaldo } from '../estatusReservacion.js';
import { condicionCartera } from '../cartera.js';
import {
  condicionEmpresa, condicionPorAgente, perteneceAlAlcance, sinSuperAdmin, busqueda, usuarioDeLaSesion,
  errorHttp, idValido, paginar, count,
} from '../tenant.js';
import { leerPaginacion, sobre } from '../../utils/paginacion.js';
import { DESFASE_MX, fechaDelPago, fechaCortaMx } from '../../utils/fechas.js';

// El pendiente automático de cobro es secundario: si falla, el abono ya quedó.
const refrescarCobro = (idReservacion) =>
  refrescarCobroAutomatico(idReservacion).catch((err) => console.error('No se pudo refrescar el pendiente de cobro:', err.message));

const router = Router();

router.use(sinSuperAdmin('El rol superAdmin no puede consultar ni registrar pagos de las empresas.'));

// Redondeo a centavos para que la suma de decimales no deje saldos como 0.0000001.
const aCentavos = (n) => Math.round(Number(n) * 100) / 100;
const DIA = 24 * 60 * 60 * 1000;
const TOLERANCIA = 0.005;
const MSG_SALDO_CAMBIO = 'El saldo de la reservación cambió mientras capturabas (otro usuario registró un movimiento). Revisa el saldo e intenta de nuevo.';

const COLUMNAS_AGENTE = { id: agentes.id, nombre: agentes.nombre, userId: agentes.userId };
const agentePoblado = (a) => (a?.id ? { _id: a.id, nombre: a.nombre, userId: a.userId } : null);

// Pagos con el capturista poblado y los metadatos del comprobante.
async function conAgente(where, { orden, limite, saltar } = {}) {
  let consulta = db().select({ p: pagos, agente: COLUMNAS_AGENTE }).from(pagos)
    .leftJoin(agentes, eq(agentes.id, pagos.agenteId)).where(where).orderBy(...orden);
  if (limite !== undefined) consulta = consulta.limit(limite).offset(saltar);
  const filas = await consulta;
  const comprobantes = await cargarComprobantes(db(), filas.map((f) => f.p.comprobanteId));
  return filas.map((f) => aApi(f.p, { agente: agentePoblado(f.agente), comprobante: comprobantes.get(f.p.comprobanteId) }));
}
const unoConAgente = async (id) => (await conAgente(eq(pagos.id, id), { orden: [asc(pagos.id)] }))[0];

// Lo que debe pagar el cliente es el precio de venta (montoTotal); cuentan solo los abonos aplicados.
async function calcularSaldo(reservacion, ejecutor = db()) {
  const [r] = await ejecutor.select({ pagado: sum(pagos.monto).mapWith(Number) }).from(pagos)
    .where(and(eq(pagos.reservacionId, reservacion.id), eq(pagos.estatus, 'Aplicado')));
  const total = aCentavos(reservacion.montoTotal);
  const pagado = aCentavos(r?.pagado || 0);
  return { total, pagado, saldo: aCentavos(total - pagado) };
}

// GET /api/pagos?idReservacion=&agente=<id capturista>|mios=1&pagina=&porPagina=
router.get('/', async (req, res, next) => {
  try {
    const condiciones = [condicionEmpresa(req, pagos), condicionPorAgente(req, pagos.agenteId)];
    if (req.query.idReservacion) condiciones.push(eq(pagos.reservacionId, idValido(req.query.idReservacion, 'idReservacion')));
    const where = and(...condiciones);
    res.json(await paginar(req, {
      consulta: (limite, saltar) => conAgente(where, { orden: [desc(pagos.fecha), desc(pagos.id)], limite, saltar }),
      contar: db().select({ total: count() }).from(pagos).where(where),
    }));
  } catch (err) {
    next(err);
  }
});

// GET /api/pagos/cobranza?q=&urgencia=todas|iniciado|7|30|mas&orden=fecha|saldo|avance
//   &agente=<id>|mios=1&incluirLiquidadas=1&pagina=&porPagina=
// Reservaciones activas con lo que el cliente lleva pagado y lo que debe: la
// tabla paginada, su total y los indicadores, calculados en la base.
//   - un Agente solo ve lo que vendió y lo de sus clientes asignados;
//   - agente/mios acotan todo (tabla e indicadores);
//   - q y urgencia solo acotan la tabla (los indicadores muestran el total).
router.get('/cobranza', async (req, res, next) => {
  try {
    await completarTerminadas(req.agente.empresa);
    const p = leerPaginacion(req);
    const incluirLiquidadas = req.query.incluirLiquidadas === '1';

    // "Hoy" como día de calendario en México; las fechas de viaje son días.
    const mx = new Date(Date.now() - DESFASE_MX);
    const hoy = new Date(Date.UTC(mx.getUTCFullYear(), mx.getUTCMonth(), mx.getUTCDate()));
    const en = (dias) => new Date(hoy.getTime() + dias * DIA);
    const fechaEntrada = reservaciones.fechaEntrada;

    // Abonado por reservación (solo aplicados), de la empresa.
    const abonos = db().select({
      reservacionId: pagos.reservacionId,
      pagado: sql`sum(${pagos.monto})`.as('pagado'),
      abonos: sql`count(*)`.as('abonos'),
      ultimo: sql`max(${pagos.fecha})`.as('ultimo'),
    }).from(pagos)
      .where(and(eq(pagos.estatus, 'Aplicado'), condicionEmpresa(req, pagos)))
      .groupBy(pagos.reservacionId).as('abonos');
    const pagado = sql`coalesce(${abonos.pagado}, 0)`;
    const saldo = sql`(${reservaciones.montoTotal} - coalesce(${abonos.pagado}, 0))`;
    const avance = sql`case when ${reservaciones.montoTotal} > 0 then coalesce(${abonos.pagado}, 0) / ${reservaciones.montoTotal} else 1 end`;
    const conSaldo = sql`${saldo} > ${TOLERANCIA}`;

    const base = [
      condicionEmpresa(req, reservaciones), eq(reservaciones.estatus, 'Activa'),
      condicionPorAgente(req, reservaciones.agenteId), condicionCartera(req),
      incluirLiquidadas ? undefined : conSaldo,
    ];
    const tabla = [];
    const urgencias = {
      iniciado: () => lt(fechaEntrada, hoy),
      7: () => and(gte(fechaEntrada, hoy), lte(fechaEntrada, en(7))),
      30: () => and(gte(fechaEntrada, hoy), lte(fechaEntrada, en(30))),
      mas: () => gt(fechaEntrada, en(30)),
    };
    if (urgencias[req.query.urgencia]) tabla.push(urgencias[req.query.urgencia]());
    const busca = busqueda(req.query.q);
    if (busca) {
      const deClientes = db().select({ id: clientes.id }).from(clientes)
        .where(and(condicionEmpresa(req, clientes), or(busca(clientes.nombreCompleto), busca(clientes.telefono))));
      tabla.push(or(busca(reservaciones.destino), inArray(reservaciones.clienteId, deClientes)));
    }
    const ordenes = { saldo: [sql`${saldo} desc`], avance: [sql`${avance} asc`], fecha: [asc(fechaEntrada)] };
    const orden = [...(ordenes[req.query.orden] || ordenes.fecha), asc(reservaciones.id)];

    const desde = (consulta) => consulta.from(reservaciones).leftJoin(abonos, eq(abonos.reservacionId, reservaciones.id));
    const entre30 = sql`${fechaEntrada} >= ${hoy.toISOString().slice(0, 10)}::date and ${fechaEntrada} <= ${en(30).toISOString().slice(0, 10)}::date`;
    const iniciado = sql`${fechaEntrada} < ${hoy.toISOString().slice(0, 10)}::date`;
    const suma = (expr) => sql`coalesce(sum(${expr}), 0)`.mapWith(Number);
    const cuantos = (expr) => sql`count(*) filter (where ${expr})`.mapWith(Number);

    const [indicadores, [{ total }], datos] = await Promise.all([
      desde(db().select({
        moneda: reservaciones.moneda,
        porCobrar: suma(saldo),
        reservaciones: sql`count(*)`.mapWith(Number),
        proximosMonto: suma(sql`case when ${entre30} then ${saldo} else 0 end`),
        proximos: cuantos(entre30),
        iniciadosMonto: suma(sql`case when ${iniciado} then ${saldo} else 0 end`),
        iniciados: cuantos(iniciado),
      })).where(and(...base, conSaldo)).groupBy(reservaciones.moneda),
      desde(db().select({ total: count() })).where(and(...base, ...tabla)),
      desde(db().select({
        r: reservaciones,
        pagado: pagado.mapWith(Number),
        saldo: saldo.mapWith(Number),
        abonos: sql`coalesce(${abonos.abonos}, 0)`.mapWith(Number),
        ultimoAbono: sql`${abonos.ultimo}`.mapWith(pagos.fecha),
        cliente: { id: clientes.id, nombreCompleto: clientes.nombreCompleto, telefono: clientes.telefono, correo: clientes.correo },
        vendedor: agentes.nombre,
      })).leftJoin(clientes, eq(clientes.id, reservaciones.clienteId)).leftJoin(agentes, eq(agentes.id, reservaciones.agenteId))
        .where(and(...base, ...tabla)).orderBy(...orden).limit(p.porPagina).offset(p.saltar),
    ]);

    const indPor = Object.fromEntries(indicadores.map((i) => [i.moneda || 'MXN', i]));
    const ind = indPor.MXN || {};
    const usd = indPor.USD || {};
    const cuenta = (campo) => (ind[campo] || 0) + (usd[campo] || 0);
    const filas = datos.map(({ r, cliente: c, vendedor, ...x }) => ({
      idReservacion: r.id,
      cliente: c?.id ? { nombre: c.nombreCompleto, telefono: c.telefono, correo: c.correo } : null,
      agente: vendedor || null,
      destino: r.destino,
      fechaEntrada: r.fechaEntrada,
      fechaSalida: r.fechaSalida,
      total: aCentavos(r.montoTotal),
      moneda: r.moneda || 'MXN',
      pagado: aCentavos(x.pagado),
      saldo: aCentavos(x.saldo),
      abonos: x.abonos,
      ultimoAbono: x.ultimoAbono || null,
    }));

    res.json({
      ...sobre(filas, Number(total), p),
      // Montos en MXN y, aparte, los de USD. Las cantidades cuentan ambas monedas.
      indicadores: {
        porCobrar: aCentavos(ind.porCobrar),
        reservaciones: cuenta('reservaciones'),
        proximos: { cantidad: cuenta('proximos'), monto: aCentavos(ind.proximosMonto) },
        iniciados: { cantidad: cuenta('iniciados'), monto: aCentavos(ind.iniciadosMonto) },
        usd: {
          porCobrar: aCentavos(usd.porCobrar),
          proximos: aCentavos(usd.proximosMonto),
          iniciados: aCentavos(usd.iniciadosMonto),
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// Resumen financiero de una reservación: total, abonado, saldo e historial de
// abonos (incluidos los cancelados), más los datos de la empresa y del viaje
// que necesita el recibo imprimible.
router.get('/resumen/:idReservacion', async (req, res, next) => {
  try {
    const [fila] = await db().select({
      r: reservaciones,
      cliente: { id: clientes.id, nombreCompleto: clientes.nombreCompleto, telefono: clientes.telefono },
      vendedor: agentes.nombre,
    }).from(reservaciones)
      .leftJoin(clientes, eq(clientes.id, reservaciones.clienteId))
      .leftJoin(agentes, eq(agentes.id, reservaciones.agenteId))
      .where(eq(reservaciones.id, idValido(req.params.idReservacion)));
    if (!fila) return res.status(404).json({ error: 'Reservación no encontrada' });
    const { r: reservacion, cliente } = fila;
    if (!perteneceAlAlcance(reservacion, req)) {
      return res.status(403).json({ error: 'No tienes permiso para consultar pagos de esta reservación.' });
    }

    const [{ total, pagado, saldo }, porAutorizar, lista, [empresa]] = await Promise.all([
      calcularSaldo(reservacion),
      porAutorizarCliente(reservacion.id),
      conAgente(eq(pagos.reservacionId, reservacion.id), { orden: [desc(pagos.fecha), asc(pagos.id)] }),
      db().select().from(empresas).where(eq(empresas.id, reservacion.empresaId)),
    ]);

    res.json({
      cliente: cliente?.id ? cliente.nombreCompleto : undefined,
      telefonoCliente: cliente?.id ? cliente.telefono ?? undefined : undefined,
      destino: reservacion.destino,
      descripcion: reservacion.descripcion || '',
      fechaEntrada: reservacion.fechaEntrada,
      fechaSalida: reservacion.fechaSalida,
      estatusReservacion: reservacion.estatus,
      vendedor: fila.vendedor || null,
      empresa: empresa ? empresaDelRecibo(empresa) : null,
      moneda: reservacion.moneda || 'MXN',
      total,
      pagado,
      saldo,
      // Abonos que esperan autorización del Administrador (no restan al saldo todavía).
      porAutorizar,
      pagos: lista,
    });
  } catch (err) {
    next(err);
  }
});

// Lo que el recibo necesita de la empresa (el select de Mongo).
function empresaDelRecibo(e) {
  const logo = logoDe(e);
  return Object.fromEntries(Object.entries({
    _id: e.id, nombreEmpresa: e.nombreEmpresa, rfc: e.rfc, telefonoPrincipal: e.telefonoPrincipal, correo: e.correo,
    codigoPostal: e.codigoPostal, direccion: e.direccion, colonia: e.colonia, ciudad: e.ciudad, estado: e.estado,
    pais: e.pais, tema: e.tema, logo: logo ? { tipo: logo.tipo } : undefined,
  }).filter(([, v]) => v !== null && v !== undefined));
}

// Abono del cliente. Lo puede capturar cualquier usuario de la empresa; queda
// guardado quién lo capturó (`agente`) y se registra en la bitácora.
router.post('/', async (req, res, next) => {
  try {
    const { idReservacion, formaPago } = req.body;
    const referencia = limpiarReferencia(req.body.referencia);
    const monto = aCentavos(req.body.monto);
    if (!Number.isFinite(monto) || monto <= 0) {
      return res.status(400).json({ error: 'El monto del abono debe ser mayor a cero.' });
    }
    // Cuándo pagó el cliente (puede ser antes de capturarlo); la captura queda en createdAt.
    const fecha = fechaDelPago(req.body.fecha);

    // Sin idReservacion: no encontrada (como findById(undefined) en Mongo).
    const [reservacion] = idReservacion == null ? []
      : await db().select().from(reservaciones).where(eq(reservaciones.id, idValido(idReservacion)));
    if (!reservacion) return res.status(404).json({ error: 'Reservación no encontrada' });
    if (!perteneceAlAlcance(reservacion, req)) {
      return res.status(403).json({ error: 'No tienes permiso para registrar pagos de esta reservación.' });
    }
    if (reservacion.estatus !== 'Activa') {
      return res.status(400).json({ error: `No se pueden registrar abonos en una reservación ${reservacion.estatus.toLowerCase()}.` });
    }

    // Lo que ya está registrado y espera autorización también ocupa saldo.
    const [{ saldo: saldoAplicado }, porAutorizar] = await Promise.all([calcularSaldo(reservacion), porAutorizarCliente(reservacion.id)]);
    const saldo = aCentavos(saldoAplicado - porAutorizar);
    if (monto > saldo) {
      return res.status(400).json({
        error: porAutorizar > 0
          ? `El monto excede el saldo pendiente de la reservación ($${saldo.toFixed(2)}; hay $${porAutorizar.toFixed(2)} en pagos por autorizar).`
          : `El monto excede el saldo pendiente de la reservación ($${saldo.toFixed(2)}).`,
      });
    }
    validarPago({ formaPago, referencia });

    const moneda = reservacion.moneda || 'MXN';
    const usuario = usuarioDeLaSesion(req);
    const detalle = `$${monto.toFixed(2)} ${moneda} · pagado el ${fechaCortaMx(fecha)} · ${formaPago}${referencia ? ` · ref. ${referencia}` : ''} · viaje a ${reservacion.destino}`;
    const nuevoPago = { reservacionId: reservacion.id, monto, moneda, formaPago, referencia, fecha, empresaId: reservacion.empresaId, agenteId: req.agente.id };

    // La empresa pide autorizar los abonos que registran los agentes: queda
    // Pendiente, no sube el acumulado y se avisa al Administrador.
    if (await requiereAutorizacion(req, 'cliente')) {
      const id = await transaccion(async (tx) => {
        const [pendiente] = await tx.insert(pagos).values({ ...nuevoPago, estatus: 'Pendiente' }).returning();
        await registrarEvento({ entidad: 'Pago', entidadId: pendiente.id, empresa: pendiente.empresaId, evento: 'abono del cliente por autorizar', detalle, usuario }, tx);
        await crearSeguimientoAutorizacion({ tipo: 'cliente', pago: pendiente, reservacion, capturista: req.agente }, tx);
        return pendiente.id;
      });
      return res.status(201).json(await unoConAgente(id));
    }

    // Aplicación atómica: el acumulado solo sube si con este abono no se rebasa
    // el total (dos cobros simultáneos: solo pasan los que caben).
    const id = await transaccion(async (tx) => {
      const [aplicado] = await tx.update(reservaciones)
        .set({ abonado: sql`${reservaciones.abonado} + ${monto}`, version: sql`${reservaciones.version} + 1`, updatedAt: new Date() })
        .where(and(eq(reservaciones.id, reservacion.id), eq(reservaciones.empresaId, reservacion.empresaId), eq(reservaciones.estatus, 'Activa'),
          eq(reservaciones.montoTotal, reservacion.montoTotal),
          sql`${reservaciones.abonado} <= ${aCentavos(reservacion.montoTotal - monto) + TOLERANCIA}`))
        .returning({ id: reservaciones.id });
      if (!aplicado) throw errorHttp(409, MSG_SALDO_CAMBIO);
      const [pago] = await tx.insert(pagos).values(nuevoPago).returning();
      await registrarEvento({ entidad: 'Pago', entidadId: pago.id, empresa: pago.empresaId, evento: 'abono del cliente', detalle, usuario }, tx);
      return pago.id;
    });
    await refrescarCobro(reservacion.id);
    res.status(201).json(await unoConAgente(id));
  } catch (err) {
    next(err);
  }
});

// Cancelación de un abono (no se borra). Solo el Administrador de la empresa
// dueña del pago, y queda registrada en la bitácora.
router.patch('/:id/cancelar', async (req, res, next) => {
  try {
    if (req.agente.rol !== 'Administrador') {
      return res.status(403).json({ error: 'Solo el Administrador de la empresa puede cancelar abonos.' });
    }
    const motivo = String(req.body.motivo || '').trim();
    if (!motivo) return res.status(400).json({ error: 'Indica el motivo de la cancelación.' });

    const [pago] = await db().select().from(pagos).where(eq(pagos.id, idValido(req.params.id)));
    if (!pago) return res.status(404).json({ error: 'Pago no encontrado' });
    if (!perteneceAlAlcance(pago, req)) {
      return res.status(403).json({ error: 'No tienes permiso para cancelar este pago.' });
    }
    if (pago.estatus === 'Cancelado') {
      return res.status(400).json({ error: 'Este abono ya estaba cancelado.' });
    }
    // Uno que espera autorización nunca se aplicó: cancelarlo es rechazarlo.
    if (pago.estatus === 'Pendiente') {
      return res.json(aApi(await rechazarPago(req, 'cliente', pago.id, motivo), { comprobante: await cargarComprobante(db(), pago.comprobanteId) }));
    }

    const usuario = usuarioDeLaSesion(req);
    const cancelado = await transaccion(async (tx) => {
      // Condicionado al estatus: dos cancelaciones simultáneas no restan dos veces.
      const [fila] = await tx.update(pagos)
        .set({ estatus: 'Cancelado', motivoCancelacion: motivo, fechaCancelacion: new Date(), canceladoPor: usuario, updatedAt: new Date() })
        .where(and(eq(pagos.id, pago.id), eq(pagos.estatus, 'Aplicado'))).returning();
      if (!fila) throw errorHttp(400, 'Este abono ya estaba cancelado.');
      await tx.update(reservaciones)
        .set({ abonado: sql`${reservaciones.abonado} - ${pago.monto}`, version: sql`${reservaciones.version} + 1`, updatedAt: new Date() })
        .where(eq(reservaciones.id, pago.reservacionId));
      // Si ya estaba completada, vuelve a tener saldo: regresa a Activa.
      await reactivarSiTieneSaldo(pago.reservacionId, usuario, tx);
      await registrarCambios({
        entidad: 'Pago', entidadId: pago.id, empresa: pago.empresaId,
        anterior: { estatus: pago.estatus, motivoCancelacion: pago.motivoCancelacion },
        nuevo: { estatus: fila.estatus, motivoCancelacion: motivo }, usuario,
      }, tx);
      return fila;
    });
    await refrescarCobro(pago.reservacionId);
    res.json(aApi(cancelado, { comprobante: await cargarComprobante(db(), cancelado.comprobanteId) }));
  } catch (err) {
    next(err);
  }
});

// ---- Comprobantes de pago: el archivo pasa a Supabase Storage en la fase 5 ----
const pendienteFase5 = (req, res) => res.status(501).json({ error: 'Los comprobantes aún no están migrados a Postgres (fase 5: Storage).' });
router.put('/:id/comprobante', pendienteFase5);
router.get('/:id/comprobante', pendienteFase5);

export default router;
