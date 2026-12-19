// /api/agentes en Postgres. Mismo comportamiento que server/routes/agentes.routes.js.
import { Router } from 'express';
import { and, eq, ne, or, desc } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import { agentes, empresas, clientes, prospectos, reservaciones, pagos } from '../../../database/pg/esquema.js';
import { registrarCambios, registrarEvento } from '../../../database/pg/bitacora.js';
import { normalizar, validarAgente, hashPassword, columnasCambioPassword, aApi } from '../../../database/pg/modelos/agentes.js';
import { condicionEmpresa, perteneceAlAlcance, busqueda, usuarioDeLaSesion, errorHttp, idValido, ordenDe, paginar, ascTexto, count } from '../tenant.js';

const router = Router();

// Un Agente no administra usuarios.
router.use((req, res, next) => {
  if (req.agente.rol === 'Agente' && req.method !== 'GET') {
    return res.status(403).json({ error: 'No tienes permiso para administrar agentes.' });
  }
  next();
});

// El % de comisión solo lo ve el Administrador; el correo, solo quienes administran usuarios.
const veComision = (req) => req.agente.rol === 'Administrador';
const camposOcultos = (req) => (veComision(req) ? [] : req.agente.rol === 'superAdmin' ? ['porcentajeComision'] : ['porcentajeComision', 'correo']);

const buscarAgente = async (id) => (await db().select().from(agentes).where(eq(agentes.id, idValido(id))))[0];

async function validarEmpresa(id) {
  if (!id) throw errorHttp(400, 'La empresa seleccionada no existe.');
  const [empresa] = await db().select({ estatus: empresas.estatus }).from(empresas).where(eq(empresas.id, idValido(id, 'empresa')));
  if (!empresa) throw errorHttp(400, 'La empresa seleccionada no existe.');
  if (empresa.estatus !== 'Activo') throw errorHttp(400, 'La empresa seleccionada no está activa.');
}

const hayAdministrador = async (empresaId, excepto) => (await db().select({ id: agentes.id }).from(agentes)
  .where(and(eq(agentes.empresaId, empresaId), eq(agentes.rol, 'Administrador'), excepto ? ne(agentes.id, excepto) : undefined)).limit(1)).length > 0;

// GET /api/agentes?q=&estatus=Activo&rol=&orden=nombre&pagina=&porPagina=
router.get('/', async (req, res, next) => {
  try {
    const condiciones = [condicionEmpresa(req, agentes)];
    const busca = busqueda(req.query.q);
    // La búsqueda también cubre la columna Empresa (por su nombre).
    if (busca) condiciones.push(or(busca(agentes.nombre), busca(agentes.userId), busca(empresas.nombreEmpresa)));
    if (req.query.estatus) condiciones.push(eq(agentes.estatus, String(req.query.estatus)));
    // El superAdmin solo gestiona a los Administradores de cada empresa.
    if (req.agente.rol === 'superAdmin') condiciones.push(eq(agentes.rol, 'Administrador'));
    else if (req.query.rol) condiciones.push(eq(agentes.rol, String(req.query.rol)));
    const where = and(...condiciones);
    const orden = ordenDe(req, { nombre: [ascTexto(agentes.nombre)] }, [desc(agentes.createdAt)]);
    const ocultar = camposOcultos(req);

    res.json(await paginar(req, {
      consulta: async (limite, saltar) => {
        const filas = await db().select({ agente: agentes, nombreEmpresa: empresas.nombreEmpresa }).from(agentes)
          .leftJoin(empresas, eq(empresas.id, agentes.empresaId)).where(where)
          .orderBy(...orden, desc(agentes.id)).limit(limite).offset(saltar);
        return filas.map((f) => aApi(f.agente, { ocultar, empresa: f.agente.empresaId ? { _id: f.agente.empresaId, nombreEmpresa: f.nombreEmpresa } : undefined }));
      },
      contar: db().select({ total: count() }).from(agentes).leftJoin(empresas, eq(empresas.id, agentes.empresaId)).where(where),
    }));
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const [fila] = await db().select({ agente: agentes, nombreEmpresa: empresas.nombreEmpresa }).from(agentes)
      .leftJoin(empresas, eq(empresas.id, agentes.empresaId)).where(eq(agentes.id, idValido(req.params.id)));
    if (!fila) return res.status(404).json({ error: 'Agente no encontrado' });
    const agente = fila.agente;
    if (!perteneceAlAlcance(agente, req) || (req.agente.rol === 'superAdmin' && agente.rol === 'Agente')) {
      return res.status(403).json({ error: 'No tienes permiso para ver este agente.' });
    }
    res.json(aApi(agente, { ocultar: camposOcultos(req), empresa: agente.empresaId ? { _id: agente.empresaId, nombreEmpresa: fila.nombreEmpresa } : undefined }));
  } catch (err) {
    next(err);
  }
});

