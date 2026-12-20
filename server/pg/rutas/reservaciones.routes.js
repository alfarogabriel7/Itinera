// /api/reservaciones en Postgres. Mismo comportamiento que server/routes/reservaciones.routes.js.
import { Router } from 'express';
import { and, asc, desc, eq, gte, lte, ne, or, inArray, sql, sum } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import { reservaciones, clientes, agentes, proveedores, pagos, pagosProveedores, detalleReservacion } from '../../../database/pg/esquema.js';
import { registrarCambios, registrarEvento } from '../../../database/pg/bitacora.js';
import {
  normalizar, prepararDetalle, validarReservacion, guardarDetalle, cargarAnidados, aApi,
} from '../../../database/pg/modelos/reservaciones.js';
import { soloCambios } from '../../../database/pg/formato.js';
import { completarTerminadas } from '../estatusReservacion.js';
import { hoyEnMexico } from '../../utils/fechas.js';
import {
  condicionEmpresa, condicionPorAgente, perteneceAlAlcance, empresaDeLaSesion, sinSuperAdmin, asegurarMismaEmpresa,
  soloCampos, busqueda, usuarioDeLaSesion, errorHttp, idValido, paginar, count,
} from '../tenant.js';

const router = Router();

router.use(sinSuperAdmin('El rol superAdmin no puede consultar ni gestionar reservaciones.'));

// Campos editables; empresa y agente (quien la vendió) nunca se reasignan desde aquí.
const CAMPOS = ['idCliente', 'fechaEntrada', 'fechaSalida', 'destino', 'descripcion', 'montoTotal', 'moneda', 'notas', 'detalleReservacion', 'estatus'];
const MSG_VERSION = 'El registro cambió mientras lo editabas (otro usuario registró un movimiento). Recarga e intenta de nuevo.';

// El cliente debe ser un cliente activo de la misma empresa.
const validarCliente = (req, idCliente, ejecutor = db()) => asegurarMismaEmpresa(ejecutor, clientes, idCliente, req.agente.empresa,
  'El cliente seleccionado no pertenece a tu empresa o no está activo.', eq(clientes.estatus, 'Activo'));

// Todos los proveedores del detalle deben ser de la misma empresa.
async function validarProveedores(req, detalle, { exigirActivo }) {
  if (!Array.isArray(detalle)) return;
  await asegurarMismaEmpresa(db(), proveedores, detalle.map((d) => d?.idProveedor), req.agente.empresa,
    'Uno o más proveedores seleccionados no pertenecen a tu empresa o no están activos.',
    exigirActivo ? eq(proveedores.estatus, 'Activo') : undefined);
}

const aCentavos = (n) => Math.round(Number(n || 0) * 100) / 100;
const CAMPOS_MONTO_DETALLE = ['montoReservacion', 'montoComisionable', 'totalReservacion'];
// Montos del detalle redondeados a centavos (lo que hacía redondearDetalle).
function redondearDetalle(detalle) {
  if (!Array.isArray(detalle)) return detalle;
  return detalle.map((d) => {
    if (!d || typeof d !== 'object') return d;
    const limpio = { ...d };
    for (const campo of CAMPOS_MONTO_DETALLE) if (limpio[campo] !== undefined && limpio[campo] !== '') limpio[campo] = aCentavos(limpio[campo]);
    if (Array.isArray(limpio.extras)) {
      limpio.extras = limpio.extras.map((x) => ({
        ...(x?._id ? { _id: x._id } : {}),
        descripcion: x?.descripcion,
        monto: aCentavos(x?.monto),
        comisionable: Boolean(x?.comisionable),
        porcentaje: Number(x?.porcentaje) || 0,
        montoComisionable: aCentavos(x?.montoComisionable),
      }));
    }
    return limpio;
  });
}

// --- Lectura ---------------------------------------------------------------------

