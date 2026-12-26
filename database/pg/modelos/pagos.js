// Cobros al cliente (pagos) y pagos a proveedores en Postgres: validación y
// formato de la API. Equivale a database/models/Pago.js y PagoProveedor.js.
import { eq, inArray } from 'drizzle-orm';
import { comprobantes } from '../esquema.js';
import { validar, vacio } from '../validar.js';

export const FORMAS_PAGO = ['Efectivo', 'Tarjeta de Crédito', 'Tarjeta de Débito', 'Transferencia', 'Depósito'];

// Lo que hacía el esquema al guardar (create).
export function validarPago(d) {
  validar([
    [vacio(d.formaPago), 'La forma de pago es obligatoria.'],
    [!vacio(d.formaPago) && !FORMAS_PAGO.includes(d.formaPago), 'Forma de pago inválida.'],
    [typeof d.referencia === 'string' && d.referencia.length > 60, 'La referencia no puede tener más de 60 caracteres.'],
  ]);
}

// Referencia: trim; vacía -> sin referencia.
export const limpiarReferencia = (valor) => String(valor || '').trim() || null;

// Metadatos del comprobante por id (el archivo vive aparte; fase 5: Storage).
export async function cargarComprobantes(ejecutor, ids) {
  const unicos = [...new Set(ids.filter(Boolean))];
  if (!unicos.length) return new Map();
  const filas = await ejecutor.select().from(comprobantes).where(inArray(comprobantes.id, unicos));
  return new Map(filas.map((c) => [c.id, c]));
}
export const cargarComprobante = async (ejecutor, id) => (id ? (await ejecutor.select().from(comprobantes).where(eq(comprobantes.id, id)))[0] : undefined);

const sinNulos = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));

// Fila -> forma de Mongoose. agente / proveedor: objetos poblados
// ({_id, nombre, userId} / {_id, nombreProveedor}) o, si no se pasan, el id.
// comprobante: fila de comprobantes (si tiene).
export function aApi(fila, { agente, proveedor, comprobante } = {}) {
  if (!fila) return fila;
  return sinNulos({
    _id: fila.id,
    empresa: fila.empresaId,
    agente: agente ?? fila.agenteId,
    idReservacion: fila.reservacionId,
    idDetalle: fila.detalleId,
    idProveedor: proveedor ?? fila.proveedorId,
    monto: fila.monto,
    moneda: fila.moneda,
    formaPago: fila.formaPago,
    fecha: fila.fecha,
    referencia: fila.referencia,
    comprobante: comprobante
      ? { id: comprobante.id, nombreArchivo: comprobante.nombreArchivo, tipo: comprobante.tipo, tamano: comprobante.tamano, fechaSubida: comprobante.createdAt }
      : undefined,
    estatus: fila.estatus,
    autorizadoPor: fila.autorizadoPor,
    fechaAutorizacion: fila.fechaAutorizacion,
    motivoCancelacion: fila.motivoCancelacion,
    fechaCancelacion: fila.fechaCancelacion,
    canceladoPor: fila.canceladoPor,
    createdAt: fila.createdAt,
    updatedAt: fila.updatedAt,
  });
}
