// /api/clientes en Postgres. Mismo comportamiento que server/routes/clientes.routes.js.
import { Router } from 'express';
import { and, asc, desc, eq, or, exists } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import { clientes, agentes, notasSeguimiento, accionesNota } from '../../../database/pg/esquema.js';
import { registrarCambios, registrarEvento } from '../../../database/pg/bitacora.js';
import { normalizar, validarPersona, clienteApi } from '../../../database/pg/modelos/personas.js';
import { cargarNotas, validarNotas, reemplazarNotas, cambiarEstatusAccion } from '../../../database/pg/modelos/notas.js';
import { soloCambios } from '../../../database/pg/formato.js';
import { aplanarAcciones } from '../../utils/seguimiento.js';
import {
  condicionEmpresa, condicionPorAgente, perteneceAlAlcance, empresaDeLaSesion, sinSuperAdmin, asegurarMismaEmpresa,
  soloCampos, busqueda, usuarioDeLaSesion, errorHttp, idValido, ordenDe, paginar, ascTexto, count,
} from '../tenant.js';

const router = Router();

router.use(sinSuperAdmin('El rol superAdmin no puede consultar ni gestionar clientes de las empresas.'));

const CAMPOS = ['nombreCompleto', 'tipoDocumento', 'numeroDocumento', 'correo', 'telefono', 'direccion', 'fechaNacimiento', 'ciudad', 'observaciones', 'notas', 'pais', 'estatus'];

// Agente responsable poblado como en Mongo: { _id, nombre, userId }.
const COLUMNAS_AGENTE = { id: agentes.id, nombre: agentes.nombre, userId: agentes.userId };
const agentePoblado = (a) => (a?.id ? { _id: a.id, nombre: a.nombre, userId: a.userId } : null);

// Cliente(s) con su agente poblado y sus notas, en la forma de la API.
async function aRespuesta(filas, ejecutor = db()) {
  const notas = await cargarNotas(ejecutor, 'cliente', filas.map((f) => f.cliente.id));
  return filas.map((f) => clienteApi(f.cliente, { agente: agentePoblado(f.agente), notas: notas.get(f.cliente.id) }));
}
const consultaConAgente = (ejecutor = db()) => ejecutor.select({ cliente: clientes, agente: COLUMNAS_AGENTE })
  .from(clientes).leftJoin(agentes, eq(agentes.id, clientes.agenteId));
async function clienteCompleto(id, ejecutor = db()) {
  const filas = await consultaConAgente(ejecutor).where(eq(clientes.id, id));
  return filas.length ? (await aRespuesta(filas, ejecutor))[0] : null;
}
const buscarCliente = async (id) => (await db().select().from(clientes).where(eq(clientes.id, idValido(id))))[0];

// Un Agente siempre queda como responsable; el Administrador puede elegir a un agente activo de su empresa.
async function resolverAgente(req, agenteSolicitado) {
  if (req.agente.rol !== 'Administrador' || !agenteSolicitado) return req.agente.id;
  await asegurarMismaEmpresa(db(), agentes, agenteSolicitado, req.agente.empresa,
    'El agente seleccionado no pertenece a tu empresa o no está activo.', eq(agentes.estatus, 'Activo'));
  return String(agenteSolicitado);
}

router.get('/', async (req, res, next) => {
  try {
    const condiciones = [condicionEmpresa(req, clientes), condicionPorAgente(req, clientes.agenteId)];
    const busca = busqueda(req.query.q);
    if (busca) condiciones.push(or(busca(clientes.nombreCompleto), busca(clientes.correo), busca(clientes.ciudad), busca(clientes.telefono), busca(clientes.observaciones)));
    if (req.query.estatus) condiciones.push(eq(clientes.estatus, String(req.query.estatus)));
    const where = and(...condiciones);
    const orden = ordenDe(req, { nombre: [ascTexto(clientes.nombreCompleto)] }, [desc(clientes.createdAt)]);
    res.json(await paginar(req, {
      consulta: async (limite, saltar) => aRespuesta(await consultaConAgente().where(where).orderBy(...orden, desc(clientes.id)).limit(limite).offset(saltar)),
      contar: db().select({ total: count() }).from(clientes).where(where),
    }));
  } catch (err) {
    next(err);
  }
});

// Acciones de seguimiento (una fila por acción) para el panel del agente.
router.get('/acciones', async (req, res, next) => {
  try {
    const conAcciones = exists(db().select({ id: accionesNota.id }).from(accionesNota)
      .innerJoin(notasSeguimiento, eq(notasSeguimiento.id, accionesNota.notaId))
      .where(eq(notasSeguimiento.clienteId, clientes.id)));
    const filas = await db().select({ cliente: clientes, agente: { nombre: agentes.nombre } }).from(clientes)
      .leftJoin(agentes, eq(agentes.id, clientes.agenteId))
      .where(and(condicionEmpresa(req, clientes), condicionPorAgente(req, clientes.agenteId), conAcciones))
      .orderBy(asc(clientes.id));
    const notas = await cargarNotas(db(), 'cliente', filas.map((f) => f.cliente.id));
    const registros = filas.map((f) => ({ ...clienteApi(f.cliente, { notas: notas.get(f.cliente.id) }), agente: f.agente }));
    res.json(aplanarAcciones(registros, 'cliente'));
  } catch (err) {
    next(err);
  }
});

