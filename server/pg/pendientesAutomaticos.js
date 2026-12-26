// Pendientes automáticos en Postgres. Mismas reglas que server/utils/pendientesAutomaticos.js:
// el sistema crea pendientes a partir de los datos y cierra solos los que ya se resolvieron.
//
//   1. cobro       Reservación activa con saldo del cliente: aviso a 20 días del
//                  viaje y 2º aviso a 12 días. Se cierra al liquidar.
//   2. proveedor   Servicio con saldo al proveedor a 15 días del viaje. Se cierra al pagarlo.
//   3. documentos  Documentos en "Pendiente" a 10 días del viaje. Se cierra cuando
//                  ya no queda ninguno pendiente.
//   4. regreso     Al día siguiente de que regresa: preguntar cómo le fue y pedir reseña.
//   5. prospecto   Prospecto sin pendientes ni cambios en 10 días. Se cierra si se convierte.
//   6. recompra    11 meses después de su último viaje, si no ha reservado otro.
//   7. cumpleanos  El día del cumpleaños del cliente (si tiene fecha de nacimiento).
//
// Responsable: el agente que vendió (o el del prospecto/cliente); si está de baja,
// el agente del cliente; si tampoco, un Administrador activo.
// Cada ocurrencia queda en pendientes_automaticos (único por empresa + clave):
// no se duplica y, si alguien elimina el pendiente, no se vuelve a crear.
import { and, asc, desc, eq, gt, gte, lt, lte, ne, or, inArray, notInArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../../database/pg/conexion.js';
import {
  agentes, clientes, prospectos, reservaciones, detalleReservacion, documentosReservacion, proveedores,
  pendientes, pendientesAutomaticos,
} from '../../database/pg/esquema.js';
import { hoyEnMexico } from '../utils/fechas.js';

export const REGLAS = {
  cobroDias: [20, 12], // primer aviso y 2º aviso (días antes del viaje)
  proveedorDias: 15,
  documentosDias: 10,
  regresoVentana: 7, // días después del regreso en que aún se crea (si nadie entró al sistema)
  prospectoDias: 10,
  prospectoMaxDias: 60, // prospectos sin actividad desde hace más tiempo ya no se retoman solos
  recompraMeses: 11,
  cumpleVentana: 2, // días de atraso permitidos (si nadie entró ese día)
};

const SISTEMA = { userId: 'sistema', nombre: 'Rutana (automático)' };
const DIA = 24 * 60 * 60 * 1000;
const TOLERANCIA = 0.005;
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const DOCUMENTOS_BASE = ['Identificaciones', 'Boletos de avión', 'Cupón de hotel', 'Seguro de viaje'];
const fechaCorta = (f) => `${f.getUTCDate()} ${MESES[f.getUTCMonth()]}`;
const dinero = (n, moneda) => `$${Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${moneda || 'MXN'}`;
const masDias = (fecha, n) => new Date(fecha.getTime() + n * DIA);
const saldoDe = (d) => (d.totalReservacion || 0) - (d.pagado || 0);
const VIGENTES = ['Activa', 'Completada']; // reservaciones no canceladas
const ABIERTO = 'pendiente';

// Frecuencia: reglas de viaje y cierre automático como máximo cada 10 minutos por
// empresa (primero en memoria; luego se "reclama" en la base para que varias
// instancias no repitan el trabajo). Reglas diarias: una vez al día por empresa.
// Las marcas viven en pendientes_automaticos con regla 'control'.
const ultimaRevision = new Map();
const CADA_MS = 10 * 60 * 1000;

export async function generarPendientesAutomaticos(empresa, { forzar = false } = {}) {
  if (!empresa) return;
  const clave = String(empresa);
  const ahora = Date.now();
  if (!forzar && ahora - (ultimaRevision.get(clave) || 0) < CADA_MS) return;
  ultimaRevision.set(clave, ahora);
  try {
    if (!forzar && !(await reclamarRevision(clave))) return;
    await revisar(clave, { forzar });
  } catch (err) {
    // Nunca debe romper la pantalla que lo disparó.
    console.error('Pendientes automáticos:', err);
  }
}

// Para pruebas: olvida la última revisión en memoria.
export const reiniciarRevisionAutomaticos = () => ultimaRevision.clear();

// Toma la revisión de los próximos 10 minutos. Atómico: si otra instancia revisó
// hace menos de 10 minutos, el upsert no actualiza nada y no regresa fila.
async function reclamarRevision(empresa) {
  const filas = await db().insert(pendientesAutomaticos)
    .values({ empresaId: empresa, clave: 'control:revision', regla: 'control' })
    .onConflictDoUpdate({
      target: [pendientesAutomaticos.empresaId, pendientesAutomaticos.clave],
      set: { creadoEn: sql`now()` },
      setWhere: sql`${pendientesAutomaticos.creadoEn} < now() - interval '10 minutes'`,
    })
    .returning({ id: pendientesAutomaticos.id });
  return filas.length > 0;
}

// La primera revisión del día (en México) de la empresa corre las reglas diarias.
async function reclamarDia(empresa, hoyTexto) {
  const filas = await db().insert(pendientesAutomaticos)
    .values({ empresaId: empresa, clave: `control:diario:${hoyTexto}`, regla: 'control' })
    .onConflictDoNothing().returning({ id: pendientesAutomaticos.id });
  return filas.length > 0;
}

async function revisar(empresa, { forzar = false } = {}) {
  const hoyTexto = hoyEnMexico();
  const hoy = new Date(`${hoyTexto}T00:00:00Z`);
  const usuarios = await db().select({ id: agentes.id, rol: agentes.rol }).from(agentes)
    .where(and(eq(agentes.empresaId, empresa), eq(agentes.estatus, 'Activo'), ne(agentes.rol, 'superAdmin')))
    .orderBy(asc(agentes.id));
  const activos = new Set(usuarios.map((u) => u.id));
  const admin = usuarios.find((u) => u.rol === 'Administrador')?.id || null;
  // Primer candidato activo; si ninguno, un Administrador.
  const elegir = (...candidatos) => {
    for (const c of candidatos) if (c && activos.has(String(c))) return String(c);
    return admin;
  };
  const ctx = { empresa, hoy, elegir };

  await cerrarResueltos(ctx);
  await Promise.all([reglaCobro(ctx), reglaProveedor(ctx), reglaDocumentos(ctx), reglaRegreso(ctx)]);
  if (forzar || await reclamarDia(empresa, hoyTexto)) {
    await Promise.all([reglaProspecto(ctx), reglaRecompra(ctx), reglaCumpleanos(ctx)]);
  }
}

// Claves ya generadas (de una lista de candidatas).
async function yaGeneradas(empresa, claves) {
  if (!claves.length) return new Set();
  const filas = await db().select({ clave: pendientesAutomaticos.clave }).from(pendientesAutomaticos)
    .where(and(eq(pendientesAutomaticos.empresaId, empresa), inArray(pendientesAutomaticos.clave, claves)));
  return new Set(filas.map((f) => f.clave));
}

// Registra la ocurrencia (si otra instancia ganó, no hace nada) y crea el pendiente.
async function crear(ctx, { clave, regla, registro, candidatos, datos }) {
  const agente = ctx.elegir(...candidatos);
  if (!agente) return null;
  const [marca] = await db().insert(pendientesAutomaticos)
    .values({ empresaId: ctx.empresa, clave, regla, registroId: registro })
    .onConflictDoNothing().returning({ id: pendientesAutomaticos.id });
  if (!marca) return null;
  const { detalleId, ...resto } = datos;
  const [p] = await db().insert(pendientes).values({
    empresaId: ctx.empresa, agenteId: agente, creadoPor: SISTEMA, fecha: ctx.hoy, ...resto,
    titulo: datos.titulo.slice(0, 200),
    automaticoRegla: regla, automaticoDetalleId: detalleId ?? null,
  }).returning({ id: pendientes.id });
  await db().update(pendientesAutomaticos).set({ pendienteId: p.id }).where(eq(pendientesAutomaticos.id, marca.id));
  return p;
}

// Reservaciones con el nombre y el agente de su cliente.
const conCliente = (columnas) => db().select({ ...columnas, clienteNombre: clientes.nombreCompleto, clienteAgente: clientes.agenteId })
  .from(reservaciones).leftJoin(clientes, eq(clientes.id, reservaciones.clienteId));

const conSaldoCliente = sql`${reservaciones.montoTotal} - ${reservaciones.abonado} > ${TOLERANCIA}`;

// 1. Cobrar saldo a 20 días; 2º aviso a 12 días (reutiliza el abierto si lo hay).
async function reglaCobro(ctx) {
  const [primero, segundo] = REGLAS.cobroDias;
  const lista = await conCliente({
    id: reservaciones.id, clienteId: reservaciones.clienteId, agenteId: reservaciones.agenteId, fechaEntrada: reservaciones.fechaEntrada,
    destino: reservaciones.destino, montoTotal: reservaciones.montoTotal, abonado: reservaciones.abonado, moneda: reservaciones.moneda,
  }).where(and(eq(reservaciones.empresaId, ctx.empresa), eq(reservaciones.estatus, 'Activa'),
    gte(reservaciones.fechaEntrada, ctx.hoy), lte(reservaciones.fechaEntrada, masDias(ctx.hoy, primero)), conSaldoCliente))
    .orderBy(asc(reservaciones.id));

  const candidatas = lista.map((r) => {
    const dias = Math.round((r.fechaEntrada - ctx.hoy) / DIA);
    const aviso = dias <= segundo ? segundo : primero;
    return { r, aviso, clave: `cobro${aviso}:${r.id}` };
  });
  const hechas = await yaGeneradas(ctx.empresa, candidatas.map((c) => c.clave));

  for (const { r, aviso, clave } of candidatas.filter((c) => !hechas.has(c.clave))) {
    const nombre = r.clienteNombre || 'el cliente';
    const segundoAviso = aviso === segundo;
    const titulo = `${segundoAviso ? '2º aviso · ' : ''}Cobrar saldo a ${nombre} · viaja ${fechaCorta(r.fechaEntrada)}`;
    const detalle = `Saldo de ${dinero(r.montoTotal - (r.abonado || 0), r.moneda)} (${r.destino}).`;

    if (segundoAviso) {
      // Si sigue abierto el primer aviso, se actualiza en vez de crear otro.
      const [abierto] = await db().select({ id: pendientes.id }).from(pendientes)
        .where(and(eq(pendientes.empresaId, ctx.empresa), eq(pendientes.reservacionId, r.id), eq(pendientes.automaticoRegla, 'cobro'), eq(pendientes.estatus, ABIERTO)))
        .limit(1);
      if (abierto) {
        const [marca] = await db().insert(pendientesAutomaticos)
          .values({ empresaId: ctx.empresa, clave, regla: 'cobro', registroId: r.id, pendienteId: abierto.id })
          .onConflictDoNothing().returning({ id: pendientesAutomaticos.id });
        if (!marca) continue;
        await db().update(pendientes).set({ titulo: titulo.slice(0, 200), detalle, fecha: ctx.hoy }).where(eq(pendientes.id, abierto.id));
        continue;
      }
    }
    await crear(ctx, {
      clave, regla: 'cobro', registro: r.id, candidatos: [r.agenteId, r.clienteAgente],
      datos: { titulo, detalle, tipo: 'pago', reservacionId: r.id, clienteId: r.clienteId },
    });
  }
}

// 2. Pagar al proveedor (por servicio) a 15 días del viaje.
async function reglaProveedor(ctx) {
  const lista = await conCliente({
    id: reservaciones.id, clienteId: reservaciones.clienteId, agenteId: reservaciones.agenteId,
    fechaEntrada: reservaciones.fechaEntrada, moneda: reservaciones.moneda,
  }).where(and(eq(reservaciones.empresaId, ctx.empresa), eq(reservaciones.estatus, 'Activa'),
    gte(reservaciones.fechaEntrada, ctx.hoy), lte(reservaciones.fechaEntrada, masDias(ctx.hoy, REGLAS.proveedorDias))))
    .orderBy(asc(reservaciones.id));
  if (!lista.length) return;
  const servicios = await db().select({ d: detalleReservacion, proveedor: proveedores.nombreProveedor }).from(detalleReservacion)
    .leftJoin(proveedores, eq(proveedores.id, detalleReservacion.proveedorId))
    .where(inArray(detalleReservacion.reservacionId, lista.map((r) => r.id))).orderBy(asc(detalleReservacion.orden));

  const candidatas = [];
  for (const r of lista) {
    for (const { d, proveedor } of servicios.filter((s) => s.d.reservacionId === r.id)) {
      if (saldoDe(d) > TOLERANCIA) candidatas.push({ r, d, proveedor, clave: `proveedor:${r.id}:${d.id}` });
    }
  }
  const hechas = await yaGeneradas(ctx.empresa, candidatas.map((c) => c.clave));
  for (const { r, d, proveedor, clave } of candidatas.filter((c) => !hechas.has(c.clave))) {
    await crear(ctx, {
      clave, regla: 'proveedor', registro: r.id, candidatos: [r.agenteId, r.clienteAgente],
      datos: {
        titulo: `Pagar a ${proveedor || 'el proveedor'} (${d.claveReservacion}) · ${r.clienteNombre || 'cliente'} viaja ${fechaCorta(r.fechaEntrada)}`,
        detalle: `Saldo con el proveedor: ${dinero(saldoDe(d), r.moneda)}.`,
        tipo: 'proveedor', reservacionId: r.id, clienteId: r.clienteId, detalleId: d.id,
      },
    });
  }
}

// Documentos en "Pendiente" de cada reservación. Si nunca se abrió la ficha, son los de base.
async function documentosPendientes(filas) {
  const iniciadas = filas.filter((r) => r.documentosIniciados).map((r) => r.id);
  const docs = iniciadas.length
    ? await db().select().from(documentosReservacion).where(inArray(documentosReservacion.reservacionId, iniciadas)).orderBy(asc(documentosReservacion.orden))
    : [];
  return new Map(filas.map((r) => [r.id, r.documentosIniciados
    ? docs.filter((d) => d.reservacionId === r.id && d.estatus === 'Pendiente').map((d) => d.nombre)
    : [...DOCUMENTOS_BASE]]));
}

// 3. Documentos pendientes a 10 días del viaje.
async function reglaDocumentos(ctx) {
  const lista = await conCliente({
    id: reservaciones.id, clienteId: reservaciones.clienteId, agenteId: reservaciones.agenteId,
    fechaEntrada: reservaciones.fechaEntrada, documentosIniciados: reservaciones.documentosIniciados,
  }).where(and(eq(reservaciones.empresaId, ctx.empresa), eq(reservaciones.estatus, 'Activa'),
    gte(reservaciones.fechaEntrada, ctx.hoy), lte(reservaciones.fechaEntrada, masDias(ctx.hoy, REGLAS.documentosDias))))
    .orderBy(asc(reservaciones.id));
  const faltantes = await documentosPendientes(lista);

  const candidatas = lista.map((r) => ({ r, faltan: faltantes.get(r.id), clave: `documentos:${r.id}` })).filter((c) => c.faltan.length);
  const hechas = await yaGeneradas(ctx.empresa, candidatas.map((c) => c.clave));
  for (const { r, faltan, clave } of candidatas.filter((c) => !hechas.has(c.clave))) {
    await crear(ctx, {
      clave, regla: 'documentos', registro: r.id, candidatos: [r.agenteId, r.clienteAgente],
      datos: {
        titulo: `Enviar documentos a ${r.clienteNombre || 'el cliente'} · viaja ${fechaCorta(r.fechaEntrada)}`,
        detalle: `Pendientes: ${faltan.join(', ')}.`,
        tipo: 'documentos', reservacionId: r.id, clienteId: r.clienteId,
      },
    });
  }
}

// 4. Bienvenida de regreso: el día después de la fecha de salida.
async function reglaRegreso(ctx) {
  const lista = await conCliente({
    id: reservaciones.id, clienteId: reservaciones.clienteId, agenteId: reservaciones.agenteId, destino: reservaciones.destino,
  }).where(and(eq(reservaciones.empresaId, ctx.empresa), inArray(reservaciones.estatus, VIGENTES),
    gte(reservaciones.fechaSalida, masDias(ctx.hoy, -REGLAS.regresoVentana)), lt(reservaciones.fechaSalida, ctx.hoy)))
    .orderBy(asc(reservaciones.id));

  const candidatas = lista.map((r) => ({ r, clave: `regreso:${r.id}` }));
  const hechas = await yaGeneradas(ctx.empresa, candidatas.map((c) => c.clave));
  for (const { r, clave } of candidatas.filter((c) => !hechas.has(c.clave))) {
    await crear(ctx, {
      clave, regla: 'regreso', registro: r.id, candidatos: [r.agenteId, r.clienteAgente],
      datos: {
        titulo: `Preguntar a ${r.clienteNombre || 'el cliente'} cómo le fue en ${r.destino} y pedir reseña`,
        tipo: 'viaje', reservacionId: r.id, clienteId: r.clienteId,
      },
    });
  }
}

// 5. Prospecto olvidado: sin pendientes abiertos ni movimiento en 10 días.
async function reglaProspecto(ctx) {
  const limite = new Date(Date.now() - REGLAS.prospectoDias * DIA);
  const conActividad = db().select({ id: pendientes.prospectoId }).from(pendientes)
    .where(and(eq(pendientes.empresaId, ctx.empresa), isNotNull(pendientes.prospectoId),
      or(eq(pendientes.estatus, ABIERTO), gte(pendientes.updatedAt, limite))));
  const avisados = db().select({ id: pendientesAutomaticos.registroId }).from(pendientesAutomaticos)
    .where(and(eq(pendientesAutomaticos.empresaId, ctx.empresa), eq(pendientesAutomaticos.regla, 'prospecto'),
      gte(pendientesAutomaticos.creadoEn, limite), isNotNull(pendientesAutomaticos.registroId)));
  const lista = await db().select({ id: prospectos.id, nombreCompleto: prospectos.nombreCompleto, agenteId: prospectos.agenteId, updatedAt: prospectos.updatedAt })
    .from(prospectos)
    .where(and(eq(prospectos.empresaId, ctx.empresa), eq(prospectos.estatus, 'prospecto'),
      lte(prospectos.updatedAt, limite), gte(prospectos.updatedAt, new Date(Date.now() - REGLAS.prospectoMaxDias * DIA)),
      notInArray(prospectos.id, conActividad), notInArray(prospectos.id, avisados)))
    .orderBy(asc(prospectos.id)).limit(100);

  const hoyTexto = ctx.hoy.toISOString().slice(0, 10);
  for (const p of lista) {
    const dias = Math.floor((Date.now() - p.updatedAt.getTime()) / DIA);
    await crear(ctx, {
      clave: `prospecto:${p.id}:${hoyTexto}`, regla: 'prospecto', registro: p.id, candidatos: [p.agenteId],
      datos: { titulo: `Retomar a ${p.nombreCompleto} (sin actividad hace ${dias} días)`, tipo: 'cotizacion', prospectoId: p.id },
    });
  }
}

// 6. Recompra: su último viaje fue hace 11 meses (ventana de un mes) y no tiene otro.
async function reglaRecompra(ctx) {
  const y = ctx.hoy.getUTCFullYear();
  const m = ctx.hoy.getUTCMonth();
  const d = ctx.hoy.getUTCDate();
  const desde = new Date(Date.UTC(y, m - REGLAS.recompraMeses - 1, d));
  const hasta = new Date(Date.UTC(y, m - REGLAS.recompraMeses, d));

  // El viaje más reciente de cada cliente dentro de la ventana.
  const enVentana = await db().selectDistinctOn([reservaciones.clienteId], {
    clienteId: reservaciones.clienteId, destino: reservaciones.destino, reservacion: reservaciones.id,
  }).from(reservaciones)
    .where(and(eq(reservaciones.empresaId, ctx.empresa), inArray(reservaciones.estatus, VIGENTES),
      gt(reservaciones.fechaEntrada, desde), lte(reservaciones.fechaEntrada, hasta)))
    .orderBy(reservaciones.clienteId, desc(reservaciones.fechaEntrada), asc(reservaciones.id));
  if (!enVentana.length) return;
  // Descarta a quien ya tiene un viaje posterior.
  const conOtro = new Set((await db().selectDistinct({ id: reservaciones.clienteId }).from(reservaciones)
    .where(and(eq(reservaciones.empresaId, ctx.empresa), inArray(reservaciones.clienteId, enVentana.map((u) => u.clienteId)),
      inArray(reservaciones.estatus, VIGENTES), gt(reservaciones.fechaEntrada, hasta)))).map((f) => f.id));
  const candidatas = enVentana.filter((u) => !conOtro.has(u.clienteId)).map((u) => ({ u, clave: `recompra:${u.clienteId}:${u.reservacion}` }));
  const hechas = await yaGeneradas(ctx.empresa, candidatas.map((c) => c.clave));
  const porCrear = candidatas.filter((c) => !hechas.has(c.clave));
  if (!porCrear.length) return;
  const lista = await db().select({ id: clientes.id, nombreCompleto: clientes.nombreCompleto, agenteId: clientes.agenteId }).from(clientes)
    .where(and(inArray(clientes.id, porCrear.map((c) => c.u.clienteId)), eq(clientes.empresaId, ctx.empresa), eq(clientes.estatus, 'Activo')));
  const porId = new Map(lista.map((c) => [c.id, c]));

  for (const { u, clave } of porCrear) {
    const c = porId.get(u.clienteId);
    if (!c) continue;
    await crear(ctx, {
      clave, regla: 'recompra', registro: c.id, candidatos: [c.agenteId],
      datos: { titulo: `Ofrecer un nuevo viaje a ${c.nombreCompleto} (hace un año fue a ${u.destino})`, tipo: 'otro', clienteId: c.id },
    });
  }
}

// 7. Cumpleaños del cliente (hoy o hasta 2 días antes, si nadie entró ese día).
async function reglaCumpleanos(ctx) {
  const dias = [];
  for (let k = 0; k <= REGLAS.cumpleVentana; k++) dias.push(masDias(ctx.hoy, -k));
  const claves = dias.map((f) => f.toISOString().slice(5, 10));
  // En años no bisiestos, quien nació un 29 de febrero se felicita el 28.
  const anio = ctx.hoy.getUTCFullYear();
  const bisiesto = (anio % 4 === 0 && anio % 100 !== 0) || anio % 400 === 0;
  if (!bisiesto && claves.includes('02-28')) claves.push('02-29');

  const lista = await db().select({ id: clientes.id, nombreCompleto: clientes.nombreCompleto, agenteId: clientes.agenteId }).from(clientes)
    .where(and(eq(clientes.empresaId, ctx.empresa), eq(clientes.estatus, 'Activo'), isNotNull(clientes.fechaNacimiento),
      inArray(sql`to_char(${clientes.fechaNacimiento}, 'MM-DD')`, claves)))
    .orderBy(asc(clientes.id));

  const candidatas = lista.map((c) => ({ c, clave: `cumpleanos:${c.id}:${anio}` }));
  const hechas = await yaGeneradas(ctx.empresa, candidatas.map((x) => x.clave));
  for (const { c, clave } of candidatas.filter((x) => !hechas.has(x.clave))) {
    await crear(ctx, {
      clave, regla: 'cumpleanos', registro: c.id, candidatos: [c.agenteId],
      datos: { titulo: `Felicitar a ${c.nombreCompleto} por su cumpleaños`, tipo: 'otro', clienteId: c.id },
    });
  }
}

// Al registrar o cancelar un abono: el pendiente automático de cobro abierto de
// esa reservación refleja el saldo nuevo al momento (o se cierra si ya se liquidó).
export async function refrescarCobroAutomatico(idReservacion, ejecutor = db()) {
  const [r] = await ejecutor.select({
    id: reservaciones.id, estatus: reservaciones.estatus, montoTotal: reservaciones.montoTotal,
    abonado: reservaciones.abonado, destino: reservaciones.destino, moneda: reservaciones.moneda,
  }).from(reservaciones).where(eq(reservaciones.id, idReservacion));
  if (!r) return;
  const filtro = and(eq(pendientes.reservacionId, r.id), eq(pendientes.automaticoRegla, 'cobro'), eq(pendientes.estatus, ABIERTO));
  const saldo = r.montoTotal - (r.abonado || 0);
  if (r.estatus !== 'Activa' || saldo <= TOLERANCIA) {
    await ejecutor.update(pendientes).set({ estatus: 'hecho', completadoEn: new Date(), completadoPor: SISTEMA }).where(filtro);
  } else {
    await ejecutor.update(pendientes).set({ detalle: `Saldo de ${dinero(saldo, r.moneda)} (${r.destino}).` }).where(filtro);
  }
}

// Cierra los automáticos cuya condición ya se resolvió y actualiza el saldo de los que siguen.
async function cerrarResueltos(ctx) {
  const abiertos = await db().select({
    id: pendientes.id, regla: pendientes.automaticoRegla, detalleId: pendientes.automaticoDetalleId, reservacionId: pendientes.reservacionId,
    prospectoId: pendientes.prospectoId, clienteId: pendientes.clienteId, createdAt: pendientes.createdAt, detalle: pendientes.detalle,
  }).from(pendientes)
    .where(and(eq(pendientes.empresaId, ctx.empresa), eq(pendientes.estatus, ABIERTO),
      inArray(pendientes.automaticoRegla, ['cobro', 'proveedor', 'documentos', 'prospecto', 'recompra'])));
  if (!abiertos.length) return;

  const ids = (campo) => [...new Set(abiertos.map((p) => p[campo]).filter(Boolean))];
  const idsR = ids('reservacionId');
  const idsP = ids('prospectoId');
  const [filasR, servicios, filasP] = await Promise.all([
    idsR.length ? db().select({
      id: reservaciones.id, estatus: reservaciones.estatus, montoTotal: reservaciones.montoTotal, abonado: reservaciones.abonado,
      destino: reservaciones.destino, moneda: reservaciones.moneda, documentosIniciados: reservaciones.documentosIniciados,
    }).from(reservaciones).where(inArray(reservaciones.id, idsR)) : [],
    idsR.length ? db().select().from(detalleReservacion).where(inArray(detalleReservacion.reservacionId, idsR)) : [],
    idsP.length ? db().select({ id: prospectos.id, estatus: prospectos.estatus }).from(prospectos).where(inArray(prospectos.id, idsP)) : [],
  ]);
  const faltantes = await documentosPendientes(filasR);
  const res = new Map(filasR.map((r) => [r.id, r]));
  const servicio = new Map(servicios.map((d) => [d.id, d]));
  const pros = new Map(filasP.map((p) => [p.id, p]));

  // Recompra: el cliente registró una reservación después de crearse el pendiente.
  const recompras = abiertos.filter((p) => p.regla === 'recompra' && p.clienteId);
  const conViajeNuevo = new Set();
  if (recompras.length) {
    const ultimas = await db().select({ clienteId: reservaciones.clienteId, ultima: sql`max(${reservaciones.createdAt})`.mapWith(reservaciones.createdAt) })
      .from(reservaciones)
      .where(and(eq(reservaciones.empresaId, ctx.empresa), inArray(reservaciones.clienteId, recompras.map((p) => p.clienteId)), inArray(reservaciones.estatus, VIGENTES)))
      .groupBy(reservaciones.clienteId);
    const ultimaDe = new Map(ultimas.map((u) => [u.clienteId, u.ultima]));
    for (const p of recompras) if (ultimaDe.get(p.clienteId) > p.createdAt) conViajeNuevo.add(p.id);
  }

  const resuelto = (p) => {
    const r = p.reservacionId && res.get(p.reservacionId);
    switch (p.regla) {
      case 'cobro':
        return !r || r.estatus !== 'Activa' || r.montoTotal - (r.abonado || 0) <= TOLERANCIA;
      case 'proveedor': {
        const d = servicio.get(p.detalleId);
        return !r || r.estatus !== 'Activa' || !d || d.reservacionId !== r.id || saldoDe(d) <= TOLERANCIA;
      }
      case 'documentos':
        return !r || r.estatus !== 'Activa' || faltantes.get(r.id).length === 0;
      case 'prospecto':
        return pros.get(p.prospectoId)?.estatus !== 'prospecto';
      case 'recompra':
        return conViajeNuevo.has(p.id);
      default:
        return false;
    }
  };
  const cerrar = abiertos.filter(resuelto).map((p) => p.id);
  if (cerrar.length) {
    await db().update(pendientes).set({ estatus: 'hecho', completadoEn: new Date(), completadoPor: SISTEMA })
      .where(and(inArray(pendientes.id, cerrar), eq(pendientes.estatus, ABIERTO)));
  }

  // Los que siguen abiertos muestran el saldo ACTUAL.
  const cerrados = new Set(cerrar);
  for (const p of abiertos) {
    if (cerrados.has(p.id)) continue;
    const r = p.reservacionId && res.get(p.reservacionId);
    if (!r) continue;
    let detalle = null;
    if (p.regla === 'cobro') {
      detalle = `Saldo de ${dinero(r.montoTotal - (r.abonado || 0), r.moneda)} (${r.destino}).`;
    } else if (p.regla === 'proveedor') {
      const d = servicio.get(p.detalleId);
      if (d && d.reservacionId === r.id) detalle = `Saldo con el proveedor: ${dinero(saldoDe(d), r.moneda)}.`;
    }
    if (detalle && detalle !== p.detalle) {
      await db().update(pendientes).set({ detalle }).where(and(eq(pendientes.id, p.id), eq(pendientes.estatus, ABIERTO)));
    }
  }
}
