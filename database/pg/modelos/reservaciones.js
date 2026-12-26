// Reservaciones en Postgres: validación, cálculo de totales de los servicios y
// formato de la API. Equivale a database/models/Reservacion.js.
// En Mongo los servicios, extras, peticiones y documentos iban dentro de la
// reservación; aquí cada uno tiene su tabla y la API los sigue entregando anidados.
import crypto from 'node:crypto';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import {
  reservaciones, detalleReservacion, extrasServicio, peticionesReservacion, documentosReservacion, proveedores,
} from '../esquema.js';
import { MONEDAS } from '../../catalogos/monedas.js';
import { esUuid } from '../ids.js';
import { validar, vacio, ErrorValidacion } from '../validar.js';

export const MAX_EXTRAS = 3;
export const ESTATUS = ['Activa', 'Cancelada', 'Completada'];
const centavos = (n) => Math.round((Number(n) || 0) * 100) / 100;
// Número como lo convertía Mongoose: '' y null quedan vacíos; lo demás, Number().
const numero = (v) => (v === undefined || v === null || v === '' ? v === undefined ? undefined : null : Number(v));
const dia = (v) => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const f = new Date(v);
  if (Number.isNaN(f.getTime())) throw new ErrorValidacion(['Fecha inválida.']);
  return new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate()));
};
const texto = (v) => (v === undefined ? undefined : v == null || String(v).trim() === '' ? null : String(v).trim());

// Campos simples del body -> columnas (sin el detalle).
export function normalizar(datos) {
  const salida = {};
  if (datos.idCliente !== undefined) salida.clienteId = datos.idCliente || null;
  if (datos.fechaEntrada !== undefined) salida.fechaEntrada = dia(datos.fechaEntrada);
  if (datos.fechaSalida !== undefined) salida.fechaSalida = dia(datos.fechaSalida);
  for (const c of ['destino', 'descripcion', 'notas']) if (datos[c] !== undefined) salida[c] = texto(datos[c]);
  if (datos.montoTotal !== undefined) salida.montoTotal = numero(datos.montoTotal);
  if (datos.moneda !== undefined) salida.moneda = datos.moneda;
  return salida;
}

// Lo que hacía el pre('validate') de cada servicio: total = monto - comisión si
// no viene; con extras, el servidor recalcula la comisión y el total de cada
// extra y el total del servicio.
function calcularServicio(d) {
  const s = {
    _id: d?._id, idProveedor: d?.idProveedor || null, claveReservacion: texto(d?.claveReservacion),
    montoReservacion: numero(d?.montoReservacion), porcentajeReservacion: numero(d?.porcentajeReservacion) ?? 0,
    montoComisionable: numero(d?.montoComisionable), totalReservacion: numero(d?.totalReservacion),
    extras: (Array.isArray(d?.extras) ? d.extras : []).map((x) => ({
      _id: x?._id, descripcion: texto(x?.descripcion), monto: numero(x?.monto),
      comisionable: Boolean(x?.comisionable), porcentaje: numero(x?.porcentaje) ?? 0, montoComisionable: numero(x?.montoComisionable) ?? 0,
    })),
  };
  const errores = [];
  if (s.totalReservacion == null) s.totalReservacion = s.montoReservacion - (s.montoReservacion * s.porcentajeReservacion) / 100;
  if (s.extras.length) {
    let suma = 0;
    for (const x of s.extras) {
      x.monto = centavos(x.monto);
      if (!x.comisionable) {
        x.porcentaje = 0;
        x.montoComisionable = 0;
      } else if (x.porcentaje > 0) {
        x.montoComisionable = Math.round(x.monto * x.porcentaje) / 100;
      } else {
        x.montoComisionable = centavos(x.montoComisionable);
      }
      if (x.montoComisionable > x.monto) errores.push(`La comisión del extra "${x.descripcion}" no puede ser mayor a su monto.`);
      x.total = centavos(x.monto - x.montoComisionable);
      suma += x.total;
    }
    s.totalReservacion = centavos(centavos(s.montoReservacion) - centavos(s.montoComisionable) + suma);
  }
  return { servicio: s, errores };
}

