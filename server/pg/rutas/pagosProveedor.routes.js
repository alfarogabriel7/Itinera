// /api/pagos-proveedor en Postgres. Mismo comportamiento que server/routes/pagosProveedor.routes.js.
//
// Pagos de la agencia a sus proveedores (cuentas por pagar), por servicio de
// cada reservación. Mismas reglas que los cobros a clientes: cualquier usuario
// de la empresa los registra, queda guardado quién los capturó y se bitacorean;
// cancelarlos es exclusivo del Administrador.
import { Router } from 'express';
import { and, asc, desc, eq, gt, gte, lt, lte, ne, or, inArray, sql, sum } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import {
  reservaciones, detalleReservacion, clientes, agentes, proveedores, pagosProveedores,
} from '../../../database/pg/esquema.js';
import { registrarCambios, registrarEvento } from '../../../database/pg/bitacora.js';
import { validarPago, limpiarReferencia, cargarComprobantes, cargarComprobante, aApi } from '../../../database/pg/modelos/pagos.js';
import { esUuid } from '../../../database/pg/ids.js';
import { requiereAutorizacion, porAutorizarPorDetalle, crearSeguimientoAutorizacion, rechazarPago } from '../autorizaciones.js';
import { completarTerminadas, reactivarSiTieneSaldo } from '../estatusReservacion.js';
import { condicionCartera } from '../cartera.js';
import {
  condicionEmpresa, condicionPorAgente, perteneceAlAlcance, sinSuperAdmin, busqueda, usuarioDeLaSesion,
  errorHttp, idValido, paginar, count,
} from '../tenant.js';
import { leerPaginacion, sobre } from '../../utils/paginacion.js';
import { fechaDelPago, fechaCortaMx, hoyEnMexico } from '../../utils/fechas.js';

const router = Router();

router.use(sinSuperAdmin('El rol superAdmin no puede consultar ni registrar pagos de las empresas.'));

const aCentavos = (n) => Math.round(Number(n || 0) * 100) / 100;
const TOLERANCIA = 0.005;
const DIA = 24 * 60 * 60 * 1000;
const MSG_SALDO_CAMBIO = 'El saldo con el proveedor cambió mientras capturabas (otro usuario registró un movimiento). Revisa el saldo e intenta de nuevo.';

const COLUMNAS_AGENTE = { id: agentes.id, nombre: agentes.nombre, userId: agentes.userId };
const COLUMNAS_PROVEEDOR = { id: proveedores.id, nombreProveedor: proveedores.nombreProveedor };
const agentePoblado = (a) => (a?.id ? { _id: a.id, nombre: a.nombre, userId: a.userId } : null);
const proveedorPoblado = (p) => (p?.id ? { _id: p.id, nombreProveedor: p.nombreProveedor } : null);

// Pagos con capturista y proveedor poblados, y los metadatos del comprobante.
async function poblados(where, { orden, limite, saltar } = {}) {
  let consulta = db().select({ p: pagosProveedores, agente: COLUMNAS_AGENTE, proveedor: COLUMNAS_PROVEEDOR })
    .from(pagosProveedores)
    .leftJoin(agentes, eq(agentes.id, pagosProveedores.agenteId))
    .leftJoin(proveedores, eq(proveedores.id, pagosProveedores.proveedorId))
    .where(where).orderBy(...orden);
  if (limite !== undefined) consulta = consulta.limit(limite).offset(saltar);
  const filas = await consulta;
  const comprobantes = await cargarComprobantes(db(), filas.map((f) => f.p.comprobanteId));
  return filas.map((f) => aApi(f.p, {
    agente: agentePoblado(f.agente), proveedor: proveedorPoblado(f.proveedor), comprobante: comprobantes.get(f.p.comprobanteId),
  }));
}
const unoPoblado = async (id) => (await poblados(eq(pagosProveedores.id, id), { orden: [asc(pagosProveedores.id)] }))[0];

