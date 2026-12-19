// Clientes y Prospectos en Postgres: normalización, validación y formato de la
// API. Equivale a database/models/Cliente.js y Prospecto.js (comparten casi
// todos los campos de contacto).
import { esCorreoValido, MENSAJE_CORREO_INVALIDO, MAX_CORREO } from '../../validaciones/correo.js';
import { validar, vacio } from '../validar.js';
import { ErrorValidacion } from '../validar.js';

export const TIPOS_DOCUMENTO = ['INE', 'Pasaporte', 'Cédula'];
const TEXTO = ['nombreCompleto', 'correo', 'telefono', 'direccion', 'ciudad', 'observaciones', 'pais', 'numeroDocumento'];

// Día de calendario (la fecha de nacimiento se guarda sin hora): '' o null -> null.
export function diaDe(valor) {
  if (valor === '' || valor === null) return null;
  const fecha = new Date(valor);
  if (Number.isNaN(fecha.getTime())) throw new ErrorValidacion(['Fecha de nacimiento inválida.']);
  return new Date(Date.UTC(fecha.getUTCFullYear(), fecha.getUTCMonth(), fecha.getUTCDate()));
}

// Como los esquemas: trim; correo en minúsculas (vacío = sin correo); número de
// documento en mayúsculas. Texto vacío -> null.
export function normalizar(datos) {
  const salida = {};
  for (const [campo, valor] of Object.entries(datos)) {
    if (valor === undefined) continue;
    if (TEXTO.includes(campo)) {
      const texto = valor == null ? '' : String(valor).trim();
      salida[campo] = texto === '' ? null : campo === 'correo' ? texto.toLowerCase() : campo === 'numeroDocumento' ? texto.toUpperCase() : texto;
    } else if (campo === 'fechaNacimiento') {
      salida.fechaNacimiento = diaDe(valor);
    } else {
      salida[campo] = valor;
    }
  }
  return salida;
}

// Valida el registro completo como quedaría (lo que hacía save() de Mongoose).
// `crudo`: el body sin normalizar, para las reglas que distinguen '' de null.
export function validarPersona(d, { esCliente, crudo = {} }) {
  validar([
    [vacio(d.nombreCompleto), 'El nombre completo es obligatorio.'],
    [!vacio(d.nombreCompleto) && d.nombreCompleto.length > 120, 'El nombre no puede tener más de 120 caracteres.'],
    // Mongoose: '' no es un tipo de documento válido; null sí (= sin documento).
    [esCliente && crudo.tipoDocumento !== undefined && crudo.tipoDocumento !== null && !TIPOS_DOCUMENTO.includes(crudo.tipoDocumento),
      'Tipo de documento inválido: usa INE, Pasaporte o Cédula.'],
    [esCliente && !vacio(d.numeroDocumento) && d.numeroDocumento.length > 20, 'El número de documento no puede tener más de 20 caracteres.'],
    [esCliente && !vacio(d.numeroDocumento) && !/^[A-Z0-9]*$/.test(d.numeroDocumento), 'El número de documento solo puede contener letras y números'],
    [!vacio(d.correo) && (d.correo.length > MAX_CORREO || !esCorreoValido(d.correo)), MENSAJE_CORREO_INVALIDO],
    [vacio(d.telefono), 'El teléfono es obligatorio.'],
    [esCliente && !vacio(d.observaciones) && d.observaciones.length > 1000, 'Las observaciones no pueden tener más de 1000 caracteres.'],
    [vacio(d.pais), 'El país es obligatorio.'],
    [esCliente && d.estatus !== undefined && !['Activo', 'Baja'].includes(d.estatus), 'Estatus inválido.'],
  ]);
}

const sinNulos = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));

// agente: objeto poblado ({ _id, nombre, userId? }) o el id.
export function clienteApi(fila, { agente, notas = [] } = {}) {
  if (!fila) return fila;
  return sinNulos({
    _id: fila.id, empresa: fila.empresaId, agente: agente ?? fila.agenteId,
    nombreCompleto: fila.nombreCompleto, tipoDocumento: fila.tipoDocumento, numeroDocumento: fila.numeroDocumento,
    correo: fila.correo, telefono: fila.telefono, direccion: fila.direccion, fechaNacimiento: fila.fechaNacimiento,
    ciudad: fila.ciudad, observaciones: fila.observaciones, notas, pais: fila.pais, estatus: fila.estatus,
    createdAt: fila.createdAt, updatedAt: fila.updatedAt,
  });
}

export function prospectoApi(fila, { agente, notas = [] } = {}) {
  if (!fila) return fila;
  return sinNulos({
    _id: fila.id, empresa: fila.empresaId, agente: agente ?? fila.agenteId,
    nombreCompleto: fila.nombreCompleto, correo: fila.correo, telefono: fila.telefono, direccion: fila.direccion,
    fechaNacimiento: fila.fechaNacimiento, ciudad: fila.ciudad, pais: fila.pais, estatus: fila.estatus,
    fechaRegistro: fila.fechaRegistro, notas, createdAt: fila.createdAt, updatedAt: fila.updatedAt,
  });
}
