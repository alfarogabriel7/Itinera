// Autorización de pagos en Postgres. Mismas reglas que server/utils/autorizaciones.js:
//   - Si la empresa lo pide, el pago que registra un Agente queda 'Pendiente':
//     no sube el acumulado (abonado / detalle.pagado) ni cuenta en saldos.
//   - Al registrarlo se le crea un seguimiento a cada Administrador activo.
//   - Autorizar = aplicar (sube el acumulado si cabe) y cerrar el seguimiento.
//     Rechazar = cancelarlo con motivo.
// Todo dentro de una transacción: si el acumulado ya no cabe, nada cambia.
import { and, eq, ne, sql, sum } from 'drizzle-orm';
import { db, transaccion } from '../../database/pg/conexion.js';
import { empresas, agentes, pagos, pagosProveedores, pendientes, reservaciones, detalleReservacion } from '../../database/pg/esquema.js';
import { registrarCambios } from '../../database/pg/bitacora.js';
import { esUuid } from '../../database/pg/ids.js';
import { errorHttp } from './tenant.js';
import { hoyEnMexico } from '../utils/fechas.js';
import { refrescarCobroAutomatico } from './pendientesAutomaticos.js';

const aCentavos = (n) => Math.round(Number(n || 0) * 100) / 100;
const dinero = (n, moneda = 'MXN') => `$${aCentavos(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${moneda}`;
const TOLERANCIA = 0.005;

export const TIPOS_AUTORIZACION = {
  cliente: { tabla: pagos, campo: 'autorizarPagosClientes', entidad: 'Pago' },
  proveedor: { tabla: pagosProveedores, campo: 'autorizarPagosProveedores', entidad: 'PagoProveedor' },
};

// ¿El pago que está registrando este usuario debe esperar autorización?
export async function requiereAutorizacion(req, tipo, ejecutor = db()) {
  if (req.agente.rol === 'Administrador') return false;
  const [e] = await ejecutor.select({ pide: empresas[TIPOS_AUTORIZACION[tipo].campo] }).from(empresas)
    .where(eq(empresas.id, String(req.agente.empresa)));
  return Boolean(e?.pide);
}

// Suma de lo pendiente de autorizar: de una reservación (cobros) o por servicio (proveedores).
export async function porAutorizarCliente(idReservacion, ejecutor = db()) {
  const [r] = await ejecutor.select({ total: sum(pagos.monto).mapWith(Number) }).from(pagos)
    .where(and(eq(pagos.reservacionId, idReservacion), eq(pagos.estatus, 'Pendiente')));
  return aCentavos(r?.total);
}

export async function porAutorizarPorDetalle(idReservacion, ejecutor = db()) {
  const filas = await ejecutor.select({ detalleId: pagosProveedores.detalleId, total: sum(pagosProveedores.monto).mapWith(Number) })
    .from(pagosProveedores)
    .where(and(eq(pagosProveedores.reservacionId, idReservacion), eq(pagosProveedores.estatus, 'Pendiente')))
    .groupBy(pagosProveedores.detalleId);
  return new Map(filas.map((f) => [f.detalleId, aCentavos(f.total)]));
}

// Seguimiento (Mi día) para cada Administrador activo de la empresa.
export async function crearSeguimientoAutorizacion({ tipo, pago, reservacion, capturista, proveedor }, ejecutor = db()) {
  const admins = await ejecutor.select({ id: agentes.id }).from(agentes)
    .where(and(eq(agentes.empresaId, pago.empresaId), eq(agentes.rol, 'Administrador'), eq(agentes.estatus, 'Activo')));
  if (admins.length === 0) return;
  const que = tipo === 'cliente' ? 'abono del cliente' : `pago a ${proveedor || 'proveedor'}`;
  const titulo = `Autorizar ${que} de ${dinero(pago.monto, pago.moneda)}`;
  const detalle = `Lo registró ${capturista?.nombre || 'un agente'} · ${pago.formaPago}${pago.referencia ? ` · ref. ${pago.referencia}` : ''} · ${reservacion.destino}`;
  await ejecutor.insert(pendientes).values(admins.map((a) => ({
    empresaId: pago.empresaId,
    agenteId: a.id,
    creadoPor: { userId: 'sistema', nombre: 'Rutana (autorización de pagos)' },
    titulo: titulo.slice(0, 200),
    detalle: detalle.slice(0, 1000),
    tipo: 'autorizacion',
    fecha: new Date(`${hoyEnMexico()}T00:00:00Z`),
    reservacionId: reservacion.id,
    clienteId: reservacion.clienteId ?? null,
    automaticoRegla: 'autorizacion',
    autorizacionTipo: tipo,
    autorizacionPagoId: pago.id,
  })));
}

const cerrarSeguimientos = (tx, idPago, usuario) => tx.update(pendientes)
  .set({ estatus: 'hecho', completadoEn: new Date(), completadoPor: usuario, updatedAt: new Date() })
  .where(and(eq(pendientes.autorizacionPagoId, idPago), eq(pendientes.estatus, 'pendiente')));

// Carga el pago bloqueado (for update): dos autorizaciones o rechazos
// simultáneos esperan turno y el segundo ve el estatus ya cambiado.
async function cargarPendiente(tx, req, tipo, id) {
  const config = TIPOS_AUTORIZACION[tipo];
  if (!config) throw errorHttp(400, 'Tipo de pago inválido.');
  if (!esUuid(String(id ?? ''))) throw errorHttp(400, 'Pago inválido.');
  const [pago] = await tx.select().from(config.tabla).where(eq(config.tabla.id, String(id))).for('update');
  if (!pago || String(pago.empresaId) !== String(req.agente.empresa)) throw errorHttp(404, 'Pago no encontrado.');
  if (pago.estatus !== 'Pendiente') {
    throw errorHttp(409, pago.estatus === 'Cancelado' ? 'Este pago ya fue rechazado o cancelado.' : 'Este pago ya estaba autorizado.');
  }
  return { pago, config };
}

