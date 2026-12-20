// /api/pendientes (módulo "Mi día") en Postgres. Mismo comportamiento que server/routes/pendientes.routes.js.
//
// Reglas:
//   - Un Agente ve y maneja sus pendientes (donde él es el responsable).
//   - El Administrador ve los de toda la empresa y puede asignarlos a cualquier agente activo.
//   - Los pendientes de un registro (cliente, prospecto, reservación) los consulta
//     cualquier usuario de la empresa, para atender al cliente si su agente no está.
import { Router } from 'express';
import { alias } from 'drizzle-orm/pg-core';
import { and, asc, desc, eq, gt, gte, lt, lte, ne, or, inArray, notInArray, isNotNull, sql, count } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import { pendientes, agentes, prospectos, clientes, reservaciones } from '../../../database/pg/esquema.js';
import { registrarCambios, registrarEvento } from '../../../database/pg/bitacora.js';
import { esUuid } from '../../../database/pg/ids.js';
import { validar } from '../../../database/pg/validar.js';
import { CLAVES_TIPO_PENDIENTE } from '../../../database/catalogos/tiposPendiente.js';
import {
  empresaDeLaSesion, sinSuperAdmin, asegurarMismaEmpresa, usuarioDeLaSesion, errorHttp, condicionEmpresa, ascTexto,
} from '../tenant.js';
import { hoyEnMexico } from '../../utils/fechas.js';
import { generarPendientesAutomaticos } from '../pendientesAutomaticos.js';

const router = Router();
router.use(sinSuperAdmin('El rol superAdmin no maneja pendientes de las empresas.'));

const DIA = 24 * 60 * 60 * 1000;
const CAMPOS_EDITABLES = ['titulo', 'detalle', 'tipo', 'hora'];
const ABIERTO = 'pendiente';

const hoyUTC = () => new Date(`${hoyEnMexico()}T00:00:00Z`);
const esAdmin = (req) => req.agente.rol === 'Administrador';
const textoDia = (f) => f.toISOString().slice(0, 10);

