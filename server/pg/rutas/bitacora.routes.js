// /api/bitacora en Postgres. Mismo comportamiento que server/routes/bitacora.routes.js.
import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../../database/pg/conexion.js';
import { bitacora } from '../../../database/pg/esquema.js';
import { textoBitacora } from '../../../database/pg/bitacora.js';
import { esUuid } from '../../../database/pg/ids.js';
import { condicionEmpresa, errorHttp, paginar, count } from '../tenant.js';

const router = Router();

const sinNulos = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));
const aApi = (b) => sinNulos({
  _id: b.id,
  entidad: b.entidad,
  entidadId: b.entidadId,
  empresa: b.empresaId,
  campo: b.campo,
  valorAnterior: textoBitacora(b.valorAnterior),
  valorNuevo: textoBitacora(b.valorNuevo),
  usuario: b.usuario,
  fecha: b.fecha,
});

// GET /api/bitacora?entidad=Cliente&entidadId=...&pagina=&porPagina=
// Historial de cambios. Es información de auditoría: la consulta el
// Administrador (solo de su empresa) o el superAdmin; un Agente no.
// El filtro de empresa se agrega siempre, sin importar lo que pida el query string.
router.get('/', async (req, res, next) => {
  try {
    if (req.agente.rol === 'Agente') {
      throw errorHttp(403, 'Solo el Administrador puede consultar la bitácora.');
    }
    const { entidad, entidadId } = req.query;
    const condiciones = [condicionEmpresa(req, bitacora)];
    if (entidad) condiciones.push(eq(bitacora.entidad, String(entidad)));
    if (entidadId) {
      if (!esUuid(String(entidadId))) throw errorHttp(400, 'entidadId inválido.');
      condiciones.push(eq(bitacora.entidadId, String(entidadId)));
    }
    const where = and(...condiciones);
    res.json(await paginar(req, {
      // El id es consecutivo: desempata como el _id de Mongo (lo más reciente primero).
      consulta: async (limite, saltar) => (await db().select().from(bitacora).where(where)
        .orderBy(desc(bitacora.fecha), desc(bitacora.id)).limit(limite).offset(saltar)).map(aApi),
      contar: db().select({ total: count() }).from(bitacora).where(where),
    }));
  } catch (err) {
    next(err);
  }
});

export default router;