const COLUMNAS_CLIENTE = { id: clientes.id, nombreCompleto: clientes.nombreCompleto, correo: clientes.correo, telefono: clientes.telefono };
const COLUMNAS_AGENTE = { id: agentes.id, nombre: agentes.nombre, userId: agentes.userId };
const sinVacios = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));
const clientePoblado = (c) => (c?.id ? sinVacios({ _id: c.id, nombreCompleto: c.nombreCompleto, correo: c.correo, telefono: c.telefono }) : null);
const agentePoblado = (a) => (a?.id ? { _id: a.id, nombre: a.nombre, userId: a.userId } : null);

const consultaPoblada = (ejecutor = db()) => ejecutor.select({ r: reservaciones, cliente: COLUMNAS_CLIENTE, agente: COLUMNAS_AGENTE })
  .from(reservaciones)
  .leftJoin(clientes, eq(clientes.id, reservaciones.clienteId))
  .leftJoin(agentes, eq(agentes.id, reservaciones.agenteId));

async function poblarFilas(filas, ejecutor = db()) {
  const anidados = await cargarAnidados(ejecutor, filas.map((f) => f.r.id), { poblarProveedor: true });
  return filas.map((f) => aApi(f.r, anidados.get(f.r.id), { cliente: clientePoblado(f.cliente), agente: agentePoblado(f.agente) }));
}
async function sinPoblar(fila, ejecutor = db()) {
  const anidados = await cargarAnidados(ejecutor, [fila.id]);
  return aApi(fila, anidados.get(fila.id));
}
const buscarReservacion = async (id, ejecutor = db()) => (await ejecutor.select().from(reservaciones).where(eq(reservaciones.id, idValido(id))))[0];

// GET /api/reservaciones?q=&estatus=Activa&idCliente=&agente=<id>|mios=1&pagina=&porPagina=
router.get('/', async (req, res, next) => {
  try {
    await completarTerminadas(req.agente.empresa);
    const condiciones = [condicionEmpresa(req, reservaciones), condicionPorAgente(req, reservaciones.agenteId)];
    if (req.query.idCliente) condiciones.push(eq(reservaciones.clienteId, idValido(req.query.idCliente, 'idCliente')));
    if (req.query.estatus) condiciones.push(eq(reservaciones.estatus, String(req.query.estatus)));
    const busca = busqueda(req.query.q);
    if (busca) {
      // q busca en el destino y en el nombre/teléfono del cliente.
      const deClientes = db().select({ id: clientes.id }).from(clientes)
        .where(and(condicionEmpresa(req, clientes), or(busca(clientes.nombreCompleto), busca(clientes.telefono))));
      condiciones.push(or(busca(reservaciones.destino), inArray(reservaciones.clienteId, deClientes)));
    }
    const where = and(...condiciones);
    res.json(await paginar(req, {
      consulta: async (limite, saltar) => poblarFilas(await consultaPoblada().where(where)
        .orderBy(desc(reservaciones.createdAt), desc(reservaciones.id)).limit(limite).offset(saltar)),
      contar: db().select({ total: count() }).from(reservaciones).where(where),
    }));
  } catch (err) {
    next(err);
  }
});

