// Ficha de reservación en Postgres. Mismo comportamiento que server/routes/fichaReservacion.routes.js:
// resumen, servicios, pagos, peticiones del cliente, checklist de documentos y
// bitácora con notas.
//   - Consultarla: cualquier usuario de la empresa.
//   - Operarla (peticiones, documentos, notas): el Administrador, el agente que
//     vendió o el agente responsable del cliente.
import { Router } from 'express';
import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, max, sql } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import {
  reservaciones, clientes, agentes, pagos, pagosProveedores, pendientes, bitacora,
  peticionesReservacion, documentosReservacion,
} from '../../../database/pg/esquema.js';
import { registrarEvento, textoBitacora } from '../../../database/pg/bitacora.js';
import { cargarAnidados, aApi } from '../../../database/pg/modelos/reservaciones.js';
import { esUuid } from '../../../database/pg/ids.js';
import { perteneceAlAlcance, sinSuperAdmin, usuarioDeLaSesion, errorHttp } from '../tenant.js';
import { hoyEnMexico } from '../../utils/fechas.js';

const router = Router();
router.use(sinSuperAdmin('El rol superAdmin no consulta reservaciones de las empresas.'));

const ESTATUS_PETICION = ['Solicitada', 'Enviada', 'Confirmada', 'Rechazada'];
const ESTATUS_DOCUMENTO = ['Pendiente', 'Listo', 'No aplica'];
const DOCUMENTOS_BASE = ['Identificaciones', 'Boletos de avión', 'Cupón de hotel', 'Seguro de viaje'];
const DIA = 24 * 60 * 60 * 1000;
const aCentavos = (n) => Math.round(Number(n || 0) * 100) / 100;
const hoyUTC = () => new Date(`${hoyEnMexico()}T00:00:00Z`);
const sinVacios = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));

async function cargar(req, { operar = false } = {}) {
  if (!esUuid(String(req.params.id))) throw errorHttp(400, 'Reservación inválida.');
  const [fila] = await db().select({
    r: reservaciones,
    cliente: { id: clientes.id, nombreCompleto: clientes.nombreCompleto, telefono: clientes.telefono, correo: clientes.correo, agenteId: clientes.agenteId },
    agente: { id: agentes.id, nombre: agentes.nombre },
  }).from(reservaciones)
    .leftJoin(clientes, eq(clientes.id, reservaciones.clienteId))
    .leftJoin(agentes, eq(agentes.id, reservaciones.agenteId))
    .where(eq(reservaciones.id, req.params.id));
  if (!fila) throw errorHttp(404, 'Reservación no encontrada');
  if (!perteneceAlAlcance(fila.r, req)) throw errorHttp(403, 'No tienes permiso para ver esta reservación.');
  const yo = String(req.agente.id);
  const puedeOperar = req.agente.rol === 'Administrador' || fila.r.agenteId === yo || fila.cliente?.agenteId === yo;
  if (operar && !puedeOperar) {
    throw errorHttp(403, 'Solo el Administrador, el agente que vendió o el agente del cliente pueden hacer cambios en esta ficha.');
  }
  return { ...fila, puedeOperar };
}

// Como r.save() de Mongoose: cada cambio a la ficha sube la versión de la reservación.
const tocar = (tx, r) => tx.update(reservaciones)
  .set({ version: sql`${reservaciones.version} + 1`, updatedAt: new Date() })
  .where(eq(reservaciones.id, r.id));

// Pendiente automático de una petición (responsable: quien la está gestionando).
async function pendienteDePeticion(tx, req, r, titulo, dias) {
  const [p] = await tx.insert(pendientes).values({
    empresaId: r.empresaId, agenteId: req.agente.id, titulo: titulo.slice(0, 200), tipo: 'peticion',
    fecha: new Date(hoyUTC().getTime() + dias * DIA), reservacionId: r.id, clienteId: r.clienteId,
    creadoPor: usuarioDeLaSesion(req),
  }).returning({ id: pendientes.id });
  return p.id;
}
const cerrarPendiente = (tx, id, req) => id && tx.update(pendientes)
  .set({ estatus: 'hecho', completadoEn: new Date(), completadoPor: usuarioDeLaSesion(req) })
  .where(and(eq(pendientes.id, id), eq(pendientes.estatus, 'pendiente')));

const peticionApi = (p) => sinVacios({
  descripcion: p.descripcion, canal: p.canal, estatus: p.estatus, motivo: p.motivo,
  fechaSolicitud: p.fechaSolicitud, fechaEnviada: p.fechaEnviada, fechaRespuesta: p.fechaRespuesta,
  registradoPor: p.registradoPor, pendiente: p.pendienteId, _id: p.id,
});
const documentoApi = (d) => sinVacios({ nombre: d.nombre, estatus: d.estatus, actualizado: d.actualizado, _id: d.id });

