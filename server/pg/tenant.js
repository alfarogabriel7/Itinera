// Equivalentes en Postgres de server/middleware/tenant.js y utils/paginacion.js.
// Las reglas de "quién ve qué" son las mismas; aquí producen condiciones SQL
// de Drizzle en vez de filtros de Mongo.
import { and, eq, inArray, sql, count } from 'drizzle-orm';
import { esUuid } from '../../database/pg/ids.js';
import { errorHttp } from '../middleware/tenant.js';
import { leerPaginacion, sobre } from '../utils/paginacion.js';

// Lo que no depende de la base se reutiliza tal cual.
export { errorHttp, soloCampos, idDe, empresaDeLaSesion, bloquearSuperAdmin, sinSuperAdmin, usuarioDeLaSesion } from '../middleware/tenant.js';

// Id de la URL o del body: si no es uuid, 400 (igual que el CastError de Mongo).
export function idValido(valor, campo = '_id') {
  if (!esUuid(String(valor ?? ''))) throw errorHttp(400, `Valor inválido para ${campo}.`);
  return String(valor);
}

// Condición de empresa (y, si aplica, de agente) para listados. superAdmin no queda acotado.
// tabla: la tabla de Drizzle; debe tener empresaId (y agenteId si porAgente).
export function condicionEmpresa(req, tabla, { porAgente = false } = {}) {
  if (req.agente.rol === 'superAdmin') return undefined;
  const condiciones = [eq(tabla.empresaId, req.agente.empresa)];
  if (porAgente && req.agente.rol === 'Agente') condiciones.push(eq(tabla.agenteId, req.agente.id));
  return and(...condiciones);
}

// ?mios=1 o ?agente=<id> (no es restricción de acceso, es filtro del listado).
export function condicionPorAgente(req, columna) {
  if (req.query.mios === '1') return eq(columna, req.agente.id);
  if (req.query.agente) {
    if (!esUuid(String(req.query.agente))) throw errorHttp(400, 'Agente inválido.');
    return eq(columna, String(req.query.agente));
  }
  return undefined;
}

// Un registro ya cargado, ¿está en el alcance del solicitante?
// fila: con empresaId (y agenteId si porAgente).
export function perteneceAlAlcance(fila, req, { porAgente = false } = {}) {
  if (req.agente.rol === 'superAdmin') return true;
  if (String(fila.empresaId ?? '') !== String(req.agente.empresa || '')) return false;
  if (porAgente && req.agente.rol === 'Agente') return String(fila.agenteId) === String(req.agente.id);
  return true;
}

// Integridad entre empresas: todos los ids existen en `tabla` y son de `empresa`
// (más las condiciones de `extra`). Si no, 400 con `mensaje`.
export async function asegurarMismaEmpresa(ejecutor, tabla, ids, empresa, mensaje, extra) {
  const unicos = [...new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean).map(String))];
  if (!unicos.length) return;
  if (!unicos.every((id) => esUuid(id))) throw errorHttp(400, mensaje);
  const [{ total }] = await ejecutor.select({ total: count() }).from(tabla)
    .where(and(inArray(tabla.id, unicos), eq(tabla.empresaId, empresa), extra));
  if (Number(total) !== unicos.length) throw errorHttp(400, mensaje);
}

// Búsqueda de texto: sin acentos ni mayúsculas, como regexBusqueda de Mongo.
// Devuelve una función columna -> condición, o null si no hay texto.
//   const busca = busqueda(req.query.q); if (busca) where.push(or(busca(t.nombre), busca(t.userId)))
export function busqueda(q) {
  const texto = String(q || '').trim().slice(0, 100);
  if (!texto) return null;
  // % y _ son comodines de LIKE: se escapan para buscarlos como texto.
  const patron = `%${texto.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return (columna) => sql`f_unaccent(lower(${columna})) like f_unaccent(lower(${patron}))`;
}

// Orden pedido por query (?orden=nombre) traducido a uno permitido.
export function ordenDe(req, opciones, porDefecto) {
  return opciones[req.query.orden] || porDefecto;
}

// Texto ordenado byte a byte (COLLATE "C"), igual que Mongo.
export const ascTexto = (columna) => sql`${columna} collate "C" asc`;
export const descTexto = (columna) => sql`${columna} collate "C" desc`;

// Listado paginado con el formato de siempre: { datos, total, pagina, porPagina, totalPaginas }.
//   consulta(limite, saltar): devuelve las filas de la página (ya ordenadas; el
//     orden debe terminar en id desc, como el _id: -1 de Mongo, para desempatar).
//   contar: consulta de Drizzle que devuelve [{ total }].
export async function paginar(req, { consulta, contar }) {
  const p = leerPaginacion(req);
  const [datos, [{ total }]] = await Promise.all([consulta(p.porPagina, p.saltar), contar]);
  return sobre(datos, Number(total), p);
}

export { count };