// GET /api/reservaciones/proximas?dias=30&mios=1
// Activas cuyo viaje inicia hoy o en los próximos `dias` días (máx. 90), de la
// más cercana a la más lejana (máx. 50).
router.get('/proximas', async (req, res, next) => {
  try {
    const dias = Math.min(90, Math.max(1, Number(req.query.dias) || 30));
    const hoy = new Date(`${hoyEnMexico()}T00:00:00Z`);
    const hasta = new Date(hoy.getTime() + dias * 24 * 60 * 60 * 1000);
    const where = and(condicionEmpresa(req, reservaciones), eq(reservaciones.estatus, 'Activa'),
      gte(reservaciones.fechaEntrada, hoy), lte(reservaciones.fechaEntrada, hasta), condicionPorAgente(req, reservaciones.agenteId));
    const [filas, [{ total }]] = await Promise.all([
      consultaPoblada().where(where).orderBy(asc(reservaciones.fechaEntrada), asc(reservaciones.id)).limit(50),
      db().select({ total: count() }).from(reservaciones).where(where),
    ]);
    res.json({
      dias,
      total: Number(total),
      datos: filas.map(({ r, cliente, agente }) => ({
        idReservacion: r.id,
        cliente: cliente?.id ? { nombre: cliente.nombreCompleto, telefono: cliente.telefono } : null,
        agente: agente?.nombre || null,
        destino: r.destino,
        fechaEntrada: r.fechaEntrada,
        fechaSalida: r.fechaSalida,
        diasParaViajar: Math.round((new Date(r.fechaEntrada) - hoy) / (24 * 60 * 60 * 1000)),
        moneda: r.moneda || 'MXN',
        saldo: Math.round(((r.montoTotal || 0) - (r.abonado || 0)) * 100) / 100,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const [fila] = await consultaPoblada().where(eq(reservaciones.id, idValido(req.params.id)));
    if (!fila) return res.status(404).json({ error: 'Reservación no encontrada' });
    if (!perteneceAlAlcance(fila.r, req)) {
      return res.status(403).json({ error: 'No tienes permiso para ver esta reservación.' });
    }
    res.json((await poblarFilas([fila]))[0]);
  } catch (err) {
    next(err);
  }
});

// --- Escritura ---------------------------------------------------------------------

router.post('/', async (req, res, next) => {
  try {
    const empresa = empresaDeLaSesion(req, 'Tu sesión no tiene una empresa asociada; no puedes crear reservaciones.');
    const crudo = soloCampos(req.body, CAMPOS);
    delete crudo.estatus; // toda reservación nace Activa
    crudo.detalleReservacion = redondearDetalle(crudo.detalleReservacion);

    await validarCliente(req, crudo.idCliente);
    await validarProveedores(req, crudo.detalleReservacion, { exigirActivo: true });

    const datos = normalizar(crudo);
    datos.moneda ??= 'MXN';
    const servicios = prepararDetalle(crudo.detalleReservacion ?? []);
    validarReservacion(datos);

    const reservacion = await transaccion(async (tx) => {
      const [nueva] = await tx.insert(reservaciones).values({ ...datos, empresaId: empresa, agenteId: req.agente.id }).returning();
      if (servicios.length) await guardarDetalle(tx, nueva, servicios);
      await registrarEvento({
        entidad: 'Reservacion', entidadId: nueva.id, empresa, evento: 'alta',
        detalle: `${nueva.destino} · $${nueva.montoTotal}`, usuario: usuarioDeLaSesion(req),
      }, tx);
      return sinPoblar(nueva, tx);
    });
    res.status(201).json(reservacion);
  } catch (err) {
    next(err);
  }
});

router.put('/:id', async (req, res, next) => {
  try {
    const reservacion = await buscarReservacion(req.params.id);
    if (!reservacion) return res.status(404).json({ error: 'Reservación no encontrada' });
    // Editar: solo el agente que la vendió o el Administrador.
    if (!perteneceAlAlcance(reservacion, req, { porAgente: true })) {
      return res.status(403).json({ error: 'Solo el agente que registró la reservación o el Administrador pueden editarla.' });
    }
    // Solo se editan reservaciones activas; el estatus no se cambia desde aquí.
    if (reservacion.estatus !== 'Activa') {
      throw errorHttp(409, `No se puede editar una reservación ${reservacion.estatus.toLowerCase()}.`);
    }
    const cambios = soloCampos(req.body, CAMPOS);
    delete cambios.estatus;
    if (cambios.detalleReservacion !== undefined) cambios.detalleReservacion = redondearDetalle(cambios.detalleReservacion);
    if (cambios.idCliente !== undefined && String(cambios.idCliente) !== String(reservacion.clienteId)) {
      await validarCliente(req, cambios.idCliente);
    }
    await validarProveedores(req, cambios.detalleReservacion, { exigirActivo: false });

    // Pagado al proveedor por servicio (sin cancelados): se conserva, nunca se toma del body.
    let pagados = new Map();
    if (Array.isArray(cambios.detalleReservacion)) {
      const anteriores = new Map((await db().select().from(detalleReservacion)
        .where(eq(detalleReservacion.reservacionId, reservacion.id))).map((d) => [d.id, d]));
      const porServicio = await db().select({ detalleId: pagosProveedores.detalleId, pagado: sum(pagosProveedores.monto).mapWith(Number) })
        .from(pagosProveedores)
        .where(and(eq(pagosProveedores.reservacionId, reservacion.id), ne(pagosProveedores.estatus, 'Cancelado')))
        .groupBy(pagosProveedores.detalleId);
      // Un servicio con pagos debe seguir existiendo, con el mismo proveedor, y su
      // total no puede quedar por debajo de lo ya pagado.
      for (const { detalleId, pagado } of porServicio) {
        const anterior = anteriores.get(detalleId);
        const nuevo = cambios.detalleReservacion.find((d) => String(d?._id) === String(detalleId));
        if (!nuevo || String(nuevo.idProveedor) !== String(anterior?.proveedorId)) {
          throw errorHttp(409, `El servicio ${anterior?.claveReservacion || ''} ya tiene pagos al proveedor; no se puede quitar ni cambiar de proveedor. Cancela primero esos pagos.`);
        }
        if (nuevo.totalReservacion !== undefined && aCentavos(nuevo.totalReservacion) + 0.005 < aCentavos(pagado)) {
          throw errorHttp(400, `El total del servicio ${anterior.claveReservacion} no puede ser menor a lo ya pagado al proveedor ($${pagado.toFixed(2)}).`);
        }
      }
      pagados = new Map([...anteriores].map(([id, d]) => [id, d.pagado]));
      // Diferencia con Mongo: un servicio que solo tiene pagos cancelados tampoco
      // se puede quitar (la base no deja pagos apuntando a un servicio que no existe).
      const quedan = new Set(cambios.detalleReservacion.map((d) => String(d?._id)));
      const conHistorial = [...anteriores.keys()].filter((id) => !quedan.has(id));
      if (conHistorial.length) {
        const [ocupado] = await db().select({ detalleId: pagosProveedores.detalleId }).from(pagosProveedores)
          .where(inArray(pagosProveedores.detalleId, conHistorial)).limit(1);
        if (ocupado) {
          throw errorHttp(409, `El servicio ${anteriores.get(ocupado.detalleId).claveReservacion} tiene pagos al proveedor cancelados registrados; no se puede quitar.`);
        }
      }
    }

    // El precio de venta no puede quedar por debajo de lo que el cliente ya pagó.
    if (cambios.montoTotal !== undefined) {
      const [{ abonado }] = await db().select({ abonado: sum(pagos.monto).mapWith(Number) }).from(pagos)
        .where(and(eq(pagos.reservacionId, reservacion.id), ne(pagos.estatus, 'Cancelado')));
      if (aCentavos(cambios.montoTotal) + 0.005 < aCentavos(abonado || 0)) {
        throw errorHttp(400, `El monto total no puede ser menor a lo ya abonado por el cliente ($${(abonado || 0).toFixed(2)}).`);
      }
    }

    // La moneda no cambia si ya hay movimientos.
    if (cambios.moneda !== undefined && cambios.moneda !== (reservacion.moneda || 'MXN')) {
      const [[conAbonos], [conPagosProveedor]] = await Promise.all([
        db().select({ id: pagos.id }).from(pagos).where(eq(pagos.reservacionId, reservacion.id)).limit(1),
        db().select({ id: pagosProveedores.id }).from(pagosProveedores).where(eq(pagosProveedores.reservacionId, reservacion.id)).limit(1),
      ]);
      if (conAbonos || conPagosProveedor) {
        throw errorHttp(409, 'No se puede cambiar la moneda: la reservación ya tiene abonos o pagos a proveedores registrados.');
      }
    }

    const datos = normalizar(cambios);
    const servicios = prepararDetalle(cambios.detalleReservacion);
    validarReservacion({ ...reservacion, ...datos });
    const modificadas = soloCambios(datos, reservacion);

    const actualizada = await transaccion(async (tx) => {
      if (Object.keys(modificadas).length || servicios) {
        // Concurrencia optimista: si alguien registró un movimiento mientras se
        // editaba (version distinta), no se pisan los acumulados.
        const [ok] = await tx.update(reservaciones).set({ ...modificadas, version: sql`${reservaciones.version} + 1`, updatedAt: new Date() })
          .where(and(eq(reservaciones.id, reservacion.id), eq(reservaciones.version, reservacion.version)))
          .returning({ id: reservaciones.id });
        if (!ok) throw errorHttp(409, MSG_VERSION);
      }
      if (servicios) await guardarDetalle(tx, reservacion, servicios, pagados);

      const { detalleReservacion: detalle, ...cambiosSimples } = cambios;
      const usuario = usuarioDeLaSesion(req);
      await registrarCambios({
        entidad: 'Reservacion', entidadId: reservacion.id, empresa: reservacion.empresaId,
        anterior: {
          idCliente: reservacion.clienteId, fechaEntrada: reservacion.fechaEntrada, fechaSalida: reservacion.fechaSalida,
          destino: reservacion.destino, descripcion: reservacion.descripcion, montoTotal: reservacion.montoTotal,
          moneda: reservacion.moneda, notas: reservacion.notas,
        },
        nuevo: cambiosSimples, usuario,
      }, tx);
      if (detalle) {
        await registrarEvento({
          entidad: 'Reservacion', entidadId: reservacion.id, empresa: reservacion.empresaId,
          evento: 'detalleReservacion', detalle: `${detalle.length} servicio(s) de proveedores`, usuario,
        }, tx);
      }
      return sinPoblar(await buscarReservacion(reservacion.id, tx), tx);
    });
    res.json(actualizada);
  } catch (err) {
    next(err);
  }
});

// PATCH /api/reservaciones/:id/cancelar { motivo? }
// Solo el Administrador. Únicamente cambia el estatus a Cancelada; abonos y
// pagos a proveedores se conservan como histórico.
router.patch('/:id/cancelar', async (req, res, next) => {
  try {
    if (req.agente.rol !== 'Administrador') {
      throw errorHttp(403, 'Solo el Administrador de la empresa puede cancelar reservaciones.');
    }
    const reservacion = await buscarReservacion(req.params.id);
    if (!reservacion) return res.status(404).json({ error: 'Reservación no encontrada' });
    if (!perteneceAlAlcance(reservacion, req)) {
      return res.status(403).json({ error: 'No tienes permiso para cancelar esta reservación.' });
    }
    if (reservacion.estatus === 'Cancelada') throw errorHttp(409, 'La reservación ya está cancelada.');

    const motivo = String(req.body?.motivo || '').trim().slice(0, 300);
    const usuario = usuarioDeLaSesion(req);
    await transaccion(async (tx) => {
      // Condicionado al estatus: dos cancelaciones simultáneas no registran dos veces.
      const [ok] = await tx.update(reservaciones).set({ estatus: 'Cancelada', version: sql`${reservaciones.version} + 1`, updatedAt: new Date() })
        .where(and(eq(reservaciones.id, reservacion.id), ne(reservaciones.estatus, 'Cancelada')))
        .returning({ id: reservaciones.id });
      if (!ok) throw errorHttp(409, 'La reservación ya está cancelada.');
      await registrarCambios({
        entidad: 'Reservacion', entidadId: reservacion.id, empresa: reservacion.empresaId,
        anterior: { estatus: reservacion.estatus }, nuevo: { estatus: 'Cancelada' }, usuario,
      }, tx);
      if (motivo) {
        await registrarEvento({
          entidad: 'Reservacion', entidadId: reservacion.id, empresa: reservacion.empresaId,
          evento: 'motivo de cancelación', detalle: motivo, usuario,
        }, tx);
      }
    });
    res.json({ _id: reservacion.id, estatus: 'Cancelada' });
  } catch (err) {
    next(err);
  }
});

// No hay DELETE: una reservación se cancela (estatus = Cancelada).

export default router;
