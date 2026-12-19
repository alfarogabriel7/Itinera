// Agentes (usuarios) en Postgres: reglas de validación, contraseña y formato
// de la API. Equivale a database/models/Agente.js.
import bcrypt from 'bcryptjs';
import { esCorreoValido, MENSAJE_CORREO_INVALIDO, MAX_CORREO } from '../../validaciones/correo.js';
import { validar, recortar, vacio } from '../validar.js';

const SALT_ROUNDS = 12;
// Mínimo 8 caracteres, al menos una mayúscula, un número y un carácter especial.
const PASSWORD_REGEX = /^(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
const USER_ID_REGEX = /^[a-z0-9._-]+$/;
export const ROLES = ['superAdmin', 'Administrador', 'Agente'];
export const ESTATUS = ['Activo', 'Baja'];

const MSG = {
  nombre: 'El nombre es obligatorio.',
  nombreLargo: 'El nombre no puede tener más de 100 caracteres.',
  userId: 'El usuario (userId) es obligatorio',
  userIdCorto: 'El usuario debe tener al menos 3 caracteres.',
  userIdLargo: 'El usuario no puede tener más de 40 caracteres.',
  userIdFormato: 'El usuario solo puede contener letras, números, puntos, guiones y guiones bajos',
  rol: 'Rol inválido.',
  empresa: 'La empresa es obligatoria.',
  estatus: 'Estatus inválido.',
  comisionMin: 'El % de comisión del agente no puede ser negativo',
  comisionMax: 'El % de comisión del agente no puede ser mayor a 100',
  password: 'La contraseña es obligatoria',
  passwordDebil: 'La contraseña debe tener al menos 8 caracteres, una mayúscula, un número y un carácter especial',
};

// Normaliza lo que viene del body como lo hacía el esquema (trim, lowercase).
export function normalizar(datos) {
  const salida = { ...datos };
  if (salida.nombre !== undefined) salida.nombre = recortar(salida.nombre);
  if (salida.userId !== undefined) salida.userId = typeof salida.userId === 'string' ? salida.userId.trim().toLowerCase() : salida.userId;
  if (salida.correo !== undefined) salida.correo = typeof salida.correo === 'string' && salida.correo.trim() ? salida.correo.trim().toLowerCase() : null;
  return salida;
}

// Valida los campos presentes en `datos`. `completo` = alta: también exige los obligatorios.
export function validarAgente(datos, { completo = false } = {}) {
  const tiene = (campo) => completo || datos[campo] !== undefined;
  const { nombre, userId, correo, rol, estatus, porcentajeComision, password } = datos;
  const pct = Number(porcentajeComision);
  validar([
    [tiene('nombre') && vacio(nombre), MSG.nombre],
    [tiene('nombre') && !vacio(nombre) && String(nombre).length > 100, MSG.nombreLargo],
    [tiene('userId') && vacio(userId), MSG.userId],
    [tiene('userId') && !vacio(userId) && String(userId).length < 3, MSG.userIdCorto],
    [tiene('userId') && !vacio(userId) && String(userId).length > 40, MSG.userIdLargo],
    [tiene('userId') && !vacio(userId) && !USER_ID_REGEX.test(String(userId)), MSG.userIdFormato],
    [!vacio(correo) && (String(correo).length > MAX_CORREO || !esCorreoValido(correo)), MENSAJE_CORREO_INVALIDO],
    [tiene('rol') && !ROLES.includes(rol ?? 'Agente'), MSG.rol],
    [completo && (rol ?? 'Agente') !== 'superAdmin' && vacio(datos.empresaId), MSG.empresa],
    [estatus !== undefined && !ESTATUS.includes(estatus), MSG.estatus],
    [porcentajeComision !== undefined && pct < 0, MSG.comisionMin],
    [porcentajeComision !== undefined && pct > 100, MSG.comisionMax],
    [completo && vacio(password), MSG.password],
    [!vacio(password) && !PASSWORD_REGEX.test(String(password)), MSG.passwordDebil],
  ]);
}

export const hashPassword = (plano) => bcrypt.hash(plano, SALT_ROUNDS);
export const compararPassword = (plano, hash) => bcrypt.compare(plano, hash);

// Columnas para cambiar la contraseña de un agente que ya existe. Las sesiones
// abiertas se cierran (requireAuth rechaza los tokens anteriores), salvo la
// sesión `sidQueLaCambia` (cuando alguien cambia la suya).
export async function columnasCambioPassword(nueva, sidQueLaCambia = null) {
  return {
    passwordHash: await hashPassword(nueva),
    passwordCambiadoEn: new Date(),
    sesionCambioPassword: sidQueLaCambia || null,
  };
}

// Fila -> forma de la API (la que entregaba Mongoose). Nunca incluye datos de
// la contraseña. `ocultar`: campos que el solicitante no debe ver.
// `empresa`: objeto { _id, nombreEmpresa } si se pidió "poblada".
export function aApi(fila, { ocultar = [], empresa } = {}) {
  if (!fila) return fila;
  const salida = {
    _id: fila.id,
    nombre: fila.nombre,
    userId: fila.userId,
    ...(fila.correo ? { correo: fila.correo } : {}),
    rol: fila.rol,
    ...(fila.empresaId ? { empresa: empresa ?? fila.empresaId } : {}),
    estatus: fila.estatus,
    porcentajeComision: fila.porcentajeComision,
    createdAt: fila.createdAt,
    updatedAt: fila.updatedAt,
  };
  for (const campo of ocultar) delete salida[campo];
  return salida;
}