// Lo pagado por renglón del detalle (solo pagos aplicados).
async function pagadoPorDetalle(idReservacion) {
  const filas = await db().select({ detalleId: pagosProveedores.detalleId, pagado: sum(pagosProveedores.monto).mapWith(Number) })
    .from(pagosProveedores)
    .where(and(eq(pagosProveedores.reservacionId, idReservacion), eq(pagosProveedores.estatus, 'Aplicado')))
    .groupBy(pagosProveedores.detalleId);
  return new Map(filas.map((f) => [f.detalleId, aCentavos(f.pagado)]));
}

async function cargarReservacion(req, id) {
  if (!esUuid(String(id ?? ''))) throw errorHttp(400, 'Reservación inválida.');
  const [reservacion] = await db().select().from(reservaciones).where(eq(reservaciones.id, String(id)));
  if (!reservacion) throw errorHttp(404, 'Reservación no encontrada');
  if (!perteneceAlAlcance(reservacion, req)) throw errorHttp(403, 'No tienes permiso para consultar esta reservación.');
  return reservacion;
}

// Servicios de la reservación, en su orden, con el proveedor.
const serviciosDe = (idReservacion, ejecutor = db()) => ejecutor.select({ d: detalleReservacion, proveedor: COLUMNAS_PROVEEDOR })
  .from(detalleReservacion)
  .leftJoin(proveedores, eq(proveedores.id, detalleReservacion.proveedorId))
  .where(eq(detalleReservacion.reservacionId, idReservacion))
  .orderBy(asc(detalleReservacion.orden));

