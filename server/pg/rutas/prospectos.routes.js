// /api/prospectos en Postgres. Mismo comportamiento que server/routes/prospectos.routes.js.
import { Router } from 'express';
import { and, asc, desc, eq, or, exists, gte, lte, isNull, inArray, count as contarFilas } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import { prospectos, clientes, agentes, notasSeguimiento, accionesNota, pendientes } from '../../../database/pg/esquema.js';
import { registrarCambios, registrarEvento } from '../../../database/pg/bitacora.js';
import { normalizar, validarPersona, prospectoApi, clienteApi } from '../../../database/pg/modelos/personas.js';
import { cargarNotas, validarNotas, reemplazarNotas, cambiarEstatusAccion, copiarSeguimientoACliente } from '../../../database/pg/modelos/notas.js';
import { soloCambios } from '../../../database/pg/formato.js';
import { aplanarAcciones } from '../../utils/seguimiento.js';
import {
  condicionEmpresa, condicionPorAgente, perteneceAlAlcance, empresaDeLaSesion, sinSuperAdmin,
  soloCampos, busqueda, usuarioDeLaSesion, errorHttp, idValido, paginar, count,
} from '../tenant.js';

const router = Router();

router.use(sinSuperAdmin('El rol superAdmin no puede consultar ni gestionar prospectos.'));

// Campos editables; empresa, agente, estatus y fechaRegistro los controla el servidor.
const CAMPOS = ['nombreCompleto', 'correo', 'telefono', 'direccion', 'fechaNacimiento', 'ciudad', 'pais', 'notas'];

// Agente poblado como en Mongo: { _id, nombre }.
const COLUMNAS_AGENTE = { id: agentes.id, nombre: agentes.nombre };
const agentePoblado = (a) => (a?.id ? { _id: a.id, nombre: a.nombre } : null);

const consultaConAgente = (ejecutor = db()) => ejecutor.select({ prospecto: prospectos, agente: COLUMNAS_AGENTE })
  .from(prospectos).leftJoin(agentes, eq(agentes.id, prospectos.agenteId));
async function aRespuesta(filas, ejecutor = db(), { poblar = true } = {}) {
  const notas = await cargarNotas(ejecutor, 'prospecto', filas.map((f) => f.prospecto.id));
  return filas.map((f) => prospectoApi(f.prospecto, { agente: poblar ? agentePoblado(f.agente) : undefined, notas: notas.get(f.prospecto.id) }));
}
async function prospectoCompleto(id, ejecutor = db(), opciones) {
  const filas = await consultaConAgente(ejecutor).where(eq(prospectos.id, id));
  return filas.length ? (await aRespuesta(filas, ejecutor, opciones))[0] : null;
}
const buscarProspecto = async (id, ejecutor = db()) => (await ejecutor.select().from(prospectos).where(eq(prospectos.id, idValido(id))))[0];

router.get('/', async (req, res, next) => {
  try {
    // El listado principal siempre descarta los que ya se convirtieron a cliente.
    const condiciones = [condicionEmpresa(req, prospectos), eq(prospectos.estatus, 'prospecto'), condicionPorAgente(req, prospectos.agenteId)];
    const busca = busqueda(req.query.q);
    if (busca) condiciones.push(or(busca(prospectos.nombreCompleto), busca(prospectos.correo), busca(prospectos.ciudad), busca(prospectos.telefono)));
    const where = and(...condiciones);
    res.json(await paginar(req, {
      consulta: async (limite, saltar) => aRespuesta(await consultaConAgente().where(where)
        .orderBy(desc(prospectos.createdAt), desc(prospectos.id)).limit(limite).offset(saltar)),
      contar: db().select({ total: count() }).from(prospectos).where(where),
    }));
  } catch (err) {
    next(err);
  }
});

// Solo para Administrador: prospectos registrados este mes y cuántos ya se convirtieron.
router.get('/estadisticas', async (req, res, next) => {
  try {
    if (req.agente.rol !== 'Administrador') {
      return res.status(403).json({ error: 'Solo un Administrador puede consultar las estadísticas de prospectos.' });
    }
    const ahora = new Date();
    const inicioMes = new Date(ahora.getFullYear(), ahora.getMonth(), 1, 0, 0, 0, 0);
    const finMes = new Date(ahora.getFullYear(), ahora.getMonth() + 1, 0, 23, 59, 59, 999);
    const delMes = and(eq(prospectos.empresaId, req.agente.empresa), gte(prospectos.fechaRegistro, inicioMes), lte(prospectos.fechaRegistro, finMes));
    const contar = async (extra) => Number((await db().select({ total: contarFilas() }).from(prospectos).where(and(delMes, extra)))[0].total);
    const [totalMes, prospectosMes, convertidosMes] = await Promise.all([
      contar(), contar(eq(prospectos.estatus, 'prospecto')), contar(eq(prospectos.estatus, 'cliente')),
    ]);
    res.json({ inicioMes, finMes, totalMes, prospectosMes, convertidosMes });
  } catch (err) {
    next(err);
  }
});

