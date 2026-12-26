// Validación de datos antes de guardar en Postgres (lo que hacía Mongoose).
// Junta todos los mensajes y lanza un solo error 400, igual que el manejador de
// ValidationError de server/app.js: { error: 'mensaje 1 mensaje 2' }.

export class ErrorValidacion extends Error {
  constructor(mensajes) {
    super(mensajes.join(' '));
    this.status = 400;
    this.mensajes = mensajes;
  }
}

// reglas: [[condiciónDeError, mensaje], ...]; se lanzan todas las que fallen.
export function validar(reglas) {
  const mensajes = reglas.filter(([falla]) => falla).map(([, mensaje]) => mensaje);
  if (mensajes.length) throw new ErrorValidacion(mensajes);
}

// Texto como lo dejaba Mongoose con trim: true ('' se conserva como '').
export const recortar = (v) => (typeof v === 'string' ? v.trim() : v);
export const vacio = (v) => v === undefined || v === null || v === '';
