// /api/mi-agencia en Postgres. Mismo comportamiento que server/routes/miAgencia.routes.js.
// El archivo del logo vive en Storage (ver server/pg/logo.js).
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import { empresas } from '../../../database/pg/esquema.js';
import { registrarCambios } from '../../../database/pg/bitacora.js';
import { normalizar, validarEmpresa, aApi, configuracionDe } from '../../../database/pg/modelos/empresas.js';
import { soloCampos, usuarioDeLaSesion } from '../tenant.js';
import { LIMITE_LOGO, MSG_LIMITE_LOGO, tipoDeLogo, guardarLogo, quitarLogo } from '../logo.js';
import { leerArchivo } from '../../utils/archivos.js';

const router = Router();

router.use((req, res, next) => {
  if (req.agente?.rol !== 'Administrador' || !req.agente.empresa) {
    return res.status(403).json({ error: 'Solo el Administrador de la empresa puede editar los datos de la agencia.' });
  }
  next();
});

const CAMPOS = ['nombreEmpresa', 'correo', 'telefonoPrincipal', 'telefonoSecundario', 'codigoPostal', 'direccion', 'colonia', 'ciudad', 'estado', 'pais'];
const PARAMETROS = ['autorizarPagosClientes', 'autorizarPagosProveedores'];

const deLaSesion = async (req) => (await db().select().from(empresas).where(eq(empresas.id, req.agente.empresa)))[0];

// Lo que ve el Administrador: datos de contacto, RFC, parámetros y datos del logo.
function seleccion(fila) {
  const completa = aApi(fila);
  return { _id: completa._id, ...soloCampos(completa, [...CAMPOS, 'rfc', 'configuracion', 'logo']) };
}

router.get('/', async (req, res, next) => {
  try {
    const empresa = await deLaSesion(req);
    if (!empresa) return res.status(404).json({ error: 'Empresa no encontrada' });
    res.json(seleccion(empresa));
  } catch (err) {
    next(err);
  }
});

// PUT /api/mi-agencia — datos de contacto. Un campo en blanco se borra (los
// obligatorios los rechaza la validación).
router.put('/', async (req, res, next) => {
  try {
    const empresa = await deLaSesion(req);
    if (!empresa) return res.status(404).json({ error: 'Empresa no encontrada' });
    const anterior = aApi(empresa);
    const cambios = normalizar(soloCampos(req.body, CAMPOS));
    // Como el save() de Mongoose: se valida la empresa completa como quedaría.
    validarEmpresa({ ...anterior, ...cambios }, { completo: true });

    const actualizada = await transaccion(async (tx) => {
      const [fila] = Object.keys(cambios).length
        ? await tx.update(empresas).set(cambios).where(eq(empresas.id, empresa.id)).returning()
        : [empresa];
      await registrarCambios({
        entidad: 'Empresa', entidadId: empresa.id, empresa: empresa.id,
        anterior, nuevo: soloCampos(aApi(fila), CAMPOS), usuario: usuarioDeLaSesion(req),
      }, tx);
      return fila;
    });
    res.json(seleccion(actualizada));
  } catch (err) {
    next(err);
  }
});

// PUT /api/mi-agencia/configuracion { autorizarPagosClientes, autorizarPagosProveedores }
router.put('/configuracion', async (req, res, next) => {
  try {
    const empresa = await deLaSesion(req);
    if (!empresa) return res.status(404).json({ error: 'Empresa no encontrada' });
    const anterior = configuracionDe(empresa);
    const cambios = {};
    for (const p of PARAMETROS) if (typeof req.body?.[p] === 'boolean' && req.body[p] !== empresa[p]) cambios[p] = req.body[p];

    const fila = await transaccion(async (tx) => {
      const [actualizada] = Object.keys(cambios).length
        ? await tx.update(empresas).set(cambios).where(eq(empresas.id, empresa.id)).returning()
        : [empresa];
      await registrarCambios({
        entidad: 'Empresa', entidadId: empresa.id, empresa: empresa.id,
        anterior, nuevo: configuracionDe(actualizada), usuario: usuarioDeLaSesion(req),
      }, tx);
      return actualizada;
    });
    res.json({ configuracion: configuracionDe(fila) });
  } catch (err) {
    next(err);
  }
});

// PUT /api/mi-agencia/logo — el cuerpo es la imagen (PNG, JPG o WEBP; no SVG).
router.put('/logo', leerArchivo(LIMITE_LOGO, MSG_LIMITE_LOGO), async (req, res, next) => {
  try {
    const tipo = tipoDeLogo(req.body);
    const empresa = await deLaSesion(req);
    if (!empresa) return res.status(404).json({ error: 'Empresa no encontrada' });
    res.json(await guardarLogo(req, empresa, req.body, tipo));
  } catch (err) {
    next(err);
  }
});

router.delete('/logo', async (req, res, next) => {
  try {
    const empresa = await deLaSesion(req);
    if (!empresa) return res.status(404).json({ error: 'Empresa no encontrada' });
    await quitarLogo(req, empresa);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
