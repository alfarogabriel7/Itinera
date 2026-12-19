// Empresas (agencias) en Postgres: normalización, validación y formato de la
// API. Equivale a database/models/Empresa.js.
import { esCorreoValido, MENSAJE_CORREO_INVALIDO, MAX_CORREO } from '../../validaciones/correo.js';
import { NOMBRES_ESTADOS } from '../../catalogos/estados.js';
import { normalizarTema } from '../../catalogos/temas.js';
import { validar, vacio } from '../validar.js';

export const ESTATUS = ['Activo', 'Baja'];

// Campos del body (nombre de la API) -> columna (mismo nombre en camelCase).
export const CAMPOS_TEXTO = ['nombreEmpresa', 'correo', 'nombreTitular', 'codigoPostal', 'direccion', 'colonia',
  'telefonoPrincipal', 'telefonoSecundario', 'rfc', 'ciudad', 'estado', 'pais'];

// Como el esquema de Mongoose: trim; correo en minúsculas; RFC en mayúsculas;
// tema normalizado ('itinera' o desconocido -> predeterminado). Texto vacío -> null.
export function normalizar(datos) {
  const salida = {};
  for (const [campo, valor] of Object.entries(datos)) {
    if (valor === undefined) continue;
    if (CAMPOS_TEXTO.includes(campo)) {
      const texto = valor == null ? '' : String(valor).trim();
      salida[campo] = texto === '' ? null : campo === 'correo' ? texto.toLowerCase() : campo === 'rfc' ? texto.toUpperCase() : texto;
    } else if (campo === 'tema') {
      salida.tema = normalizarTema(valor);
    } else {
      salida[campo] = valor;
    }
  }
  return salida;
}

// `completo` = alta (exige los obligatorios). En edición solo se revisan los campos que vienen.
export function validarEmpresa(d, { completo = false } = {}) {
  const viene = (campo) => completo || campo in d;
  const largo = (campo, max) => !vacio(d[campo]) && String(d[campo]).length > max;
  validar([
    [viene('nombreEmpresa') && vacio(d.nombreEmpresa), 'El nombre de la empresa es obligatorio.'],
    [largo('nombreEmpresa', 150), 'El nombre de la empresa no puede tener más de 150 caracteres.'],
    [!vacio(d.correo) && (String(d.correo).length > MAX_CORREO || !esCorreoValido(d.correo)), MENSAJE_CORREO_INVALIDO],
    [largo('nombreTitular', 120), 'El nombre del titular no puede tener más de 120 caracteres.'],
    [!vacio(d.codigoPostal) && !/^\d{5}$/.test(d.codigoPostal), 'El código postal debe tener 5 dígitos'],
    [largo('colonia', 100), 'La colonia no puede tener más de 100 caracteres.'],
    [viene('telefonoPrincipal') && vacio(d.telefonoPrincipal), 'El teléfono principal es obligatorio.'],
    [viene('rfc') && vacio(d.rfc), 'El RFC es obligatorio.'],
    [largo('rfc', 13), 'El RFC no puede tener más de 13 caracteres.'],
    [!vacio(d.estado) && !NOMBRES_ESTADOS.includes(d.estado), 'Estado inválido'],
    [viene('pais') && vacio(d.pais), 'El país es obligatorio.'],
    [d.estatus !== undefined && !ESTATUS.includes(d.estatus), 'Estatus inválido.'],
  ]);
}

const sinNulos = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));

export const logoDe = (fila) => (fila.logoTipo ? { tipo: fila.logoTipo, tamano: fila.logoTamano, actualizado: fila.logoActualizado } : undefined);
export const configuracionDe = (fila) => ({
  autorizarPagosClientes: fila.autorizarPagosClientes,
  autorizarPagosProveedores: fila.autorizarPagosProveedores,
});

// Fila -> forma de la API (la de Mongoose; el archivo del logo nunca va aquí).
export function aApi(fila) {
  if (!fila) return fila;
  return sinNulos({
    _id: fila.id,
    nombreEmpresa: fila.nombreEmpresa,
    correo: fila.correo,
    nombreTitular: fila.nombreTitular,
    codigoPostal: fila.codigoPostal,
    direccion: fila.direccion,
    colonia: fila.colonia,
    telefonoPrincipal: fila.telefonoPrincipal,
    telefonoSecundario: fila.telefonoSecundario,
    rfc: fila.rfc,
    ciudad: fila.ciudad,
    estado: fila.estado,
    pais: fila.pais,
    estatus: fila.estatus,
    tema: fila.tema,
    logo: logoDe(fila),
    configuracion: configuracionDe(fila),
    createdAt: fila.createdAt,
    updatedAt: fila.updatedAt,
  });
}