// GET /api/pagos-proveedor/pendientes?q=&urgencia=todas|iniciado|7|30|mas&agente=<id>|mios=1&pagina=&porPagina=
// Reservaciones activas con saldo pendiente con sus proveedores, de la fecha de
// entrada más próxima a la más lejana; por fila, los servicios que faltan por
// pagar. Un Agente solo ve su cartera; el Administrador, toda la empresa.
//   - q y urgencia solo acotan la tabla (los indicadores muestran el total).
router.get('/pendientes', async (req, res, next) => {
  try {
    await completarTerminadas(req.agente.empresa);
    const p = leerPaginacion(req);
    const hoy = new Date(`${hoyEnMexico()}T00:00:00Z`);
    const en = (dias) => new Date(hoy.getTime() + dias * DIA);
    const texto = (f) => f.toISOString().slice(0, 10);
    const fechaEntrada = reservaciones.fechaEntrada;

    // Lo que se debe y lo pagado a proveedores, por reservación (acumulados del detalle).
    const cuentas = db().select({
      reservacionId: detalleReservacion.reservacionId,
      porPagar: sql`sum(coalesce(${detalleReservacion.totalReservacion}, 0))`.as('por_pagar'),
      pagado: sql`sum(${detalleReservacion.pagado})`.as('pagado'),
    }).from(detalleReservacion)
      .where(condicionEmpresa(req, detalleReservacion))
      .groupBy(detalleReservacion.reservacionId).as('cuentas');
    const saldo = sql`(${cuentas.porPagar} - ${cuentas.pagado})`;

    const base = [
      condicionEmpresa(req, reservaciones), eq(reservaciones.estatus, 'Activa'),
      condicionPorAgente(req, reservaciones.agenteId), condicionCartera(req),
      sql`${saldo} > ${TOLERANCIA}`,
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
      const deProveedores = db().select({ id: proveedores.id }).from(proveedores)
        .where(and(condicionEmpresa(req, proveedores), busca(proveedores.nombreProveedor)));
      const deServicios = db().select({ id: detalleReservacion.reservacionId }).from(detalleReservacion)
        .where(or(inArray(detalleReservacion.proveedorId, deProveedores), busca(detalleReservacion.claveReservacion)));
      tabla.push(or(busca(reservaciones.destino), inArray(reservaciones.clienteId, deClientes), inArray(reservaciones.id, deServicios)));
    }

    const desde = (consulta) => consulta.from(reservaciones).innerJoin(cuentas, eq(cuentas.reservacionId, reservaciones.id));
    const proximos = sql`${fechaEntrada} >= ${texto(hoy)}::date and ${fechaEntrada} <= ${texto(en(7))}::date`;
    const iniciado = sql`${fechaEntrada} < ${texto(hoy)}::date`;
    const suma = (expr) => sql`coalesce(sum(${expr}), 0)`.mapWith(Number);
    const cuantos = (expr) => sql`count(*) filter (where ${expr})`.mapWith(Number);

    const [indicadores, [{ total }], datos] = await Promise.all([
      desde(db().select({
        moneda: reservaciones.moneda,
        porPagar: suma(saldo),
        reservaciones: sql`count(*)`.mapWith(Number),
        proximosMonto: suma(sql`case when ${proximos} then ${saldo} else 0 end`),
        proximos: cuantos(proximos),
        iniciadosMonto: suma(sql`case when ${iniciado} then ${saldo} else 0 end`),
        iniciados: cuantos(iniciado),
      })).where(and(...base)).groupBy(reservaciones.moneda),
      desde(db().select({ total: count() })).where(and(...base, ...tabla)),
      desde(db().select({
        r: reservaciones,
        porPagar: sql`${cuentas.porPagar}`.mapWith(Number),
        pagado: sql`${cuentas.pagado}`.mapWith(Number),
        saldo: saldo.mapWith(Number),
        cliente: { id: clientes.id, nombreCompleto: clientes.nombreCompleto, telefono: clientes.telefono },
        vendedor: agentes.nombre,
      })).leftJoin(clientes, eq(clientes.id, reservaciones.clienteId)).leftJoin(agentes, eq(agentes.id, reservaciones.agenteId))
        .where(and(...base, ...tabla)).orderBy(asc(fechaEntrada), asc(reservaciones.id)).limit(p.porPagina).offset(p.saltar),
    ]);

    // Servicios de las reservaciones de la página (los que aún tienen saldo).
    const ids = datos.map((x) => x.r.id);
    const servicios = ids.length
      ? await db().select({ d: detalleReservacion, proveedor: proveedores.nombreProveedor }).from(detalleReservacion)
        .leftJoin(proveedores, eq(proveedores.id, detalleReservacion.proveedorId))
        .where(inArray(detalleReservacion.reservacionId, ids)).orderBy(asc(detalleReservacion.orden))
      : [];
    const porReservacion = new Map(ids.map((id) => [id, []]));
    for (const s of servicios) porReservacion.get(s.d.reservacionId).push(s);

    const filas = datos.map(({ r, cliente: c, vendedor, ...x }) => ({
      idReservacion: r.id,
      cliente: c?.id ? { nombre: c.nombreCompleto, telefono: c.telefono } : null,
      agente: vendedor || null,
      destino: r.destino,
      fechaEntrada: r.fechaEntrada,
      fechaSalida: r.fechaSalida,
      moneda: r.moneda || 'MXN',
      total: aCentavos(x.porPagar),
      pagado: aCentavos(x.pagado),
      saldo: aCentavos(x.saldo),
      // Solo los servicios que todavía tienen saldo con su proveedor (sin total: no cuenta).
      pendientes: porReservacion.get(r.id)
        .filter((s) => s.d.totalReservacion !== null)
        .map((s) => ({ proveedor: s.proveedor || 'Proveedor', clave: s.d.claveReservacion, saldo: aCentavos(s.d.totalReservacion - (s.d.pagado || 0)) }))
        .filter((d) => d.saldo > TOLERANCIA),
    }));

    const por = Object.fromEntries(indicadores.map((i) => [i.moneda || 'MXN', i]));
    const mxn = por.MXN || {};
    const usd = por.USD || {};
    const cuenta = (campo) => (mxn[campo] || 0) + (usd[campo] || 0);
    res.json({
      ...sobre(filas, Number(total), p),
      // Montos en MXN y aparte los de USD (no se suman); las cantidades cuentan ambas.
      indicadores: {
        porPagar: aCentavos(mxn.porPagar),
        reservaciones: cuenta('reservaciones'),
        proximos: { cantidad: cuenta('proximos'), monto: aCentavos(mxn.proximosMonto) },
        iniciados: { cantidad: cuenta('iniciados'), monto: aCentavos(mxn.iniciadosMonto) },
        usd: { porPagar: aCentavos(usd.porPagar), proximos: aCentavos(usd.proximosMonto), iniciados: aCentavos(usd.iniciadosMonto) },
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/pagos-proveedor/reservacion/:idReservacion
// Estado de cuenta con proveedores de una reservación: por servicio, lo que se
// le debe al proveedor, lo pagado y el saldo; más el historial de pagos.
router.get('/reservacion/:idReservacion', async (req, res, next) => {
  try {
    const reservacion = await cargarReservacion(req, req.params.idReservacion);
    const [servicios, pagado, porAutorizar, pagos] = await Promise.all([
      serviciosDe(reservacion.id),
      pagadoPorDetalle(reservacion.id),
      porAutorizarPorDetalle(reservacion.id),
      poblados(and(eq(pagosProveedores.reservacionId, reservacion.id), eq(pagosProveedores.empresaId, reservacion.empresaId)),
        { orden: [desc(pagosProveedores.fecha), asc(pagosProveedores.id)] }),
    ]);

    const detalles = servicios.map(({ d, proveedor }) => {
      const total = aCentavos(d.totalReservacion);
      const abonado = pagado.get(d.id) || 0;
      return {
        idDetalle: d.id,
        proveedor: proveedor?.id ? { id: proveedor.id, nombre: proveedor.nombreProveedor } : null,
        claveReservacion: d.claveReservacion,
        total,
        pagado: abonado,
        saldo: aCentavos(total - abonado),
        // Pagos registrados que esperan autorización (todavía no restan al saldo).
        porAutorizar: porAutorizar.get(d.id) || 0,
      };
    });
    const suma = (campo) => aCentavos(detalles.reduce((acc, d) => acc + d[campo], 0));

    res.json({
      idReservacion: reservacion.id,
      destino: reservacion.destino,
      estatusReservacion: reservacion.estatus,
      moneda: reservacion.moneda || 'MXN',
      totales: { total: suma('total'), pagado: suma('pagado'), saldo: suma('saldo'), porAutorizar: suma('porAutorizar') },
      detalles,
      pagos,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/pagos-proveedor?idProveedor=&idReservacion=&agente=<capturista>|mios=1&pagina=&porPagina=
router.get('/', async (req, res, next) => {
  try {
    const condiciones = [condicionEmpresa(req, pagosProveedores), condicionPorAgente(req, pagosProveedores.agenteId)];
    if (req.query.idProveedor) condiciones.push(eq(pagosProveedores.proveedorId, idValido(req.query.idProveedor, 'idProveedor')));
    if (req.query.idReservacion) condiciones.push(eq(pagosProveedores.reservacionId, idValido(req.query.idReservacion, 'idReservacion')));
    const where = and(...condiciones);
    res.json(await paginar(req, {
      consulta: (limite, saltar) => poblados(where, { orden: [desc(pagosProveedores.fecha), desc(pagosProveedores.id)], limite, saltar }),
      contar: db().select({ total: count() }).from(pagosProveedores).where(where),
    }));
  } catch (err) {
    next(err);
  }
});

// POST /api/pagos-proveedor { idReservacion, idDetalle, monto, formaPago, referencia? }
router.post('/', async (req, res, next) => {
  try {
    const { idReservacion, idDetalle, formaPago } = req.body;
    const referencia = limpiarReferencia(req.body.referencia);
    const monto = aCentavos(req.body.monto);
    if (!Number.isFinite(monto) || monto <= 0) throw errorHttp(400, 'El monto del pago debe ser mayor a cero.');
    // Cuándo se le pagó al proveedor (puede ser antes de capturarlo); la captura queda en createdAt.
    const fecha = fechaDelPago(req.body.fecha);

    const reservacion = await cargarReservacion(req, idReservacion);
    if (reservacion.estatus === 'Cancelada') {
      throw errorHttp(400, 'No se pueden registrar pagos a proveedores de una reservación cancelada.');
    }
    const [servicio] = esUuid(String(idDetalle ?? ''))
      ? (await serviciosDe(reservacion.id)).filter(({ d }) => d.id === String(idDetalle))
      : [];
    if (!servicio) throw errorHttp(400, 'El servicio seleccionado no pertenece a esta reservación.');
    const { d: detalle, proveedor } = servicio;

    const [pagado, porAutorizarMapa] = await Promise.all([pagadoPorDetalle(reservacion.id), porAutorizarPorDetalle(reservacion.id)]);
    // Lo registrado que espera autorización también ocupa saldo.
    const porAutorizar = porAutorizarMapa.get(detalle.id) || 0;
    const saldo = aCentavos(detalle.totalReservacion - (pagado.get(detalle.id) || 0) - porAutorizar);
    if (monto > saldo) {
      throw errorHttp(400, porAutorizar > 0
        ? `El monto excede el saldo pendiente con el proveedor ($${saldo.toFixed(2)}; hay $${porAutorizar.toFixed(2)} en pagos por autorizar).`
        : `El monto excede el saldo pendiente con el proveedor ($${saldo.toFixed(2)}).`);
    }
    validarPago({ formaPago, referencia });

    const moneda = reservacion.moneda || 'MXN';
    const usuario = usuarioDeLaSesion(req);
    const nombreProveedor = proveedor?.nombreProveedor;
    const texto = `$${monto.toFixed(2)} ${moneda} · pagado el ${fechaCortaMx(fecha)} · ${formaPago}${referencia ? ` · ref. ${referencia}` : ''} · ${nombreProveedor} (${detalle.claveReservacion}) · viaje a ${reservacion.destino}`;
    const nuevoPago = {
      empresaId: reservacion.empresaId, reservacionId: reservacion.id, detalleId: detalle.id, proveedorId: detalle.proveedorId,
      monto, moneda, formaPago, referencia, fecha, agenteId: req.agente.id,
    };

    // La empresa pide autorizar los pagos a proveedores que registran los agentes.
    if (await requiereAutorizacion(req, 'proveedor')) {
      const id = await transaccion(async (tx) => {
        const [pendiente] = await tx.insert(pagosProveedores).values({ ...nuevoPago, estatus: 'Pendiente' }).returning();
        await registrarEvento({
          entidad: 'PagoProveedor', entidadId: pendiente.id, empresa: pendiente.empresaId, evento: 'pago a proveedor por autorizar', detalle: texto, usuario,
        }, tx);
        await crearSeguimientoAutorizacion({ tipo: 'proveedor', pago: pendiente, reservacion, capturista: req.agente, proveedor: nombreProveedor }, tx);
        return pendiente.id;
      });
      return res.status(201).json(await unoPoblado(id));
    }

    // Aplicación atómica sobre el renglón del servicio: el acumulado solo sube si
    // con este pago no se rebasa lo que se le debe al proveedor.
    const id = await transaccion(async (tx) => {
      const [vigente] = await tx.update(reservaciones)
        .set({ version: sql`${reservaciones.version} + 1`, updatedAt: new Date() })
        .where(and(eq(reservaciones.id, reservacion.id), eq(reservaciones.empresaId, reservacion.empresaId), ne(reservaciones.estatus, 'Cancelada')))
        .returning({ id: reservaciones.id });
      const [aplicado] = vigente ? await tx.update(detalleReservacion)
        .set({ pagado: sql`${detalleReservacion.pagado} + ${monto}` })
        .where(and(eq(detalleReservacion.id, detalle.id), eq(detalleReservacion.totalReservacion, detalle.totalReservacion),
          sql`${detalleReservacion.pagado} <= ${aCentavos(detalle.totalReservacion - monto) + TOLERANCIA}`))
        .returning({ id: detalleReservacion.id }) : [];
      if (!aplicado) throw errorHttp(409, MSG_SALDO_CAMBIO);
      const [pago] = await tx.insert(pagosProveedores).values(nuevoPago).returning();
      await registrarEvento({ entidad: 'PagoProveedor', entidadId: pago.id, empresa: pago.empresaId, evento: 'pago a proveedor', detalle: texto, usuario }, tx);
      return pago.id;
    });
    res.status(201).json(await unoPoblado(id));
  } catch (err) {
    next(err);
  }
});

// Cancelación (no se borra): solo el Administrador de la empresa.
router.patch('/:id/cancelar', async (req, res, next) => {
  try {
    if (req.agente.rol !== 'Administrador') throw errorHttp(403, 'Solo el Administrador de la empresa puede cancelar pagos a proveedores.');
    const motivo = String(req.body.motivo || '').trim();
    if (!motivo) throw errorHttp(400, 'Indica el motivo de la cancelación.');

    const [pago] = await db().select().from(pagosProveedores).where(eq(pagosProveedores.id, idValido(req.params.id)));
    if (!pago) throw errorHttp(404, 'Pago no encontrado');
    if (!perteneceAlAlcance(pago, req)) throw errorHttp(403, 'No tienes permiso para cancelar este pago.');
    if (pago.estatus === 'Cancelado') throw errorHttp(400, 'Este pago ya estaba cancelado.');
    // Uno que espera autorización nunca se aplicó: cancelarlo es rechazarlo.
    if (pago.estatus === 'Pendiente') {
      return res.json(aApi(await rechazarPago(req, 'proveedor', pago.id, motivo), { comprobante: await cargarComprobante(db(), pago.comprobanteId) }));
    }

    const usuario = usuarioDeLaSesion(req);
    const cancelado = await transaccion(async (tx) => {
      // Condicionado al estatus: dos cancelaciones simultáneas no restan dos veces.
      const [fila] = await tx.update(pagosProveedores)
        .set({ estatus: 'Cancelado', motivoCancelacion: motivo, fechaCancelacion: new Date(), canceladoPor: usuario, updatedAt: new Date() })
        .where(and(eq(pagosProveedores.id, pago.id), eq(pagosProveedores.estatus, 'Aplicado'))).returning();
      if (!fila) throw errorHttp(400, 'Este pago ya estaba cancelado.');
      await tx.update(detalleReservacion).set({ pagado: sql`${detalleReservacion.pagado} - ${pago.monto}` })
        .where(eq(detalleReservacion.id, pago.detalleId));
      await tx.update(reservaciones).set({ version: sql`${reservaciones.version} + 1`, updatedAt: new Date() })
        .where(eq(reservaciones.id, pago.reservacionId));
      // Si ya estaba completada, vuelve a tener saldo con el proveedor: regresa a Activa.
      await reactivarSiTieneSaldo(pago.reservacionId, usuario, tx);
      await registrarCambios({
        entidad: 'PagoProveedor', entidadId: pago.id, empresa: pago.empresaId,
        anterior: { estatus: pago.estatus, motivoCancelacion: pago.motivoCancelacion },
        nuevo: { estatus: fila.estatus, motivoCancelacion: motivo }, usuario,
      }, tx);
      return fila;
    });
    res.json(aApi(cancelado, { comprobante: await cargarComprobante(db(), cancelado.comprobanteId) }));
  } catch (err) {
    next(err);
  }
});

// ---- Comprobantes: el archivo pasa a Supabase Storage en la fase 5 ----
const pendienteFase5 = (req, res) => res.status(501).json({ error: 'Los comprobantes aún no están migrados a Postgres (fase 5: Storage).' });
router.put('/:id/comprobante', pendienteFase5);
router.get('/:id/comprobante', pendienteFase5);

export default router;