// 'YYYY-MM-DD' → día de calendario a medianoche UTC (como las fechas de viaje).
function diaDe(texto, campo = 'fecha') {
  const valor = String(texto || '');
  const fecha = new Date(`${valor}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor) || Number.isNaN(fecha.getTime()) || fecha.toISOString().slice(0, 10) !== valor) {
    throw errorHttp(400, `La ${campo} no es válida.`);
  }
  return fecha;
}

// Lo que hacía el esquema de Mongoose: trim y validación.
const recortar = (v) => (typeof v === 'string' ? v.trim() : v == null ? v : String(v));
function normalizar(datos) {
  const salida = { ...datos };
  for (const campo of ['titulo', 'detalle']) if (campo in salida && salida[campo] != null) salida[campo] = recortar(salida[campo]);
  return salida;
}
function validarPendiente(p) {
  validar([
    [!p.titulo, 'Escribe qué hay que hacer.'],
    [typeof p.titulo === 'string' && p.titulo.length > 200, 'El título no puede tener más de 200 caracteres.'],
    [typeof p.detalle === 'string' && p.detalle.length > 1000, 'El detalle no puede tener más de 1000 caracteres.'],
    [!CLAVES_TIPO_PENDIENTE.includes(p.tipo), 'Tipo de pendiente inválido.'],
    [p.hora != null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(p.hora)), 'Hora inválida (usa HH:mm).'],
  ]);
}

// --- Lectura con los registros ligados ---------------------------------------------

const responsable = alias(agentes, 'responsable');
const COLUMNAS = {
  p: pendientes,
  agente: { id: responsable.id, nombre: responsable.nombre, estatus: responsable.estatus },
  prospecto: { id: prospectos.id, nombreCompleto: prospectos.nombreCompleto, telefono: prospectos.telefono, estatus: prospectos.estatus },
  cliente: { id: clientes.id, nombreCompleto: clientes.nombreCompleto, telefono: clientes.telefono },
  reservacion: { id: reservaciones.id, destino: reservaciones.destino, fechaEntrada: reservaciones.fechaEntrada, estatus: reservaciones.estatus },
};
const consultaPoblada = () => db().select(COLUMNAS).from(pendientes)
  .leftJoin(responsable, eq(responsable.id, pendientes.agenteId))
  .leftJoin(prospectos, eq(prospectos.id, pendientes.prospectoId))
  .leftJoin(clientes, eq(clientes.id, pendientes.clienteId))
  .leftJoin(reservaciones, eq(reservaciones.id, pendientes.reservacionId));
// Desempate como el orden natural de Mongo (el de alta).
const DESEMPATE = [asc(pendientes.createdAt), asc(pendientes.id)];
const unoPoblado = async (id) => aFila((await consultaPoblada().where(eq(pendientes.id, id)))[0]);

// Forma que consume la pantalla: fecha como 'YYYY-MM-DD' y un contacto para WhatsApp.
function aFila({ p, agente, prospecto, cliente, reservacion }) {
  const pr = prospecto?.id ? prospecto : null;
  const cl = cliente?.id ? cliente : null;
  const contacto = cl || pr;
  return {
    _id: p.id,
    titulo: p.titulo,
    detalle: p.detalle || '',
    tipo: p.tipo,
    fecha: textoDia(p.fecha),
    hora: p.hora || '',
    estatus: p.estatus,
    completadoEn: p.completadoEn || null,
    pospuesto: p.pospuesto || 0,
    automatico: Boolean(p.automaticoRegla),
    // Seguimiento de un pago por autorizar: la pantalla ofrece ir a Autorizaciones.
    autorizacion: p.autorizacionPagoId ? { tipo: p.autorizacionTipo, pago: p.autorizacionPagoId } : null,
    agente: agente?.id ? { id: agente.id, nombre: agente.nombre } : null,
    prospecto: pr ? { id: pr.id, nombre: pr.nombreCompleto, estatus: pr.estatus } : null,
    cliente: cl ? { id: cl.id, nombre: cl.nombreCompleto } : null,
    reservacion: reservacion?.id
      ? { id: reservacion.id, destino: reservacion.destino, fechaEntrada: reservacion.fechaEntrada, estatus: reservacion.estatus }
      : null,
    contacto: contacto ? { nombre: contacto.nombreCompleto, telefono: contacto.telefono } : null,
  };
}

const porFechaYHora = (a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : (a.hora || '99:99').localeCompare(b.hora || '99:99'));
const diasDesde = (f) => Math.max(0, Math.floor((Date.now() - new Date(f).getTime()) / DIA));

// Registros con algún pendiente abierto (para "ventas sin próximo paso").
const conAbiertos = (empresa, columna) => db().select({ id: columna }).from(pendientes)
  .where(and(eq(pendientes.empresaId, empresa), eq(pendientes.estatus, ABIERTO), isNotNull(columna)));

// --- Escritura: carga, ligas y responsable -----------------------------------------

// Solo su responsable o el Administrador modifican un pendiente.
async function cargarPropio(req) {
  if (!esUuid(String(req.params.id ?? ''))) throw errorHttp(400, 'Pendiente inválido.');
  const [p] = await db().select().from(pendientes).where(eq(pendientes.id, req.params.id));
  if (!p || String(p.empresaId) !== String(req.agente.empresa)) throw errorHttp(404, 'Pendiente no encontrado.');
  if (!esAdmin(req) && String(p.agenteId) !== String(req.agente.id)) {
    throw errorHttp(403, 'Solo el responsable del pendiente o el Administrador pueden modificarlo.');
  }
  return p;
}

// Prospecto / cliente / reservación ligados: deben ser de la empresa. Si viene la
// reservación y no el cliente, el cliente es el de la reservación.
async function resolverLigas(req, body) {
  const ligas = {};
  const empresa = req.agente.empresa;
  if (body.prospecto) {
    await asegurarMismaEmpresa(db(), prospectos, body.prospecto, empresa, 'El prospecto no pertenece a tu empresa.');
    ligas.prospectoId = String(body.prospecto);
  }
  if (body.reservacion) {
    await asegurarMismaEmpresa(db(), reservaciones, body.reservacion, empresa, 'La reservación no pertenece a tu empresa.');
    ligas.reservacionId = String(body.reservacion);
    if (!body.cliente) {
      const [r] = await db().select({ clienteId: reservaciones.clienteId }).from(reservaciones).where(eq(reservaciones.id, String(body.reservacion)));
      if (r?.clienteId) ligas.clienteId = r.clienteId;
    }
  }
  if (body.cliente) {
    await asegurarMismaEmpresa(db(), clientes, body.cliente, empresa, 'El cliente no pertenece a tu empresa.');
    ligas.clienteId = String(body.cliente);
  }
  return ligas;
}

// Responsable: un Agente siempre es él mismo; el Administrador puede elegir a
// cualquier usuario activo de su empresa.
async function resolverResponsable(req, solicitado) {
  if (!esAdmin(req) || !solicitado) return req.agente.id;
  await asegurarMismaEmpresa(db(), agentes, solicitado, req.agente.empresa,
    'El responsable no pertenece a tu empresa o no está activo.', eq(agentes.estatus, 'Activo'));
  return String(solicitado);
}

// --- Rutas -------------------------------------------------------------------------

// GET /api/pendientes/mi-dia?agente=<id>
// Vencidos (antes de hoy), de hoy (también los ya hechos, para ver el avance) y
// de los próximos 7 días, más las "ventas sin próximo paso" del responsable.
// El Administrador puede ver el día de otro usuario con ?agente=.
router.get('/mi-dia', async (req, res, next) => {
  try {
    const empresa = String(empresaDeLaSesion(req));
    await generarPendientesAutomaticos(empresa);
    const quien = esAdmin(req) && req.query.agente && esUuid(String(req.query.agente)) ? String(req.query.agente) : String(req.agente.id);
    const hoy = hoyUTC();
    const en7 = new Date(hoy.getTime() + 7 * DIA);
    const base = and(eq(pendientes.empresaId, empresa), eq(pendientes.agenteId, quien));

    const [vencidos, deHoy, proximos, listaP, listaR] = await Promise.all([
      consultaPoblada().where(and(base, eq(pendientes.estatus, ABIERTO), lt(pendientes.fecha, hoy)))
        .orderBy(asc(pendientes.fecha), ...DESEMPATE).limit(200),
      consultaPoblada().where(and(base, eq(pendientes.fecha, hoy))).orderBy(...DESEMPATE).limit(200),
      consultaPoblada().where(and(base, eq(pendientes.estatus, ABIERTO), gt(pendientes.fecha, hoy), lte(pendientes.fecha, en7)))
        .orderBy(asc(pendientes.fecha), ...DESEMPATE).limit(200),
      // Ventas sin próximo paso: prospectos y reservaciones activas (viaje aún por
      // terminar) del responsable que no tienen ningún pendiente abierto.
      db().select({ id: prospectos.id, nombreCompleto: prospectos.nombreCompleto, ciudad: prospectos.ciudad, updatedAt: prospectos.updatedAt })
        .from(prospectos)
        .where(and(eq(prospectos.empresaId, empresa), eq(prospectos.agenteId, quien), eq(prospectos.estatus, 'prospecto'),
          notInArray(prospectos.id, conAbiertos(empresa, pendientes.prospectoId))))
        .orderBy(asc(prospectos.updatedAt), asc(prospectos.id)).limit(10),
      db().select({ id: reservaciones.id, destino: reservaciones.destino, updatedAt: reservaciones.updatedAt, clienteId: clientes.id, cliente: clientes.nombreCompleto })
        .from(reservaciones).leftJoin(clientes, eq(clientes.id, reservaciones.clienteId))
        .where(and(eq(reservaciones.empresaId, empresa), eq(reservaciones.agenteId, quien), eq(reservaciones.estatus, 'Activa'),
          gte(reservaciones.fechaSalida, hoy), notInArray(reservaciones.id, conAbiertos(empresa, pendientes.reservacionId))))
        .orderBy(asc(reservaciones.updatedAt), asc(reservaciones.id)).limit(10),
    ]);

    const sinProximoPaso = [
      ...listaP.map((p) => ({ tipo: 'prospecto', id: p.id, nombre: p.nombreCompleto, detalle: `Prospecto${p.ciudad ? ` · ${p.ciudad}` : ''}`, diasSinActividad: diasDesde(p.updatedAt) })),
      ...listaR.map((r) => ({ tipo: 'reservacion', id: r.id, nombre: r.cliente || '—', detalle: `${r.destino} · Reservación activa`, diasSinActividad: diasDesde(r.updatedAt), idCliente: r.clienteId || null })),
    ].sort((a, b) => b.diasSinActividad - a.diasSinActividad).slice(0, 10);

    res.json({
      hoy: hoyEnMexico(),
      vencidos: vencidos.map(aFila),
      hoyLista: deHoy.map(aFila).sort((a, b) => (a.estatus === b.estatus ? porFechaYHora(a, b) : a.estatus === 'hecho' ? 1 : -1)),
      proximos: proximos.map(aFila).sort(porFechaYHora),
      sinProximoPaso,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/pendientes/equipo — vista del Administrador ("Pendientes del equipo"):
//   - carga por agente activo: vencidos, hoy, próximos 7 días y ventas sin próximo paso;
//   - sin asignar: pendientes abiertos cuyo responsable ya no está activo (de baja);
//   - vencidos más antiguos de toda la empresa;
//   - ventas sin próximo paso de todo el equipo (las más olvidadas primero).
router.get('/equipo', async (req, res, next) => {
  try {
    if (!esAdmin(req)) throw errorHttp(403, 'Solo el Administrador ve los pendientes del equipo.');
    const empresa = String(empresaDeLaSesion(req));
    await generarPendientesAutomaticos(empresa);
    const hoy = hoyUTC();
    const en7 = new Date(hoy.getTime() + 7 * DIA);
    const textoHoy = textoDia(hoy);
    const cuantos = (cond) => sql`count(*) filter (where ${cond})`.mapWith(Number);

    const usuarios = await db().select({ id: agentes.id, nombre: agentes.nombre, estatus: agentes.estatus, rol: agentes.rol }).from(agentes)
      .where(and(eq(agentes.empresaId, empresa), ne(agentes.rol, 'superAdmin'))).orderBy(ascTexto(agentes.nombre), asc(agentes.id));
    const activos = usuarios.filter((u) => u.estatus === 'Activo');
    const idsActivos = activos.map((u) => u.id);
    const deActivos = idsActivos.length ? inArray(pendientes.agenteId, idsActivos) : sql`false`;
    const deInactivos = idsActivos.length ? notInArray(pendientes.agenteId, idsActivos) : undefined;

    // Ventas sin próximo paso: prospectos y reservaciones activas sin pendientes abiertos.
    const condP = and(eq(prospectos.empresaId, empresa), eq(prospectos.estatus, 'prospecto'),
      notInArray(prospectos.id, conAbiertos(empresa, pendientes.prospectoId)));
    const condR = and(eq(reservaciones.empresaId, empresa), eq(reservaciones.estatus, 'Activa'), gte(reservaciones.fechaSalida, hoy),
      notInArray(reservaciones.id, conAbiertos(empresa, pendientes.reservacionId)));
    const abiertos = and(eq(pendientes.empresaId, empresa), eq(pendientes.estatus, ABIERTO));

    const [cargas, sinPasoP, sinPasoR, listaP, listaR, sinAsignar, [{ total: totalSinAsignar }], vencidosAntiguos] = await Promise.all([
      db().select({
        agenteId: pendientes.agenteId,
        vencidos: cuantos(sql`${pendientes.fecha} < ${textoHoy}::date`),
        hoy: cuantos(sql`${pendientes.fecha} = ${textoHoy}::date`),
        proximos: cuantos(sql`${pendientes.fecha} > ${textoHoy}::date`),
      }).from(pendientes).where(and(abiertos, lte(pendientes.fecha, en7))).groupBy(pendientes.agenteId),
      db().select({ agenteId: prospectos.agenteId, n: count() }).from(prospectos).where(condP).groupBy(prospectos.agenteId),
      db().select({ agenteId: reservaciones.agenteId, n: count() }).from(reservaciones).where(condR).groupBy(reservaciones.agenteId),
      db().select({ id: prospectos.id, nombreCompleto: prospectos.nombreCompleto, ciudad: prospectos.ciudad, updatedAt: prospectos.updatedAt,
        agente: { id: agentes.id, nombre: agentes.nombre, estatus: agentes.estatus } })
        .from(prospectos).leftJoin(agentes, eq(agentes.id, prospectos.agenteId))
        .where(condP).orderBy(asc(prospectos.updatedAt), asc(prospectos.id)).limit(15),
      db().select({ id: reservaciones.id, destino: reservaciones.destino, updatedAt: reservaciones.updatedAt, cliente: clientes.nombreCompleto,
        agente: { id: agentes.id, nombre: agentes.nombre, estatus: agentes.estatus } })
        .from(reservaciones).leftJoin(clientes, eq(clientes.id, reservaciones.clienteId)).leftJoin(agentes, eq(agentes.id, reservaciones.agenteId))
        .where(condR).orderBy(asc(reservaciones.updatedAt), asc(reservaciones.id)).limit(15),
      consultaPoblada().where(and(abiertos, deInactivos)).orderBy(asc(pendientes.fecha), ...DESEMPATE).limit(50),
      db().select({ total: count() }).from(pendientes).where(and(abiertos, deInactivos)),
      consultaPoblada().where(and(abiertos, lt(pendientes.fecha, hoy), deActivos)).orderBy(asc(pendientes.fecha), ...DESEMPATE).limit(10),
    ]);

    const sinPasoDe = new Map();
    for (const g of [...sinPasoP, ...sinPasoR]) sinPasoDe.set(g.agenteId, (sinPasoDe.get(g.agenteId) || 0) + Number(g.n));
    const cargaDe = new Map(cargas.map((c) => [c.agenteId, c]));
    const yo = String(req.agente.id);

    const lista = activos.map((u) => {
      const c = cargaDe.get(u.id) || {};
      return {
        id: u.id, nombre: u.nombre, rol: u.rol, esYo: u.id === yo,
        vencidos: c.vencidos || 0, hoy: c.hoy || 0, proximos: c.proximos || 0, sinProximoPaso: sinPasoDe.get(u.id) || 0,
      };
    }).sort((a, b) => b.vencidos - a.vencidos || (b.hoy + b.proximos) - (a.hoy + a.proximos));

    const agenteDe = (a) => (a?.id ? { id: a.id, nombre: a.nombre, deBaja: a.estatus !== 'Activo' } : null);
    const ventas = [
      ...listaP.map((p) => ({ tipo: 'prospecto', id: p.id, nombre: p.nombreCompleto, detalle: `Prospecto${p.ciudad ? ` · ${p.ciudad}` : ''}`, agente: agenteDe(p.agente), diasSinActividad: diasDesde(p.updatedAt) })),
      ...listaR.map((r) => ({ tipo: 'reservacion', id: r.id, nombre: r.cliente || '—', detalle: `${r.destino} · Reservación activa`, agente: agenteDe(r.agente), diasSinActividad: diasDesde(r.updatedAt) })),
    ].sort((a, b) => b.diasSinActividad - a.diasSinActividad).slice(0, 15);

    // Totales solo de usuarios activos (los de usuarios de baja cuentan en "Sin asignar").
    const total = (campo) => lista.reduce((s, a) => s + a[campo], 0);
    res.json({
      hoy: hoyEnMexico(),
      totales: {
        vencidos: total('vencidos'),
        hoy: total('hoy'),
        sinAsignar: Number(totalSinAsignar),
        sinProximoPaso: [...sinPasoDe.values()].reduce((s, n) => s + n, 0), // de todo el equipo, incluso de usuarios de baja
      },
      agentes: lista,
      sinAsignar: sinAsignar.map(aFila),
      vencidosAntiguos: vencidosAntiguos.map((f) => ({ ...aFila(f), diasVencido: Math.round((hoy - f.p.fecha) / DIA) })),
      ventasSinProximoPaso: ventas,
      usuariosActivos: activos.map((u) => ({ _id: u.id, nombre: u.nombre })),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/pendientes/reasignar { de, a } — el Administrador pasa todos los
// pendientes abiertos de un usuario (normalmente uno dado de baja) a otro activo.
router.post('/reasignar', async (req, res, next) => {
  try {
    if (!esAdmin(req)) throw errorHttp(403, 'Solo el Administrador puede reasignar pendientes.');
    const { de, a } = req.body || {};
    if (!esUuid(String(de ?? '')) || !esUuid(String(a ?? ''))) throw errorHttp(400, 'Indica de quién y a quién reasignar.');
    if (String(de) === String(a)) throw errorHttp(400, 'Elige a un responsable distinto.');
    const empresa = String(empresaDeLaSesion(req));
    await asegurarMismaEmpresa(db(), agentes, de, empresa, 'El usuario no pertenece a tu empresa.');
    const destino = await resolverResponsable(req, a);
    const reasignados = await transaccion(async (tx) => {
      const filas = await tx.update(pendientes).set({ agenteId: destino })
        .where(and(eq(pendientes.empresaId, empresa), eq(pendientes.agenteId, String(de)), eq(pendientes.estatus, ABIERTO)))
        .returning({ id: pendientes.id });
      if (filas.length) {
        const nombres = new Map((await tx.select({ id: agentes.id, nombre: agentes.nombre }).from(agentes)
          .where(inArray(agentes.id, [String(de), destino]))).map((x) => [x.id, x.nombre]));
        await registrarEvento({
          entidad: 'Agente', entidadId: String(de), empresa, evento: 'pendientes reasignados',
          detalle: `${filas.length} pendiente(s) de ${nombres.get(String(de)) || '—'} a ${nombres.get(destino) || '—'}`, usuario: usuarioDeLaSesion(req),
        }, tx);
      }
      return filas.length;
    });
    res.json({ reasignados });
  } catch (err) {
    next(err);
  }
});

// GET /api/pendientes/resumen — contadores del usuario (insignia del menú).
router.get('/resumen', async (req, res, next) => {
  try {
    const empresa = String(empresaDeLaSesion(req));
    await generarPendientesAutomaticos(empresa);
    const base = and(eq(pendientes.empresaId, empresa), eq(pendientes.agenteId, String(req.agente.id)), eq(pendientes.estatus, ABIERTO));
    const hoy = hoyUTC();
    const [[{ vencidos }], [{ deHoy }]] = await Promise.all([
      db().select({ vencidos: count() }).from(pendientes).where(and(base, lt(pendientes.fecha, hoy))),
      db().select({ deHoy: count() }).from(pendientes).where(and(base, eq(pendientes.fecha, hoy))),
    ]);
    res.json({ vencidos: Number(vencidos), hoy: Number(deHoy) });
  } catch (err) {
    next(err);
  }
});

// GET /api/pendientes?prospecto=|cliente=|reservacion=&estatus=pendiente|hecho
// Pendientes de un registro (cualquier usuario de la empresa los consulta).
const FILTROS = { prospecto: pendientes.prospectoId, cliente: pendientes.clienteId, reservacion: pendientes.reservacionId };
router.get('/', async (req, res, next) => {
  try {
    const condiciones = [];
    for (const [campo, columna] of Object.entries(FILTROS)) {
      if (req.query[campo]) {
        if (!esUuid(String(req.query[campo]))) throw errorHttp(400, 'Registro inválido.');
        condiciones.push(eq(columna, String(req.query[campo])));
      }
    }
    if (!condiciones.length) throw errorHttp(400, 'Indica de qué registro quieres los pendientes.');
    if (['pendiente', 'hecho'].includes(req.query.estatus)) condiciones.push(eq(pendientes.estatus, req.query.estatus));
    const lista = await consultaPoblada().where(and(condicionEmpresa(req, pendientes), ...condiciones))
      .orderBy(desc(pendientes.estatus), asc(pendientes.fecha), ...DESEMPATE).limit(100);
    res.json(lista.map(aFila));
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const empresa = String(empresaDeLaSesion(req));
    const b = req.body || {};
    const datos = {};
    for (const campo of CAMPOS_EDITABLES) if (b[campo] !== undefined && b[campo] !== '') datos[campo] = b[campo];
    const ligas = await resolverLigas(req, b);
    const agenteId = await resolverResponsable(req, b.agente);
    const fecha = b.fecha ? diaDe(b.fecha) : hoyUTC();
    const nuevo = { tipo: 'otro', ...normalizar(datos), ...ligas, empresaId: empresa, agenteId, fecha, creadoPor: usuarioDeLaSesion(req) };
    validarPendiente(nuevo);
    const id = await transaccion(async (tx) => {
      const [p] = await tx.insert(pendientes).values(nuevo).returning();
      await registrarEvento({
        entidad: 'Pendiente', entidadId: p.id, empresa, evento: 'alta',
        detalle: `${p.titulo} · para el ${textoDia(p.fecha)}`, usuario: usuarioDeLaSesion(req),
      }, tx);
      return p.id;
    });
    res.status(201).json(await unoPoblado(id));
  } catch (err) {
    next(err);
  }
});

// Editar título, detalle, tipo, fecha, hora o (Administrador) responsable.
router.put('/:id', async (req, res, next) => {
  try {
    const p = await cargarPropio(req);
    const b = req.body || {};
    // Para la bitácora: lo que llegó ('' = borrar el campo).
    const cambios = {};
    for (const campo of CAMPOS_EDITABLES) if (b[campo] !== undefined) cambios[campo] = b[campo] === '' ? undefined : b[campo];
    if (b.fecha !== undefined) cambios.fecha = diaDe(b.fecha);
    if (b.agente !== undefined && String(b.agente) !== String(p.agenteId)) {
      if (!esAdmin(req)) throw errorHttp(403, 'Solo el Administrador puede reasignar pendientes.');
      cambios.agente = await resolverResponsable(req, b.agente);
    }
    // Lo que se guarda: un campo borrado queda vacío (el tipo vuelve a 'otro').
    const columnas = {};
    for (const campo of CAMPOS_EDITABLES) if (campo in cambios) columnas[campo] = cambios[campo] ?? (campo === 'tipo' ? 'otro' : null);
    if (cambios.fecha) columnas.fecha = cambios.fecha;
    if (cambios.agente) columnas.agenteId = cambios.agente;
    const datos = normalizar(columnas);
    validarPendiente({ ...p, ...datos });

    await transaccion(async (tx) => {
      if (Object.keys(datos).length) await tx.update(pendientes).set(datos).where(eq(pendientes.id, p.id));
      await registrarCambios({
        entidad: 'Pendiente', entidadId: p.id, empresa: p.empresaId,
        anterior: { titulo: p.titulo, detalle: p.detalle, tipo: p.tipo, hora: p.hora, fecha: p.fecha, agente: p.agenteId },
        nuevo: cambios, usuario: usuarioDeLaSesion(req),
      }, tx);
    });
    res.json(await unoPoblado(p.id));
  } catch (err) {
    next(err);
  }
});

// PATCH /:id/hecho { hecho: true|false } — marcar como hecho o reabrir.
router.patch('/:id/hecho', async (req, res, next) => {
  try {
    const p = await cargarPropio(req);
    const hecho = req.body?.hecho !== false;
    const estatus = hecho ? 'hecho' : ABIERTO;
    await transaccion(async (tx) => {
      await tx.update(pendientes).set({
        estatus, completadoEn: hecho ? new Date() : null, completadoPor: hecho ? usuarioDeLaSesion(req) : null,
      }).where(eq(pendientes.id, p.id));
      await registrarCambios({
        entidad: 'Pendiente', entidadId: p.id, empresa: p.empresaId, anterior: { estatus: p.estatus }, nuevo: { estatus }, usuario: usuarioDeLaSesion(req),
      }, tx);
    });
    res.json(await unoPoblado(p.id));
  } catch (err) {
    next(err);
  }
});

// PATCH /:id/posponer { fecha: 'YYYY-MM-DD' } o { dias: n } — mueve la fecha (nunca antes de hoy).
router.patch('/:id/posponer', async (req, res, next) => {
  try {
    const p = await cargarPropio(req);
    if (p.estatus === 'hecho') throw errorHttp(400, 'El pendiente ya está hecho.');
    const hoy = hoyUTC();
    let nueva;
    if (req.body?.fecha) nueva = diaDe(req.body.fecha, 'nueva fecha');
    else {
      const dias = Math.round(Number(req.body?.dias));
      if (!(dias >= 1 && dias <= 365)) throw errorHttp(400, 'Indica una fecha o cuántos días posponer.');
      nueva = new Date(Math.max(hoy.getTime(), p.fecha.getTime()) + dias * DIA);
    }
    if (nueva < hoy) throw errorHttp(400, 'No se puede posponer a una fecha anterior a hoy.');
    // Solo cuenta como "pospuesto" si la fecha se mueve hacia adelante (adelantarlo
    // desde el tablero de "Mi día" no debe sumar).
    const pospuesto = nueva > p.fecha ? (p.pospuesto || 0) + 1 : p.pospuesto;
    await transaccion(async (tx) => {
      await tx.update(pendientes).set({ fecha: nueva, pospuesto }).where(eq(pendientes.id, p.id));
      await registrarCambios({
        entidad: 'Pendiente', entidadId: p.id, empresa: p.empresaId,
        anterior: { fecha: textoDia(p.fecha) }, nuevo: { fecha: textoDia(nueva) }, usuario: usuarioDeLaSesion(req),
      }, tx);
    });
    res.json(await unoPoblado(p.id));
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const p = await cargarPropio(req);
    await transaccion(async (tx) => {
      await tx.delete(pendientes).where(eq(pendientes.id, p.id));
      await registrarEvento({ entidad: 'Pendiente', entidadId: p.id, empresa: p.empresaId, evento: 'eliminado', detalle: p.titulo, usuario: usuarioDeLaSesion(req) }, tx);
    });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
