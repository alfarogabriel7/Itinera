// /api/empresas en Postgres. Mismo comportamiento que server/routes/empresas.routes.js.
// El archivo del logo vive en Storage (ver server/pg/logo.js).
import { Router } from 'express';
import { and, eq, or, desc } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import { empresas, agentes, clientes, proveedores, prospectos, reservaciones } from '../../../database/pg/esquema.js';
import { registrarCambios, registrarEvento } from '../../../database/pg/bitacora.js';
import { normalizar, validarEmpresa, aApi } from '../../../database/pg/modelos/empresas.js';
import { normalizarTema } from '../../../database/catalogos/temas.js';
import { soloCampos, usuarioDeLaSesion, idValido, idDe, busqueda, ordenDe, paginar, ascTexto, count } from '../tenant.js';
import { LIMITE_LOGO, MSG_LIMITE_LOGO, tipoDeLogo, guardarLogo, quitarLogo, enviarLogo } from '../logo.js';
import { leerArchivo } from '../../utils/archivos.js';
import { borrarSinFallar } from '../../../database/pg/almacen.js';

const CAMPOS = ['nombreEmpresa', 'correo', 'nombreTitular', 'codigoPostal', 'direccion', 'colonia', 'telefonoPrincipal', 'telefonoSecundario', 'rfc', 'ciudad', 'estado', 'pais', 'estatus', 'tema'];

const router = Router();

// El logo sí lo pueden leer los usuarios de la propia empresa (se imprime en
// sus recibos); por eso esta ruta va antes del candado de superAdmin.
router.get('/:id/logo', async (req, res, next) => {
  try {
    if (req.agente.rol !== 'superAdmin' && idDe(req.agente.empresa) !== req.params.id) {
      return res.status(403).json({ error: 'No tienes permiso para ver el logo de esta empresa.' });
    }
    await enviarLogo(res, await buscarEmpresa(req.params.id));
  } catch (err) {
    next(err);
  }
});

// El módulo de Empresas solo lo administra el superAdmin.
router.use((req, res, next) => {
  if (req.agente?.rol !== 'superAdmin') {
    return res.status(403).json({ error: 'Solo un superAdmin puede administrar empresas.' });
  }
  next();
});

const buscarEmpresa = async (id) => (await db().select().from(empresas).where(eq(empresas.id, idValido(id))))[0];
const existe = async (tabla, condicion) => (await db().select({ id: tabla.id }).from(tabla).where(condicion).limit(1)).length > 0;

router.get('/', async (req, res, next) => {
  try {
    const condiciones = [];
    const busca = busqueda(req.query.q);
    if (busca) condiciones.push(or(busca(empresas.nombreEmpresa), busca(empresas.rfc), busca(empresas.correo)));
    if (req.query.estatus) condiciones.push(eq(empresas.estatus, String(req.query.estatus)));
    const where = condiciones.length ? and(...condiciones) : undefined;
    const orden = ordenDe(req, { nombre: [ascTexto(empresas.nombreEmpresa)] }, [desc(empresas.createdAt)]);
    res.json(await paginar(req, {
      consulta: async (limite, saltar) => (await db().select().from(empresas).where(where)
        .orderBy(...orden, desc(empresas.id)).limit(limite).offset(saltar)).map((f) => aApi(f)),
      contar: db().select({ total: count() }).from(empresas).where(where),
    }));
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const empresa = await buscarEmpresa(req.params.id);
    if (!empresa) return res.status(404).json({ error: 'Empresa no encontrada' });
    res.json(aApi(empresa));
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const datos = normalizar(soloCampos(req.body, CAMPOS));
    datos.pais ??= 'México';
    datos.estatus ??= 'Activo';
    datos.tema = normalizarTema(datos.tema); // sin tema -> el predeterminado
    validarEmpresa(datos, { completo: true });
    const empresa = await transaccion(async (tx) => {
      const [nueva] = await tx.insert(empresas).values(datos).returning();
      await registrarEvento({
        entidad: 'Empresa', entidadId: nueva.id, empresa: nueva.id, evento: 'alta',
        detalle: nueva.nombreEmpresa, usuario: usuarioDeLaSesion(req),
      }, tx);
      return nueva;
    });
    res.status(201).json(aApi(empresa));
  } catch (err) {
    next(err);
  }
});

router.put('/:id', async (req, res, next) => {
  try {
    const cuerpo = soloCampos(req.body, CAMPOS);
    const anterior = await buscarEmpresa(req.params.id);
    if (!anterior) return res.status(404).json({ error: 'Empresa no encontrada' });

    // No se puede dar de baja una empresa que todavía tiene agentes activos.
    if (cuerpo.estatus === 'Baja' && anterior.estatus !== 'Baja'
      && (await existe(agentes, and(eq(agentes.empresaId, anterior.id), eq(agentes.estatus, 'Activo'))))) {
      return res.status(409).json({ error: 'No se puede dar de baja: la empresa tiene agentes con estatus Activo.' });
    }

    // Texto en blanco = se quita (los obligatorios los rechaza la validación).
    const cambios = normalizar(cuerpo);
    validarEmpresa(cambios);

    const empresa = await transaccion(async (tx) => {
      const [actualizada] = Object.keys(cambios).length
        ? await tx.update(empresas).set(cambios).where(eq(empresas.id, anterior.id)).returning()
        : [anterior];
      await registrarCambios({
        entidad: 'Empresa', entidadId: anterior.id, empresa: anterior.id,
        anterior: aApi(anterior), nuevo: cuerpo, usuario: usuarioDeLaSesion(req),
      }, tx);
      return actualizada;
    });
    res.json(aApi(empresa));
  } catch (err) {
    next(err);
  }
});

// PUT /api/empresas/:id/logo — el cuerpo es la imagen tal cual (PNG, JPG o WEBP).
router.put('/:id/logo', leerArchivo(LIMITE_LOGO, MSG_LIMITE_LOGO), async (req, res, next) => {
  try {
    const tipo = tipoDeLogo(req.body);
    const empresa = await buscarEmpresa(req.params.id);
    if (!empresa) return res.status(404).json({ error: 'Empresa no encontrada' });
    res.json(await guardarLogo(req, empresa, req.body, tipo));
  } catch (err) {
    next(err);
  }
});

router.delete('/:id/logo', async (req, res, next) => {
  try {
    const empresa = await buscarEmpresa(req.params.id);
    if (!empresa) return res.status(404).json({ error: 'Empresa no encontrada' });
    await quitarLogo(req, empresa);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// Solo se puede borrar una empresa vacía (dada de alta por error); si ya tiene
// usuarios o datos, se da de baja.
router.delete('/:id', async (req, res, next) => {
  try {
    const empresa = await buscarEmpresa(req.params.id);
    if (!empresa) return res.status(404).json({ error: 'Empresa no encontrada' });
    const conDatos = await Promise.all(
      [agentes, clientes, proveedores, prospectos, reservaciones].map((t) => existe(t, eq(t.empresaId, empresa.id)))
    );
    if (conDatos.some(Boolean)) {
      return res.status(409).json({ error: 'La empresa ya tiene usuarios o información registrada; no se puede eliminar. Dala de baja.' });
    }
    await db().delete(empresas).where(eq(empresas.id, empresa.id));
    // Su logo ya no lo usa nadie.
    if (empresa.logoRuta) await borrarSinFallar(empresa.logoRuta);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
