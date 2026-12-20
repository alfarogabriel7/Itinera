// Bitácora en Postgres: misma interfaz y mismas reglas que database/utils/bitacora.js.
// `ejecutor` es opcional: pásale `tx` para que el registro quede dentro de la
// misma transacción que el cambio (si el cambio se deshace, la bitácora también).
import { db } from './conexion.js';
import { bitacora } from './esquema.js';

// Igual que textoBitacora de Mongo, pero el id de la reservación dentro del
// texto puede ser uuid (los registros copiados y los nuevos) u ObjectId.
const ID = '(?:[0-9a-f]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
const REFERENCIA = new RegExp(` · reservación ${ID} \\(([^)]*)\\)`, 'g');
export function textoBitacora(valor) {
  if (typeof valor !== 'string') return valor;
  return valor.replace(REFERENCIA, ' · viaje a $1').replace(/ ·(?=\S)/g, ' · ');
}

const CAMPOS_IGNORADOS = new Set(['_id', '__v', 'createdAt', 'updatedAt', 'password']);

function aTexto(valor) {
  if (valor === undefined || valor === null) return '';
  if (valor instanceof Date) return valor.toISOString();
  return String(valor);
}

// jsonb no guarda Date: se guarda en texto ISO (lo mismo que la API entregaba).
const aJson = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

export async function registrarCambios({ entidad, entidadId, anterior, nuevo, usuario, empresa }, ejecutor = db()) {
  const cambios = [];
  for (const campo of Object.keys(nuevo)) {
    if (CAMPOS_IGNORADOS.has(campo)) continue;
    const valorAnterior = anterior[campo];
    const valorNuevo = nuevo[campo];
    if (valorNuevo === undefined) continue; // el campo no venía en la petición
    if (aTexto(valorAnterior) === aTexto(valorNuevo)) continue;
    cambios.push({
      entidad, entidadId: String(entidadId), campo,
      valorAnterior: aJson(valorAnterior), valorNuevo: aJson(valorNuevo),
      usuario: usuario ?? null, empresaId: empresa ? String(empresa) : null,
    });
  }
  if (cambios.length) await ejecutor.insert(bitacora).values(cambios);
}

export async function registrarEvento({ entidad, entidadId, empresa, evento, detalle, usuario }, ejecutor = db()) {
  await ejecutor.insert(bitacora).values({
    entidad, entidadId: String(entidadId), campo: evento,
    valorAnterior: null, valorNuevo: aJson(detalle),
    usuario: usuario ?? null, empresaId: empresa ? String(empresa) : null,
  });
}