const usuarioDe = (req) => ({ id: req.agente.id, userId: req.agente.userId, nombre: req.agente.nombre });

// Autoriza y aplica el pago: sube el acumulado con la misma condición que un
// pago normal (no rebasar el total). Si ya no cabe, no cambia nada y se explica.
export async function autorizarPago(req, tipo, id) {
  const usuario = usuarioDe(req);
  const autorizado = await transaccion(async (tx) => {
    const { pago, config } = await cargarPendiente(tx, req, tipo, id);
    const [reservacion] = await tx.select().from(reservaciones).where(eq(reservaciones.id, pago.reservacionId));
    if (!reservacion) throw errorHttp(404, 'La reservación del pago ya no existe.');

    let aplicado;
    if (tipo === 'cliente') {
      if (reservacion.estatus !== 'Activa') {
        throw errorHttp(409, `La reservación está ${reservacion.estatus.toLowerCase()}; ya no se le pueden aplicar abonos. Rechaza este pago.`);
      }
      [aplicado] = await tx.update(reservaciones)
        .set({ abonado: sql`${reservaciones.abonado} + ${pago.monto}`, version: sql`${reservaciones.version} + 1`, updatedAt: new Date() })
        .where(and(eq(reservaciones.id, reservacion.id), eq(reservaciones.estatus, 'Activa'),
          sql`${reservaciones.abonado} <= ${reservaciones.montoTotal} - ${pago.monto} + ${TOLERANCIA}`))
        .returning({ id: reservaciones.id });
      if (!aplicado) {
        const saldo = aCentavos(reservacion.montoTotal - (reservacion.abonado || 0));
        throw errorHttp(409, `No se puede autorizar: el pago (${dinero(pago.monto, pago.moneda)}) rebasa el saldo actual (${dinero(saldo, pago.moneda)}). Puede que la reservación haya cambiado; rechaza este pago y pide que se registre de nuevo.`);
      }
    } else {
      if (reservacion.estatus === 'Cancelada') throw errorHttp(409, 'La reservación está cancelada; rechaza este pago.');
      const [detalle] = await tx.select().from(detalleReservacion)
        .where(and(eq(detalleReservacion.id, pago.detalleId), eq(detalleReservacion.reservacionId, reservacion.id)));
      if (!detalle) throw errorHttp(409, 'El servicio de este pago ya no existe en la reservación; rechaza este pago.');
      [aplicado] = await tx.update(detalleReservacion)
        .set({ pagado: sql`${detalleReservacion.pagado} + ${pago.monto}` })
        .where(and(eq(detalleReservacion.id, detalle.id),
          sql`${detalleReservacion.pagado} <= coalesce(${detalleReservacion.totalReservacion}, 0) - ${pago.monto} + ${TOLERANCIA}`))
        .returning({ id: detalleReservacion.id });
      if (!aplicado) {
        const saldo = aCentavos((detalle.totalReservacion || 0) - (detalle.pagado || 0));
        throw errorHttp(409, `No se puede autorizar: el pago (${dinero(pago.monto, pago.moneda)}) rebasa el saldo actual (${dinero(saldo, pago.moneda)}). Puede que la reservación haya cambiado; rechaza este pago y pide que se registre de nuevo.`);
      }
      await tx.update(reservaciones).set({ version: sql`${reservaciones.version} + 1`, updatedAt: new Date() })
        .where(and(eq(reservaciones.id, reservacion.id), ne(reservaciones.estatus, 'Cancelada')));
    }

    const [tomado] = await tx.update(config.tabla)
      .set({ estatus: 'Aplicado', autorizadoPor: usuario, fechaAutorizacion: new Date(), updatedAt: new Date() })
      .where(eq(config.tabla.id, pago.id)).returning();
    await cerrarSeguimientos(tx, pago.id, usuario);
    await registrarCambios({
      entidad: config.entidad, entidadId: pago.id, empresa: pago.empresaId,
      anterior: { estatus: 'Pendiente' }, nuevo: { estatus: 'Aplicado (autorizado)' }, usuario,
    }, tx);
    return tomado;
  });
  if (tipo === 'cliente') {
    await refrescarCobroAutomatico(autorizado.reservacionId).catch((err) => console.error('No se pudo refrescar el pendiente de cobro:', err.message));
  }
  return autorizado;
}

// Rechazo: el pago queda Cancelado con el motivo (nunca se aplicó, así que no hay acumulado que restar).
export async function rechazarPago(req, tipo, id, motivoTexto) {
  const motivo = String(motivoTexto || '').trim().slice(0, 300);
  if (!motivo) throw errorHttp(400, 'Indica el motivo del rechazo.');
  const usuario = usuarioDe(req);
  return transaccion(async (tx) => {
    const { pago, config } = await cargarPendiente(tx, req, tipo, id);
    const [rechazado] = await tx.update(config.tabla)
      .set({ estatus: 'Cancelado', motivoCancelacion: `Rechazado: ${motivo}`.slice(0, 300), fechaCancelacion: new Date(), canceladoPor: usuario, updatedAt: new Date() })
      .where(eq(config.tabla.id, pago.id)).returning();
    await cerrarSeguimientos(tx, pago.id, usuario);
    await registrarCambios({
      entidad: config.entidad, entidadId: pago.id, empresa: pago.empresaId,
      anterior: { estatus: 'Pendiente' }, nuevo: { estatus: 'Cancelado (rechazado)', motivoCancelacion: motivo }, usuario,
    }, tx);
    return rechazado;
  });
}