router.patch('/:id/notas/:idNota/acciones/:idAccion', async (req, res, next) => {
  try {
    const cliente = await buscarCliente(req.params.id);
    if (!cliente) return res.status(404).json({ error: 'Cliente no encontrado' });
    if (!perteneceAlAlcance(cliente, req)) return res.status(403).json({ error: 'No tienes permiso para modificar este cliente.' });
    const accion = await transaccion(async (tx) => {
      const a = await cambiarEstatusAccion(tx, { tipo: 'cliente', id: cliente.id }, req.params.idNota, req.params.idAccion, req.body.estatus, errorHttp);
      await tx.update(clientes).set({ updatedAt: new Date() }).where(eq(clientes.id, cliente.id));
      return a;
    });
    res.json({ idAccion: accion.id, estatus: accion.estatus, fechaCompletada: accion.fechaCompletada || null });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const cliente = await clienteCompleto(idValido(req.params.id));
    if (!cliente) return res.status(404).json({ error: 'Cliente no encontrado' });
    if (!perteneceAlAlcance({ empresaId: cliente.empresa }, req)) {
      return res.status(403).json({ error: 'No tienes permiso para ver este cliente.' });
    }
    res.json(cliente);
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const empresa = empresaDeLaSesion(req, 'Tu sesión no tiene una empresa asociada; no puedes crear clientes.');
    const agente = await resolverAgente(req, req.body.agente);
    const crudo = soloCampos(req.body, CAMPOS);
    const { notas, ...datos } = normalizar(crudo);
    datos.pais = crudo.pais === undefined ? 'México' : datos.pais;
    datos.estatus ??= 'Activo';
    validarPersona(datos, { esCliente: true, crudo });
    validarNotas(notas);

    const cliente = await transaccion(async (tx) => {
      const [nuevo] = await tx.insert(clientes).values({ ...datos, tipoDocumento: datos.tipoDocumento ?? null, empresaId: empresa, agenteId: agente }).returning();
      if (notas?.length) await reemplazarNotas(tx, { tipo: 'cliente', id: nuevo.id, empresaId: empresa }, notas);
      await registrarEvento({
        entidad: 'Cliente', entidadId: nuevo.id, empresa, evento: 'alta',
        detalle: nuevo.nombreCompleto, usuario: usuarioDeLaSesion(req),
      }, tx);
      return clienteCompleto(nuevo.id, tx);
    });
    res.status(201).json(cliente);
  } catch (err) {
    next(err);
  }
});

// Cualquier usuario de la empresa actualiza los datos de contacto; dar de baja
// o reasignar a otro agente es exclusivo del Administrador.
router.put('/:id', async (req, res, next) => {
  try {
    const cliente = await buscarCliente(req.params.id);
    if (!cliente) return res.status(404).json({ error: 'Cliente no encontrado' });
    if (!perteneceAlAlcance(cliente, req)) return res.status(403).json({ error: 'No tienes permiso para editar este cliente.' });

    const cambios = soloCampos(req.body, CAMPOS);
    if (cambios.estatus === 'Baja' && cliente.estatus !== 'Baja' && req.agente.rol === 'Agente') {
      throw errorHttp(403, 'No tienes permiso para dar de baja clientes.');
    }
    let agenteNuevo;
    if (req.body.agente !== undefined && req.body.agente !== '' && String(req.body.agente) !== String(cliente.agenteId)) {
      if (req.agente.rol !== 'Administrador') throw errorHttp(403, 'Solo el Administrador puede reasignar clientes a otro agente.');
      agenteNuevo = await resolverAgente(req, req.body.agente);
      cambios.agente = agenteNuevo;
    }

    const anterior = clienteApi(cliente);
    const { notas, agente: _a, ...datos } = normalizar(cambios);
    const columnas = { ...datos, ...(agenteNuevo ? { agenteId: agenteNuevo } : {}) };
    // Como save(): se valida el cliente completo como quedaría.
    validarPersona({ ...cliente, ...columnas }, { esCliente: true, crudo: cambios });
    validarNotas(notas);
    const modificadas = soloCambios(columnas, cliente);

    const actualizado = await transaccion(async (tx) => {
      if (Object.keys(modificadas).length || notas !== undefined) {
        await tx.update(clientes).set({ ...modificadas, updatedAt: new Date() }).where(eq(clientes.id, cliente.id));
      }
      if (notas !== undefined) await reemplazarNotas(tx, { tipo: 'cliente', id: cliente.id, empresaId: cliente.empresaId }, notas);
      // Las notas son una lista con acciones: no se registran como cambio de campo.
      const { notas: _n, ...cambiosSimples } = cambios;
      await registrarCambios({
        entidad: 'Cliente', entidadId: cliente.id, empresa: cliente.empresaId,
        anterior, nuevo: cambiosSimples, usuario: usuarioDeLaSesion(req),
      }, tx);
      return clienteCompleto(cliente.id, tx);
    });
    res.json(actualizado);
  } catch (err) {
    next(err);
  }
});

export default router;
