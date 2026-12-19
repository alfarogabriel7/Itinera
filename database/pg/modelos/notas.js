// Notas de seguimiento (y sus acciones) de Clientes y Prospectos en Postgres.
// Equivale a database/models/notas.js: en Mongo iban dentro del registro; aquí
// están en notas_seguimiento y acciones_nota.
import { and, asc, eq, inArray } from 'drizzle-orm';
import crypto from 'node:crypto';
import { notasSeguimiento, accionesNota } from '../esquema.js';
import { esUuid } from '../ids.js';
import { validar, vacio } from '../validar.js';

export const ESTATUS_ACCION = ['En seguimiento', 'Completada'];

const columnaDe = (tipo) => (tipo === 'cliente' ? notasSeguimiento.clienteId : notasSeguimiento.prospectoId);

const accionApi = (a) => ({
  _id: a.id, descripcion: a.descripcion, estatus: a.estatus, fecha: a.fecha,
  ...(a.fechaCompletada ? { fechaCompletada: a.fechaCompletada } : {}),
  ...(a.migradaACliente != null ? { migradaACliente: a.migradaACliente } : {}),
  ...(a.migradaAPendiente != null ? { migradaAPendiente: a.migradaAPendiente } : {}),
});

// Notas de varios registros: Map(idRegistro -> [nota con accionesNotas]) en su orden.
export async function cargarNotas(ejecutor, tipo, ids) {
  const mapa = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return mapa;
  const columna = columnaDe(tipo);
  const notas = await ejecutor.select().from(notasSeguimiento).where(inArray(columna, ids)).orderBy(asc(notasSeguimiento.orden));
  const acciones = notas.length
    ? await ejecutor.select().from(accionesNota).where(inArray(accionesNota.notaId, notas.map((n) => n.id))).orderBy(asc(accionesNota.orden))
    : [];
  const porNota = new Map(notas.map((n) => [n.id, []]));
  for (const a of acciones) porNota.get(a.notaId).push(accionApi(a));
  for (const n of notas) {
    const registro = tipo === 'cliente' ? n.clienteId : n.prospectoId;
    mapa.get(registro)?.push({ _id: n.id, texto: n.texto, fecha: n.fecha, accionesNotas: porNota.get(n.id) });
  }
  return mapa;
}

// Valida la lista de notas que manda el formulario.
export function validarNotas(notas) {
  if (notas === undefined || notas === null) return;
  if (!Array.isArray(notas)) validar([[true, 'Las notas deben ser una lista.']]);
  const reglas = [];
  for (const n of notas) {
    const texto = typeof n?.texto === 'string' ? n.texto.trim() : n?.texto;
    reglas.push([vacio(texto), 'El texto de la nota es obligatorio.']);
    reglas.push([!vacio(texto) && String(texto).length > 1000, 'La nota no puede tener más de 1000 caracteres.']);
    for (const a of n?.accionesNotas || []) {
      const descripcion = typeof a?.descripcion === 'string' ? a.descripcion.trim() : a?.descripcion;
      reglas.push([vacio(descripcion), 'La descripción de la acción es obligatoria.']);
      reglas.push([!vacio(descripcion) && String(descripcion).length > 300, 'La acción no puede tener más de 300 caracteres.']);
      reglas.push([a?.estatus !== undefined && !ESTATUS_ACCION.includes(a.estatus), 'Estatus de acción inválido.']);
      reglas.push([a?.fecha && Number.isNaN(new Date(a.fecha).getTime()), 'Fecha de acción inválida.']);
    }
    reglas.push([n?.fecha && Number.isNaN(new Date(n.fecha).getTime()), 'Fecha de nota inválida.']);
  }
  validar(reglas);
}

// Regla del hook de Mongoose: una acción "Completada" lleva fecha de completado
// (si no trae, ahora); si no está completada, no lleva fecha ni marcas de migración.
function reglaAccion(a, ahora) {
  const completada = a.estatus === 'Completada';
  return {
    estatus: completada ? 'Completada' : 'En seguimiento',
    fechaCompletada: completada ? (a.fechaCompletada ? new Date(a.fechaCompletada) : ahora) : null,
    migradaACliente: completada ? (a.migradaACliente ?? null) : null,
    migradaAPendiente: completada ? (a.migradaAPendiente ?? null) : null,
  };
}