// Valida y calcula el detalle completo. Devuelve los servicios listos para guardar.
export function prepararDetalle(detalle) {
  if (detalle === undefined) return undefined;
  if (!Array.isArray(detalle)) throw new ErrorValidacion(['El detalle de la reservación debe ser una lista.']);
  const reglas = [];
  const servicios = detalle.map((d) => {
    const { servicio: s, errores } = calcularServicio(d);
    errores.forEach((e) => reglas.push([true, e]));
    const mal = (v) => v != null && Number.isNaN(v);
    reglas.push(
      [vacio(s.idProveedor), 'Elige el proveedor del servicio.'],
      [vacio(s.claveReservacion), 'La clave de reservación del servicio es obligatoria.'],
      [s.montoReservacion == null, 'El monto del servicio es obligatorio.'],
      [mal(s.montoReservacion) || s.montoReservacion < 0, 'El monto del servicio no puede ser negativo.'],
      [mal(s.porcentajeReservacion) || s.porcentajeReservacion < 0 || s.porcentajeReservacion > 100, 'El % del servicio debe estar entre 0 y 100.'],
      [s.montoComisionable == null, 'La comisión del servicio es obligatoria.'],
      [mal(s.montoComisionable) || s.montoComisionable < 0, 'La comisión del servicio no puede ser negativa.'],
      [mal(s.totalReservacion) || s.totalReservacion < 0, 'El total del servicio no puede ser negativo.'],
      [s.extras.length > MAX_EXTRAS, `Un servicio admite máximo ${MAX_EXTRAS} extras.`],
    );
    for (const x of s.extras) {
      reglas.push(
        [vacio(x.descripcion), 'Describe el extra (ej. Desayuno a la llegada).'],
        [!vacio(x.descripcion) && x.descripcion.length > 100, 'La descripción del extra no puede tener más de 100 caracteres.'],
        [!(x.monto >= 0.01), 'El monto del extra debe ser mayor a cero.'],
        [x.porcentaje < 0 || x.porcentaje > 100, 'El % del extra debe estar entre 0 y 100.'],
      );
    }
    return s;
  });
  validar(reglas);
  return servicios;
}

// Valida la reservación completa como quedaría (lo que hacía save()).
export function validarReservacion(r) {
  const mal = (v) => v != null && Number.isNaN(v);
  validar([
    [vacio(r.clienteId), 'El cliente es obligatorio.'],
    [r.fechaEntrada == null, 'La fecha de entrada es obligatoria.'],
    [r.fechaSalida == null, 'La fecha de salida es obligatoria.'],
    [vacio(r.destino), 'El destino es obligatorio.'],
    [!vacio(r.destino) && r.destino.length > 100, 'El destino no puede tener más de 100 caracteres.'],
    [!vacio(r.descripcion) && r.descripcion.length > 500, 'La descripción no puede tener más de 500 caracteres.'],
    [r.montoTotal == null, 'El monto total es obligatorio.'],
    [mal(r.montoTotal) || r.montoTotal < 0, 'El monto total no puede ser negativo.'],
    [r.moneda !== undefined && !MONEDAS.includes(r.moneda), 'Moneda inválida: usa MXN o USD.'],
    [!vacio(r.notas) && r.notas.length > 1000, 'Las notas no pueden tener más de 1000 caracteres.'],
  ]);
}