// Quién crea cada rol y de dónde sale la empresa (ver la versión de Mongo).
async function resolverEmpresaParaAlta(rol, empresaSolicitada, solicitante) {
  if (rol === 'Administrador') {
    if (solicitante.rol !== 'superAdmin') throw errorHttp(403, 'Solo un superAdmin puede crear administradores.');
    if (!empresaSolicitada) throw errorHttp(400, 'Debes seleccionar la empresa para el administrador.');
    await validarEmpresa(empresaSolicitada);
    if (await hayAdministrador(empresaSolicitada)) throw errorHttp(409, 'Ya existe un administrador para esta empresa.');
    return String(empresaSolicitada);
  }
  if (rol === 'Agente') {
    if (solicitante.rol !== 'Administrador') throw errorHttp(403, 'Solo un administrador puede crear agentes.');
    if (!solicitante.empresa) throw errorHttp(400, 'Tu sesión no tiene una empresa asociada.');
    return solicitante.empresa;
  }
  throw errorHttp(400, 'Rol inválido para dar de alta.');
}

router.post('/', async (req, res, next) => {
  try {
    const { rol, empresa } = req.body;
    const empresaFinal = await resolverEmpresaParaAlta(rol, empresa, req.agente);
    const datos = normalizar({
      nombre: req.body.nombre, userId: req.body.userId, rol, estatus: req.body.estatus ?? 'Activo',
      password: req.body.password, empresaId: empresaFinal, correo: req.body.correo ?? null,
      ...(veComision(req) && req.body.porcentajeComision !== undefined ? { porcentajeComision: req.body.porcentajeComision } : {}),
    });
    validarAgente(datos, { completo: true });
    const { password, ...columnas } = datos;

    const agente = await transaccion(async (tx) => {
      const [nuevo] = await tx.insert(agentes).values({
        ...columnas, porcentajeComision: Number(columnas.porcentajeComision ?? 0), passwordHash: await hashPassword(password),
      }).returning();
      await registrarEvento({
        entidad: 'Agente', entidadId: nuevo.id, empresa: empresaFinal, evento: 'alta',
        detalle: `${nuevo.nombre} (${nuevo.rol})`, usuario: usuarioDeLaSesion(req),
      }, tx);
      return nuevo;
    });
    res.status(201).json(aApi(agente));
  } catch (err) {
    next(err);
  }
});

async function tieneHistorial(idAgente) {
  const existe = async (tabla) => (await db().select({ id: tabla.id }).from(tabla).where(eq(tabla.agenteId, idAgente)).limit(1)).length > 0;
  return (await Promise.all([clientes, prospectos, reservaciones, pagos].map(existe))).some(Boolean);
}