// Acciones de seguimiento (una fila por acción) para el panel del agente.
router.get('/acciones', async (req, res, next) => {
  try {
    const conAcciones = exists(db().select({ id: accionesNota.id }).from(accionesNota)
      .innerJoin(notasSeguimiento, eq(notasSeguimiento.id, accionesNota.notaId))
      .where(eq(notasSeguimiento.prospectoId, prospectos.id)));
    const filas = await consultaConAgente()
      .where(and(condicionEmpresa(req, prospectos), condicionPorAgente(req, prospectos.agenteId), conAcciones))
      .orderBy(asc(prospectos.id));
    res.json(aplanarAcciones(await aRespuesta(filas), 'prospecto'));
  } catch (err) {
    next(err);
  }
});

router.patch('/:id/notas/:idNota/acciones/:idAccion', async (req, res, next) => {
  try {
    const prospecto = await buscarProspecto(req.params.id);
    if (!prospecto) return res.status(404).json({ error: 'Prospecto no encontrado' });
    if (!perteneceAlAlcance(prospecto, req, { porAgente: true })) {
      return res.status(403).json({ error: 'No tienes permiso para modificar este prospecto.' });
    }
    const accion = await transaccion(async (tx) => {
      const a = await cambiarEstatusAccion(tx, { tipo: 'prospecto', id: prospecto.id }, req.params.idNota, req.params.idAccion, req.body.estatus, errorHttp);
      await tx.update(prospectos).set({ updatedAt: new Date() }).where(eq(prospectos.id, prospecto.id));
      return a;
    });
    res.json({ idAccion: accion.id, estatus: accion.estatus, fechaCompletada: accion.fechaCompletada || null });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const prospecto = await prospectoCompleto(idValido(req.params.id));
    if (!prospecto) return res.status(404).json({ error: 'Prospecto no encontrado' });
    // Consultar: cualquier usuario de la empresa.
    if (!perteneceAlAlcance({ empresaId: prospecto.empresa }, req)) {
      return res.status(403).json({ error: 'No tienes permiso para ver este prospecto.' });
    }
    res.json(prospecto);
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const empresa = empresaDeLaSesion(req, 'Tu sesión no tiene una empresa asociada; no puedes crear prospectos.');
    const crudo = soloCampos(req.body, CAMPOS);
    const { notas, ...datos } = normalizar(crudo);
    if (crudo.pais === undefined) datos.pais = 'México';
    validarPersona(datos, { esCliente: false, crudo });
    validarNotas(notas);

    const prospecto = await transaccion(async (tx) => {
      // estatus y fechaRegistro los define siempre el servidor (defaults de la tabla).
      const [nuevo] = await tx.insert(prospectos).values({ ...datos, empresaId: empresa, agenteId: req.agente.id }).returning();
      if (notas?.length) await reemplazarNotas(tx, { tipo: 'prospecto', id: nuevo.id, empresaId: empresa }, notas);
      await registrarEvento({
        entidad: 'Prospecto', entidadId: nuevo.id, empresa, evento: 'alta',
        detalle: nuevo.nombreCompleto, usuario: usuarioDeLaSesion(req),
      }, tx);
      return prospectoCompleto(nuevo.id, tx, { poblar: false });
    });
    res.status(201).json(prospecto);
  } catch (err) {
    next(err);
  }
});

router.put('/:id', async (req, res, next) => {
  try {
    const prospecto = await buscarProspecto(req.params.id);
    if (!prospecto) return res.status(404).json({ error: 'Prospecto no encontrado' });
    // Editar: solo el agente responsable o el Administrador.
    if (!perteneceAlAlcance(prospecto, req, { porAgente: true })) {
      return res.status(403).json({ error: 'Solo el agente responsable o el Administrador pueden editar este prospecto.' });
    }

    // empresa, agente, estatus y fechaRegistro no se reasignan desde aquí.
    const cambios = soloCampos(req.body, CAMPOS);
    const anterior = prospectoApi(prospecto);
    const { notas, ...datos } = normalizar(cambios);
    validarPersona({ ...prospecto, ...datos }, { esCliente: false, crudo: cambios });
    validarNotas(notas);
    const modificadas = soloCambios(datos, prospecto);

    const actualizado = await transaccion(async (tx) => {
      if (Object.keys(modificadas).length || notas !== undefined) {
        await tx.update(prospectos).set({ ...modificadas, updatedAt: new Date() }).where(eq(prospectos.id, prospecto.id));
      }
      if (notas !== undefined) await reemplazarNotas(tx, { tipo: 'prospecto', id: prospecto.id, empresaId: prospecto.empresaId }, notas);
      const { notas: _n, ...cambiosSimples } = cambios;
      await registrarCambios({
        entidad: 'Prospecto', entidadId: prospecto.id, empresa: prospecto.empresaId,
        anterior, nuevo: cambiosSimples, usuario: usuarioDeLaSesion(req),
      }, tx);
      return prospectoCompleto(prospecto.id, tx, { poblar: false });
    });
    res.json(actualizado);
  } catch (err) {
    next(err);
  }
});