// Guarda el detalle de una reservación: actualiza los servicios que ya eran de
// ella (conservan su id: los pagos a proveedores apuntan a él), agrega los
// nuevos y borra los que ya no vienen. Los extras se reemplazan.
// pagados: Map(idServicio -> pagado acumulado) que se conserva.
export async function guardarDetalle(tx, reservacion, servicios, pagados = new Map()) {
  const actuales = await tx.select({ id: detalleReservacion.id }).from(detalleReservacion).where(eq(detalleReservacion.reservacionId, reservacion.id));
  const idsActuales = new Set(actuales.map((d) => d.id));
  const idsExtras = new Set(idsActuales.size
    ? (await tx.select({ id: extrasServicio.id }).from(extrasServicio).where(inArray(extrasServicio.detalleId, [...idsActuales]))).map((x) => x.id)
    : []);
  const propio = (id, conjunto) => (esUuid(String(id ?? '')) && conjunto.has(String(id)) ? String(id) : null);

  const filas = [];
  const extras = [];
  servicios.forEach((s, orden) => {
    const id = propio(s._id, idsActuales) ?? crypto.randomUUID();
    filas.push({
      id, empresaId: reservacion.empresaId, reservacionId: reservacion.id, proveedorId: String(s.idProveedor),
      claveReservacion: s.claveReservacion, montoReservacion: s.montoReservacion, porcentajeReservacion: s.porcentajeReservacion,
      montoComisionable: s.montoComisionable, totalReservacion: s.totalReservacion, pagado: pagados.get(id) ?? 0, orden,
    });
    s.extras.forEach((x, ordenExtra) => extras.push({
      id: propio(x._id, idsExtras) ?? crypto.randomUUID(), detalleId: id, descripcion: x.descripcion, monto: x.monto,
      comisionable: x.comisionable, porcentaje: x.porcentaje, montoComisionable: x.montoComisionable, total: x.total, orden: ordenExtra,
    }));
  });

  const quedan = new Set(filas.map((f) => f.id));
  const quitar = [...idsActuales].filter((id) => !quedan.has(id));
  if (idsActuales.size) await tx.delete(extrasServicio).where(inArray(extrasServicio.detalleId, [...idsActuales]));
  if (quitar.length) await tx.delete(detalleReservacion).where(inArray(detalleReservacion.id, quitar));
  if (filas.length) {
    await tx.insert(detalleReservacion).values(filas).onConflictDoUpdate({
      target: detalleReservacion.id,
      set: Object.fromEntries(['proveedorId', 'claveReservacion', 'montoReservacion', 'porcentajeReservacion', 'montoComisionable', 'totalReservacion', 'pagado', 'orden']
        .map((c) => [c, sql.raw(`excluded.${c.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)}`)])),
    });
  }
  if (extras.length) await tx.insert(extrasServicio).values(extras);
}

// --- Formato de la API ---------------------------------------------------------

const sinVacios = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));

