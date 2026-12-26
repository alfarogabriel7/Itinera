// Identificadores en Postgres: uuid.
//
// Los registros que vienen de Mongo conservan su identidad con una conversión
// fija (12 bytes del ObjectId en los últimos 12 del uuid):
//   65a1b2c3d4e5f60718293a4b  <->  00000000-65a1-b2c3-d4e5-f60718293a4b
// Así se pueden convertir también las referencias guardadas como texto
// (bitácora, pendientes.origen) y los folios de recibo (últimos 8 caracteres)
// no cambian.

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const esObjectId = (v) => typeof v === 'string' && OBJECT_ID.test(v);

// Valida un id que llega en la URL o el body antes de consultar (reemplaza a
// mongoose.isValidObjectId): un id mal formado es 400/404, no un error de la base.
export const esUuid = (v) => typeof v === 'string' && UUID.test(v);

export function uuidDesdeObjectId(oid) {
  const h = String(oid).toLowerCase();
  if (!OBJECT_ID.test(h)) throw new Error(`ObjectId inválido: ${oid}`);
  return `00000000-${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}-${h.slice(12)}`;
}

// null si el uuid no vino de Mongo (registros creados ya en Postgres).
export function objectIdDesdeUuid(id) {
  const s = String(id).toLowerCase();
  if (!UUID.test(s) || !s.startsWith('00000000-')) return null;
  return s.slice(9).replace(/-/g, '');
}

// Para la migración: acepta ObjectId (de mongoose o texto) o nada.
export function convertirId(valor) {
  if (valor == null) return null;
  return uuidDesdeObjectId(String(valor));
}
