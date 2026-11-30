// Regla única del correo electrónico de toda la plataforma. La usan:
//   - los modelos (database/models/*.js) con campoCorreo(), para que el
//     servidor rechace un correo inválido venga de donde venga;
//   - las pantallas con <CampoCorreo> (src/components/common/CampoCorreo.jsx)
//     y errorCorreo() antes de guardar.
// Un módulo nuevo con correo solo necesita campoCorreo() en su modelo y
// <CampoCorreo> en su formulario.
//
// Permitido: letras a-z (sin ñ ni acentos), números y los caracteres @ . - _
// Forma: usuario@dominio.ext
//   - antes de la @: sin puntos al inicio, al final ni seguidos;
//   - el dominio en partes separadas por punto que no empiezan ni terminan
//     con guion (ni llevan guion bajo), y una terminación de 2 o más letras.

export const CORREO_REGEX = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
export const MAX_CORREO = 120;
export const CARACTERES_CORREO = 'Solo letras sin acentos ni ñ, números y los caracteres @ . - _';
export const MENSAJE_CORREO_INVALIDO = `El correo electrónico no es válido: debe tener la forma usuario@dominio.com. ${CARACTERES_CORREO}.`;

// Para usar al escribir: pasa a minúsculas, quita lo no permitido y deja una sola @.
export function limpiarCorreo(texto) {
  const permitido = String(texto ?? '').toLowerCase().replace(/[^a-z0-9@._-]/g, '');
  const arroba = permitido.indexOf('@');
  return arroba === -1 ? permitido : permitido.slice(0, arroba + 1) + permitido.slice(arroba + 1).replace(/@/g, '');
}

export function esCorreoValido(correo) {
  const valor = String(correo ?? '').trim().toLowerCase();
  return valor.length <= MAX_CORREO && CORREO_REGEX.test(valor);
}

// '' si está vacío o es válido; si no, el mensaje para mostrar al usuario.
// (Que el correo sea obligatorio lo decide cada formulario.)
export function errorCorreo(correo) {
  if (!String(correo ?? '').trim()) return '';
  return esCorreoValido(correo) ? '' : MENSAJE_CORREO_INVALIDO;
}

// Definición del campo para un esquema de Mongoose (sin importar mongoose, para
// que este archivo también lo pueda usar el navegador).
// Vacío ('' o solo espacios) se guarda como "sin correo" (undefined).
export function campoCorreo(extra = {}) {
  return {
    type: String,
    trim: true,
    lowercase: true,
    maxlength: [MAX_CORREO, `El correo electrónico no puede tener más de ${MAX_CORREO} caracteres.`],
    set: (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    match: [CORREO_REGEX, MENSAJE_CORREO_INVALIDO],
    ...extra,
  };
}