// Servicios, extras, peticiones y documentos de varias reservaciones, en su orden.
// poblarProveedor: el proveedor como { _id, nombreProveedor, id } (populate de Mongo).
export async function cargarAnidados(ejecutor, ids, { poblarProveedor = false } = {}) {
  const vacio = () => ({ detalle: [], peticiones: [], documentos: [] });
  const mapa = new Map(ids.map((id) => [id, vacio()]));
  if (!ids.length) return mapa;
  const [detalles, peticiones, documentos] = await Promise.all([
    ejecutor.select({ d: detalleReservacion, nombreProveedor: proveedores.nombreProveedor }).from(detalleReservacion)
      .leftJoin(proveedores, eq(proveedores.id, detalleReservacion.proveedorId))
      .where(inArray(detalleReservacion.reservacionId, ids)).orderBy(asc(detalleReservacion.orden)),
    ejecutor.select().from(peticionesReservacion).where(inArray(peticionesReservacion.reservacionId, ids)).orderBy(asc(peticionesReservacion.orden)),
    ejecutor.select().from(documentosReservacion).where(inArray(documentosReservacion.reservacionId, ids)).orderBy(asc(documentosReservacion.orden)),
  ]);
  const extras = detalles.length
    ? await ejecutor.select().from(extrasServicio).where(inArray(extrasServicio.detalleId, detalles.map((f) => f.d.id))).orderBy(asc(extrasServicio.orden))
    : [];
  const extrasDe = new Map();
  for (const x of extras) {
    if (!extrasDe.has(x.detalleId)) extrasDe.set(x.detalleId, []);
    extrasDe.get(x.detalleId).push(sinVacios({
      descripcion: x.descripcion, monto: x.monto, comisionable: x.comisionable, porcentaje: x.porcentaje,
      montoComisionable: x.montoComisionable, _id: x.id, total: x.total, id: x.id,
    }));
  }
  for (const { d, nombreProveedor } of detalles) {
    mapa.get(d.reservacionId).detalle.push(sinVacios({
      idProveedor: poblarProveedor ? { _id: d.proveedorId, nombreProveedor, id: d.proveedorId } : d.proveedorId,
      claveReservacion: d.claveReservacion, montoReservacion: d.montoReservacion, porcentajeReservacion: d.porcentajeReservacion,
      montoComisionable: d.montoComisionable, totalReservacion: d.totalReservacion,
      extras: extrasDe.get(d.id) || [], pagado: d.pagado, _id: d.id,
    }));
  }
  for (const p of peticiones) {
    mapa.get(p.reservacionId).peticiones.push(sinVacios({
      descripcion: p.descripcion, canal: p.canal, estatus: p.estatus, motivo: p.motivo,
      fechaSolicitud: p.fechaSolicitud, fechaEnviada: p.fechaEnviada, fechaRespuesta: p.fechaRespuesta,
      registradoPor: p.registradoPor, pendiente: p.pendienteId, _id: p.id,
    }));
  }
  for (const doc of documentos) {
    mapa.get(doc.reservacionId).documentos.push(sinVacios({ nombre: doc.nombre, estatus: doc.estatus, actualizado: doc.actualizado, _id: doc.id }));
  }
  return mapa;
}

// Fila + anidados -> la forma que entregaba Mongoose (con los virtuales id y totalViaje).
// cliente / agente: objetos poblados, o se usan los ids.
// conId: como toObject({ virtuals: true }) de la ficha, que agrega el virtual
// `id` también a los poblados y a cada subdocumento.
export function aApi(fila, anidados, { cliente, agente, conId = false } = {}) {
  if (conId) {
    const ponerId = (o) => (o && typeof o === 'object' && o._id ? { ...o, id: o._id } : o);
    const { detalle = [], peticiones = [], documentos } = anidados || {};
    return aApi(fila, {
      detalle: detalle.map((d) => ponerId({ ...d, extras: d.extras })),
      peticiones: peticiones.map(ponerId),
      documentos: documentos?.map(ponerId),
    }, { cliente: ponerId(cliente), agente: ponerId(agente) });
  }
  const pagoComision = sinVacios({
    monto: fila.comisionMonto, porcentaje: fila.comisionPorcentaje, especial: fila.comisionEspecial, base: fila.comisionBase,
    moneda: fila.comisionMoneda, fechaLiquidacion: fila.comisionFechaLiquidacion, fecha: fila.comisionFecha, pagadoPor: fila.comisionPagadaPor,
  });
  const { detalle = [], peticiones = [], documentos = [] } = anidados || {};
  return sinVacios({
    pagadalagente: fila.pagadaAlAgente, _id: fila.id, empresa: fila.empresaId,
    idCliente: cliente ?? fila.clienteId, agente: agente ?? fila.agenteId,
    fechaEntrada: fila.fechaEntrada, fechaSalida: fila.fechaSalida, destino: fila.destino, descripcion: fila.descripcion,
    montoTotal: fila.montoTotal, moneda: fila.moneda, notas: fila.notas, detalleReservacion: detalle,
    estatus: fila.estatus, abonado: fila.abonado,
    pagoComision: Object.keys(pagoComision).length ? pagoComision : undefined,
    peticiones, createdAt: fila.createdAt, updatedAt: fila.updatedAt,
    documentos: fila.documentosIniciados ? documentos : undefined,
    totalViaje: detalle.reduce((acc, d) => acc + (d.totalReservacion || 0), 0),
    id: fila.id,
  });
}

export { reservaciones };