// Da de alta un Cliente con los datos del prospecto (misma empresa y agente) y
// marca el prospecto como "cliente" para que salga del listado principal.
// Todo en una transacción: si algo falla, no queda un cliente a medias.
router.post('/:id/convertir', async (req, res, next) => {
  try {
    const prospecto = await buscarProspecto(req.params.id);
    if (!prospecto) return res.status(404).json({ error: 'Prospecto no encontrado' });
    if (!perteneceAlAlcance(prospecto, req, { porAgente: true })) {
      return res.status(403).json({ error: 'No tienes permiso para convertir este prospecto.' });
    }
    if (prospecto.estatus === 'cliente') {
      return res.status(409).json({ error: 'Este prospecto ya fue convertido a cliente.' });
    }

    const usuario = usuarioDeLaSesion(req);
    const respuesta = await transaccion(async (tx) => {
      // Bloquea la fila: dos conversiones simultáneas no crean dos clientes.
      const [bloqueado] = await tx.select({ estatus: prospectos.estatus }).from(prospectos).where(eq(prospectos.id, prospecto.id)).for('update');
      if (bloqueado.estatus === 'cliente') throw errorHttp(409, 'Este prospecto ya fue convertido a cliente.');

      const notasProspecto = (await cargarNotas(tx, 'prospecto', [prospecto.id])).get(prospecto.id);
      const [cliente] = await tx.insert(clientes).values({
        empresaId: prospecto.empresaId, agenteId: prospecto.agenteId,
        nombreCompleto: prospecto.nombreCompleto, correo: prospecto.correo, telefono: prospecto.telefono,
        direccion: prospecto.direccion, fechaNacimiento: prospecto.fechaNacimiento, ciudad: prospecto.ciudad,
        pais: prospecto.pais, estatus: 'Activo',
      }).returning();
      await copiarSeguimientoACliente(tx, notasProspecto, cliente);

      // En el prospecto, las acciones que pasaron al cliente se cierran.
      const ahora = new Date();
      const idsNotas = notasProspecto.map((n) => n._id);
      const migradas = notasProspecto.reduce((t, n) => t + n.accionesNotas.filter((a) => a.estatus === 'En seguimiento').length, 0);
      if (migradas > 0) {
        await tx.update(accionesNota).set({ estatus: 'Completada', migradaACliente: true, fechaCompletada: ahora })
          .where(and(eq(accionesNota.estatus, 'En seguimiento'), inArray(accionesNota.notaId, idsNotas)));
      }
      await tx.update(prospectos).set({ estatus: 'cliente', updatedAt: ahora }).where(eq(prospectos.id, prospecto.id));
      // Sus pendientes siguen vigentes, ahora ligados también al cliente nuevo.
      await tx.update(pendientes).set({ clienteId: cliente.id })
        .where(and(eq(pendientes.prospectoId, prospecto.id), isNull(pendientes.clienteId)));

      await registrarEvento({
        entidad: 'Prospecto', entidadId: prospecto.id, empresa: prospecto.empresaId,
        evento: 'convertido a cliente', detalle: String(cliente.id), usuario,
      }, tx);
      if (migradas > 0) {
        await registrarEvento({
          entidad: 'Cliente', entidadId: cliente.id, empresa: cliente.empresaId,
          evento: 'seguimientos recibidos del prospecto', detalle: `${migradas} acción(es) en seguimiento`, usuario,
        }, tx);
      }

      const notasCliente = (await cargarNotas(tx, 'cliente', [cliente.id])).get(cliente.id);
      return {
        prospecto: await prospectoCompleto(prospecto.id, tx, { poblar: false }),
        cliente: clienteApi(cliente, { notas: notasCliente }),
      };
    });
    res.json(respuesta);
  } catch (err) {
    next(err);
  }
});

export default router;