// Reemplaza todas las notas de un registro por las que manda el formulario
// (como `registro.notas = [...]` en Mongo). Las que traen _id conservan su id
// solo si ya eran de este registro; las demás reciben uno nuevo.
// registro: { tipo: 'cliente'|'prospecto', id, empresaId }
export async function reemplazarNotas(tx, registro, notas) {
  const ahora = new Date();
  const columna = columnaDe(registro.tipo);
  const actuales = await tx.select({ id: notasSeguimiento.id }).from(notasSeguimiento).where(eq(columna, registro.id));
  const idsNotas = new Set(actuales.map((n) => n.id));
  const idsAcciones = new Set(actuales.length
    ? (await tx.select({ id: accionesNota.id }).from(accionesNota).where(inArray(accionesNota.notaId, [...idsNotas]))).map((a) => a.id)
    : []);
  if (actuales.length) await tx.delete(notasSeguimiento).where(eq(columna, registro.id)); // las acciones se borran en cascada

  const filasNotas = [];
  const filasAcciones = [];
  (notas || []).forEach((n, orden) => {
    const idNota = esUuid(String(n._id ?? '')) && idsNotas.has(String(n._id)) ? String(n._id) : crypto.randomUUID();
    filasNotas.push({
      id: idNota, empresaId: registro.empresaId,
      clienteId: registro.tipo === 'cliente' ? registro.id : null,
      prospectoId: registro.tipo === 'prospecto' ? registro.id : null,
      texto: String(n.texto).trim(), fecha: n.fecha ? new Date(n.fecha) : ahora, orden,
    });
    (n.accionesNotas || []).forEach((a, ordenAccion) => {
      filasAcciones.push({
        id: esUuid(String(a._id ?? '')) && idsAcciones.has(String(a._id)) ? String(a._id) : crypto.randomUUID(),
        notaId: idNota, descripcion: String(a.descripcion).trim(), fecha: a.fecha ? new Date(a.fecha) : ahora,
        orden: ordenAccion, ...reglaAccion(a, ahora),
      });
    });
  });
  if (filasNotas.length) await tx.insert(notasSeguimiento).values(filasNotas);
  if (filasAcciones.length) await tx.insert(accionesNota).values(filasAcciones);
}

// Cambia el estatus de una acción de un registro. Devuelve la acción actualizada.
export async function cambiarEstatusAccion(tx, registro, idNota, idAccion, estatus, errorHttp) {
  if (!ESTATUS_ACCION.includes(estatus)) throw errorHttp(400, 'Estatus inválido: usa "Completada" o "En seguimiento".');
  if (!esUuid(String(idNota)) || !esUuid(String(idAccion))) throw errorHttp(404, 'Acción no encontrada');
  const [accion] = await tx.select({ accion: accionesNota }).from(accionesNota)
    .innerJoin(notasSeguimiento, eq(notasSeguimiento.id, accionesNota.notaId))
    .where(and(eq(accionesNota.id, idAccion), eq(notasSeguimiento.id, idNota), eq(columnaDe(registro.tipo), registro.id)));
  if (!accion) throw errorHttp(404, 'Acción no encontrada');
  const actual = accion.accion;
  // Igual que el hook: solo cambia lo que el estatus nuevo implica.
  const cambios = estatus === 'Completada'
    ? { estatus, fechaCompletada: actual.fechaCompletada ?? new Date() }
    : { estatus, fechaCompletada: null, migradaACliente: null, migradaAPendiente: null };
  const [actualizada] = await tx.update(accionesNota).set(cambios).where(eq(accionesNota.id, idAccion)).returning();
  return actualizada;
}

// Copia de seguimiento al convertir un prospecto: las notas con acciones "En
// seguimiento", con su texto y fecha, y solo esas acciones (ids nuevos).
export async function copiarSeguimientoACliente(tx, notasProspecto, cliente) {
  const filasNotas = [];
  const filasAcciones = [];
  let orden = 0;
  for (const n of notasProspecto) {
    const pendientes = n.accionesNotas.filter((a) => a.estatus === 'En seguimiento');
    if (!pendientes.length) continue;
    const idNota = crypto.randomUUID();
    filasNotas.push({ id: idNota, empresaId: cliente.empresaId, clienteId: cliente.id, texto: n.texto, fecha: n.fecha, orden: orden++ });
    pendientes.forEach((a, i) => filasAcciones.push({ notaId: idNota, descripcion: a.descripcion, estatus: 'En seguimiento', fecha: a.fecha, orden: i }));
  }
  if (filasNotas.length) await tx.insert(notasSeguimiento).values(filasNotas);
  if (filasAcciones.length) await tx.insert(accionesNota).values(filasAcciones);
}
