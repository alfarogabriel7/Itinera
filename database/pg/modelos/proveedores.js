// Proveedores en Postgres: normalización, validación y formato de la API.
// Equivale a database/models/Proveedor.js.
import { validar, vacio } from '../validar.js';

const TEXTO = ['nombreProveedor', 'telefono1', 'telefono2', 'numeroCuenta1', 'numeroCuenta2'];
const CUENTA = /^\d+$/;

// Como el esquema: trim; texto vacío -> null. El % vacío cuenta como 0.
export function normalizar(datos) {
  const salida = {};
  for (const [campo, valor] of Object.entries(datos)) {
    if (valor === undefined) continue;
    if (TEXTO.includes(campo)) {
      const texto = valor == null ? '' : String(valor).trim();
      salida[campo] = texto === '' ? null : texto;
    } else if (campo === 'porcentajeComision') {
      salida.porcentajeComision = valor === null || valor === '' ? 0 : Number(valor);
    } else {
      salida[campo] = valor;
    }
  }
  return salida;
}

// Valida el proveedor completo como quedaría (lo que hacía save()).
export function validarProveedor(d) {
  const pct = d.porcentajeComision;
  validar([
    [vacio(d.nombreProveedor), 'El nombre del proveedor es obligatorio.'],
    [!vacio(d.nombreProveedor) && d.nombreProveedor.length > 100, 'El nombre del proveedor no puede tener más de 100 caracteres.'],
    [vacio(d.telefono1), 'El teléfono es obligatorio.'],
    [vacio(d.numeroCuenta1), 'La cuenta bancaria es obligatoria.'],
    ...['numeroCuenta1', 'numeroCuenta2'].flatMap((c) => [
      [!vacio(d[c]) && d[c].length > 18, 'La cuenta bancaria no puede tener más de 18 dígitos.'],
      [!vacio(d[c]) && !CUENTA.test(d[c]), 'La cuenta bancaria solo puede contener números'],
    ]),
    [pct !== undefined && Number.isNaN(pct), 'El % de comisión debe ser un número.'],
    [pct < 0, 'El % de comisión no puede ser negativo'],
    [pct > 100, 'El % de comisión no puede ser mayor a 100'],
    [d.estatus !== undefined && !['Activo', 'Baja'].includes(d.estatus), 'Estatus inválido.'],
  ]);
}

export function aApi(fila) {
  if (!fila) return fila;
  return Object.fromEntries(Object.entries({
    _id: fila.id, empresa: fila.empresaId, nombreProveedor: fila.nombreProveedor,
    telefono1: fila.telefono1, telefono2: fila.telefono2, numeroCuenta1: fila.numeroCuenta1, numeroCuenta2: fila.numeroCuenta2,
    porcentajeComision: fila.porcentajeComision, estatus: fila.estatus, createdAt: fila.createdAt, updatedAt: fila.updatedAt,
  }).filter(([, v]) => v !== null && v !== undefined));
}