router.put('/:id', async (req, res, next) => {
  try {
    const agente = await buscarAgente(req.params.id);
    if (!agente) return res.status(404).json({ error: 'Agente no encontrado' });
    if (!perteneceAlAlcance(agente, req)) {
      return res.status(403).json({ error: 'No tienes permiso para editar agentes de otra empresa.' });
    }

    const { nombre, userId, rol, estatus, password, empresa } = req.body;
    const esUnoMismo = agente.id === req.agente.id;
    if (esUnoMismo && estatus !== undefined && estatus !== 'Activo') {
      throw errorHttp(400, 'No puedes dar de baja tu propio usuario.');
    }

    const anterior = aApi(agente);
    const cambios = normalizar({
      ...(nombre !== undefined ? { nombre } : {}),
      ...(userId !== undefined ? { userId } : {}),
      ...(estatus !== undefined ? { estatus } : {}),
      // Correo en blanco = se quita.
      ...(req.body.correo !== undefined ? { correo: req.body.correo } : {}),
      // Solo el Administrador de la empresa fija el % que se le paga al agente.
      ...(req.body.porcentajeComision !== undefined && veComision(req) ? { porcentajeComision: req.body.porcentajeComision } : {}),
    });
    if (password) cambios.password = password;

    // Rol/empresa: solo el superAdmin, revalidando "un administrador por empresa".
    const cambiaRol = rol !== undefined && rol !== agente.rol;
    const cambiaEmpresa = empresa !== undefined && String(empresa ?? '') !== String(agente.empresaId || '');
    if (cambiaRol || cambiaEmpresa) {
      if (req.agente.rol !== 'superAdmin') throw errorHttp(403, 'Solo un superAdmin puede cambiar el rol o la empresa de un agente.');
      const rolDestino = rol !== undefined ? rol : agente.rol;
      const empresaDestino = empresa !== undefined ? empresa : agente.empresaId;
      if (rolDestino !== 'superAdmin') await validarEmpresa(empresaDestino);
      if (cambiaEmpresa && (await tieneHistorial(agente.id))) {
        throw errorHttp(409, 'Este agente ya tiene clientes, prospectos o ventas en su empresa; no se puede mover a otra. Desactívalo y crea un usuario nuevo.');
      }
      if (rolDestino === 'Administrador' && (await hayAdministrador(empresaDestino, agente.id))) {
        throw errorHttp(409, 'Ya existe un administrador para esta empresa.');
      }
      if (rol !== undefined) cambios.rol = rol;
      if (empresa !== undefined) cambios.empresaId = empresa ? String(empresa) : null;
    }

    validarAgente(cambios);
    const { password: nueva, ...columnas } = cambios;
    if (columnas.porcentajeComision !== undefined) columnas.porcentajeComision = Number(columnas.porcentajeComision);
    // Como Mongoose: solo se guarda lo que de verdad cambió (si nada cambió, updatedAt no se mueve).
    for (const clave of Object.keys(columnas)) if (columnas[clave] === (agente[clave] ?? null)) delete columnas[clave];
    // Cambiar la contraseña cierra las sesiones abiertas de ese usuario (si es la propia, la actual sigue).
    if (nueva) Object.assign(columnas, await columnasCambioPassword(nueva, esUnoMismo ? req.sid : null));

    const actualizado = await transaccion(async (tx) => {
      // updated_at lo actualiza el trigger de la tabla.
      const [fila] = Object.keys(columnas).length
        ? await tx.update(agentes).set(columnas).where(eq(agentes.id, agente.id)).returning()
        : [agente];
      await registrarCambios({
        entidad: 'Agente', entidadId: agente.id, empresa: fila.empresaId,
        anterior,
        nuevo: {
          nombre, userId, rol, estatus, empresa,
          ...(req.body.correo !== undefined ? { correo: fila.correo || '' } : {}),
          ...(veComision(req) ? { porcentajeComision: req.body.porcentajeComision } : {}),
        },
        usuario: usuarioDeLaSesion(req),
      }, tx);
      if (nueva) {
        await registrarEvento({ entidad: 'Agente', entidadId: agente.id, empresa: fila.empresaId, evento: 'cambio de contraseña', usuario: usuarioDeLaSesion(req) }, tx);
      }
      return fila;
    });
    res.json(aApi(actualizado));
  } catch (err) {
    next(err);
  }
});

// Baja lógica: nunca se borra el registro.
router.delete('/:id', async (req, res, next) => {
  try {
    const agente = await buscarAgente(req.params.id);
    if (!agente) return res.status(404).json({ error: 'Agente no encontrado' });
    if (!perteneceAlAlcance(agente, req) || (req.agente.rol === 'superAdmin' && agente.rol === 'Agente')) {
      return res.status(403).json({ error: 'No tienes permiso para dar de baja agentes de otra empresa.' });
    }
    if (agente.id === req.agente.id) throw errorHttp(400, 'No puedes dar de baja tu propio usuario.');
    if (agente.estatus === 'Baja') throw errorHttp(409, 'Este agente ya está dado de baja.');

    await transaccion(async (tx) => {
      await tx.update(agentes).set({ estatus: 'Baja' }).where(eq(agentes.id, agente.id));
      await registrarCambios({
        entidad: 'Agente', entidadId: agente.id, empresa: agente.empresaId,
        anterior: { estatus: agente.estatus }, nuevo: { estatus: 'Baja' }, usuario: usuarioDeLaSesion(req),
      }, tx);
    });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