async function buscarPeticion(r, idPeticion) {
  if (!esUuid(String(idPeticion))) throw errorHttp(404, 'Petición no encontrada.');
  const [p] = await db().select().from(peticionesReservacion)
    .where(and(eq(peticionesReservacion.id, idPeticion), eq(peticionesReservacion.reservacionId, r.id)));
  if (!p) throw errorHttp(404, 'Petición no encontrada.');
  return p;
}

// GET /api/reservaciones/:id/ficha
router.get('/:id/ficha', async (req, res, next) => {
  try {
    const { r, cliente, agente, puedeOperar } = await cargar(req);

    // Checklist inicial: la primera vez que se abre la ficha. Condicionado a
    // documentos_iniciados para que dos aperturas simultáneas no lo dupliquen.
    let docsNuevos;
    if (!r.documentosIniciados) {
      docsNuevos = DOCUMENTOS_BASE.map((nombre, orden) => ({ id: crypto.randomUUID(), empresaId: r.empresaId, reservacionId: r.id, nombre, estatus: 'Pendiente', orden }));
      await transaccion(async (tx) => {
        const [marcada] = await tx.update(reservaciones).set({ documentosIniciados: true, updatedAt: new Date() })
          .where(and(eq(reservaciones.id, r.id), eq(reservaciones.documentosIniciados, false))).returning({ id: reservaciones.id });
        if (marcada) await tx.insert(documentosReservacion).values(docsNuevos);
      });
    }

    const [idsPagos, idsPagosProv, idsPendientes, anidados] = await Promise.all([
      db().select({ id: pagos.id }).from(pagos).where(eq(pagos.reservacionId, r.id)),
      db().select({ id: pagosProveedores.id }).from(pagosProveedores).where(eq(pagosProveedores.reservacionId, r.id)),
      db().select({ id: pendientes.id }).from(pendientes).where(eq(pendientes.reservacionId, r.id)),
      cargarAnidados(db(), [r.id], { poblarProveedor: true }),
    ]);
    const ids = [r.id, ...idsPagos, ...idsPagosProv, ...idsPendientes].map((x) => x.id ?? x);
    const movimientos = await db().select().from(bitacora)
      .where(and(eq(bitacora.empresaId, r.empresaId), inArray(bitacora.entidadId, ids)))
      .orderBy(desc(bitacora.fecha), asc(bitacora.id)).limit(80);

    const { detalle, peticiones } = anidados.get(r.id);
    const documentos = docsNuevos ? docsNuevos.map(documentoApi) : anidados.get(r.id).documentos;

    // Base y comisión incluyen los extras: A pagar = Base - Comisión.
    const servicios = detalle.map((d) => {
      const extras = (d.extras || []).map((x) => ({
        descripcion: x.descripcion, monto: aCentavos(x.monto), comisionable: Boolean(x.comisionable),
        porcentaje: x.porcentaje || 0, comision: aCentavos(x.montoComisionable), total: aCentavos(x.total),
      }));
      return {
        _id: d._id,
        proveedor: d.idProveedor?.nombreProveedor || 'Proveedor',
        clave: d.claveReservacion,
        montoBase: aCentavos(d.montoReservacion + extras.reduce((a, x) => a + x.monto, 0)),
        comision: aCentavos(d.montoComisionable + extras.reduce((a, x) => a + x.comision, 0)),
        total: aCentavos(d.totalReservacion),
        pagado: aCentavos(d.pagado),
        saldo: aCentavos(d.totalReservacion - (d.pagado || 0)),
        extras,
      };
    });
    const suma = (c) => aCentavos(servicios.reduce((a, s) => a + s[c], 0));
    const esMio = r.agenteId === String(req.agente.id);
    const activa = r.estatus === 'Activa';

    const clientePoblado = cliente?.id ? sinVacios({
      _id: cliente.id, nombreCompleto: cliente.nombreCompleto, telefono: cliente.telefono, correo: cliente.correo, agente: cliente.agenteId,
    }) : null;
    res.json({
      reservacion: aApi({ ...r, documentosIniciados: true }, { detalle, peticiones, documentos }, {
        cliente: clientePoblado, agente: agente?.id ? { _id: agente.id, nombre: agente.nombre } : null, conId: true,
      }),
      hoy: hoyEnMexico(),
      diasParaViajar: Math.round((r.fechaEntrada - hoyUTC()) / DIA),
      cliente: cliente?.id ? sinVacios({ id: cliente.id, nombre: cliente.nombreCompleto, telefono: cliente.telefono, correo: cliente.correo }) : null,
      vendedor: agente?.nombre || null,
      cobro: { total: aCentavos(r.montoTotal), abonado: aCentavos(r.abonado), saldo: aCentavos(r.montoTotal - (r.abonado || 0)) },
      servicios,
      proveedores: { total: suma('total'), pagado: suma('pagado'), saldo: suma('saldo') },
      peticiones,
      documentos,
      bitacora: movimientos.map((b) => ({
        _id: b.id, fecha: b.fecha, entidad: b.entidad, campo: b.campo,
        anterior: textoBitacora(b.valorAnterior ?? null), nuevo: textoBitacora(b.valorNuevo ?? null), usuario: b.usuario?.nombre || null,
      })),
      permisos: {
        operar: puedeOperar,
        editar: activa && (req.agente.rol === 'Administrador' || esMio),
        cancelar: activa && req.agente.rol === 'Administrador',
        cobrar: activa,
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/reservaciones/:id/peticiones { descripcion, canal }
// Nace "Solicitada" y crea su pendiente "Enviar al proveedor" para hoy.
router.post('/:id/peticiones', async (req, res, next) => {
  try {
    const { r } = await cargar(req, { operar: true });
    const descripcion = String(req.body?.descripcion || '').trim();
    if (!descripcion) throw errorHttp(400, 'Describe la petición del cliente.');
    if (descripcion.length > 300) throw errorHttp(400, 'La petición no puede tener más de 300 caracteres.');
    const canal = String(req.body?.canal || '').trim().slice(0, 40) || null;
    const usuario = usuarioDeLaSesion(req);
    const peticion = await transaccion(async (tx) => {
      const pendiente = await pendienteDePeticion(tx, req, r, `Enviar al proveedor: ${descripcion}`, 0);
      const [{ ultimo }] = await tx.select({ ultimo: max(peticionesReservacion.orden) }).from(peticionesReservacion)
        .where(eq(peticionesReservacion.reservacionId, r.id));
      const [p] = await tx.insert(peticionesReservacion).values({
        empresaId: r.empresaId, reservacionId: r.id, descripcion, canal, registradoPor: usuario,
        pendienteId: pendiente, orden: (ultimo ?? -1) + 1,
      }).returning();
      await tocar(tx, r);
      await registrarEvento({
        entidad: 'Reservacion', entidadId: r.id, empresa: r.empresaId, evento: 'petición del cliente',
        detalle: `${descripcion}${canal ? ` (por ${canal})` : ''}`, usuario,
      }, tx);
      return p;
    });
    res.status(201).json(peticionApi(peticion));
  } catch (err) {
    next(err);
  }
});

// PATCH /api/reservaciones/:id/peticiones/:idPeticion { estatus, motivo? }
//   Enviada    → cierra "Enviar al proveedor" y abre "Confirmar respuesta" (en 2 días).
//   Confirmada → cierra el pendiente vigente.
//   Rechazada  → cierra el vigente y abre "Avisar al cliente" (hoy). Requiere motivo.
router.patch('/:id/peticiones/:idPeticion', async (req, res, next) => {
  try {
    const { r } = await cargar(req, { operar: true });
    const pet = await buscarPeticion(r, req.params.idPeticion);
    const estatus = req.body?.estatus;
    if (!ESTATUS_PETICION.includes(estatus)) throw errorHttp(400, 'Estatus de petición inválido.');
    const motivo = String(req.body?.motivo || '').trim();
    if (estatus === 'Rechazada' && !motivo) throw errorHttp(400, 'Indica por qué se rechazó la petición.');
    if (estatus === pet.estatus) return res.json(peticionApi(pet));
    if (estatus === 'Rechazada' && motivo.length > 300) throw errorHttp(400, 'El motivo no puede tener más de 300 caracteres.');

    const anterior = pet.estatus;
    const usuario = usuarioDeLaSesion(req);
    const actualizada = await transaccion(async (tx) => {
      await cerrarPendiente(tx, pet.pendienteId, req);
      const cambios = { estatus, pendienteId: null };
      if (estatus === 'Enviada') {
        cambios.fechaEnviada = new Date();
        cambios.pendienteId = await pendienteDePeticion(tx, req, r, `Confirmar respuesta del proveedor: ${pet.descripcion}`, 2);
      } else if (estatus === 'Confirmada' || estatus === 'Rechazada') {
        cambios.fechaRespuesta = new Date();
        if (estatus === 'Rechazada') {
          cambios.motivo = motivo;
          cambios.pendienteId = await pendienteDePeticion(tx, req, r, `Avisar al cliente que no se pudo: ${pet.descripcion}`, 0);
        }
      } else if (estatus === 'Solicitada') {
        cambios.pendienteId = await pendienteDePeticion(tx, req, r, `Enviar al proveedor: ${pet.descripcion}`, 0);
      }
      const [p] = await tx.update(peticionesReservacion).set(cambios).where(eq(peticionesReservacion.id, pet.id)).returning();
      await tocar(tx, r);
      await registrarEvento({
        entidad: 'Reservacion', entidadId: r.id, empresa: r.empresaId, evento: 'petición del cliente',
        detalle: `${pet.descripcion}: ${anterior} → ${estatus}${motivo && estatus === 'Rechazada' ? ` (${motivo})` : ''}`, usuario,
      }, tx);
      return p;
    });
    res.json(peticionApi(actualizada));
  } catch (err) {
    next(err);
  }
});

router.delete('/:id/peticiones/:idPeticion', async (req, res, next) => {
  try {
    const { r } = await cargar(req, { operar: true });
    const pet = await buscarPeticion(r, req.params.idPeticion);
    await transaccion(async (tx) => {
      if (pet.pendienteId) await tx.delete(pendientes).where(and(eq(pendientes.id, pet.pendienteId), eq(pendientes.estatus, 'pendiente')));
      await tx.delete(peticionesReservacion).where(eq(peticionesReservacion.id, pet.id));
      await tocar(tx, r);
      await registrarEvento({
        entidad: 'Reservacion', entidadId: r.id, empresa: r.empresaId, evento: 'petición eliminada', detalle: pet.descripcion, usuario: usuarioDeLaSesion(req),
      }, tx);
    });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// PUT /api/reservaciones/:id/documentos { documentos: [{ _id?, nombre, estatus }] }
// Reemplaza el checklist (agregar, quitar o cambiar estatus).
router.put('/:id/documentos', async (req, res, next) => {
  try {
    const { r } = await cargar(req, { operar: true });
    const lista = Array.isArray(req.body?.documentos) ? req.body.documentos : null;
    if (!lista || lista.length > 30) throw errorHttp(400, 'Lista de documentos inválida.');
    const actuales = await db().select().from(documentosReservacion)
      .where(eq(documentosReservacion.reservacionId, r.id)).orderBy(asc(documentosReservacion.orden));
    const previos = new Map(actuales.map((d) => [d.id, d]));
    const usados = new Set();
    const cambios = [];
    const ahora = new Date();
    const filas = lista.map((d, orden) => {
      const nombre = String(d?.nombre || '').trim();
      if (!nombre) throw errorHttp(400, 'Cada documento necesita un nombre.');
      if (nombre.length > 80) throw errorHttp(400, `El nombre del documento no puede tener más de 80 caracteres: ${nombre.slice(0, 20)}…`);
      if (d.estatus && !ESTATUS_DOCUMENTO.includes(d.estatus)) throw errorHttp(400, `Estatus de documento inválido: ${nombre}.`);
      const estatus = d.estatus || 'Pendiente';
      const previo = d._id && !usados.has(String(d._id)) ? previos.get(String(d._id)) : undefined;
      if (previo) usados.add(previo.id);
      if (!previo) cambios.push(`${nombre}: agregado`);
      else if (previo.estatus !== estatus) cambios.push(`${nombre}: ${previo.estatus} → ${estatus}`);
      return {
        id: previo ? previo.id : crypto.randomUUID(), empresaId: r.empresaId, reservacionId: r.id, nombre, estatus, orden,
        actualizado: !previo || previo.estatus !== estatus ? ahora : previo.actualizado,
      };
    });
    for (const [id, d] of previos) if (!lista.some((x) => String(x?._id) === id)) cambios.push(`${d.nombre}: quitado`);

    await transaccion(async (tx) => {
      await tx.delete(documentosReservacion).where(eq(documentosReservacion.reservacionId, r.id));
      if (filas.length) await tx.insert(documentosReservacion).values(filas);
      await tx.update(reservaciones).set({ documentosIniciados: true, version: sql`${reservaciones.version} + 1`, updatedAt: ahora })
        .where(eq(reservaciones.id, r.id));
      if (cambios.length) {
        await registrarEvento({
          entidad: 'Reservacion', entidadId: r.id, empresa: r.empresaId, evento: 'documentos', detalle: cambios.join(' · '), usuario: usuarioDeLaSesion(req),
        }, tx);
      }
    });
    res.json(filas.map(documentoApi));
  } catch (err) {
    next(err);
  }
});

// POST /api/reservaciones/:id/notas { texto } — nota manual en la bitácora.
router.post('/:id/notas', async (req, res, next) => {
  try {
    const { r } = await cargar(req, { operar: true });
    const texto = String(req.body?.texto || '').trim().slice(0, 1000);
    if (!texto) throw errorHttp(400, 'Escribe la nota.');
    await registrarEvento({ entidad: 'Reservacion', entidadId: r.id, empresa: r.empresaId, evento: 'nota', detalle: texto, usuario: usuarioDeLaSesion(req) });
    res.status(201).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
