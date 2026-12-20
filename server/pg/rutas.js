// Rutas de la versión Postgres, por ruta de montaje. Las que aún no están aquí
// responden 501 cuando el servidor corre con BASE_DATOS=postgres (ver server/app.js).
import authRouter from './rutas/auth.routes.js';
import agentesRouter from './rutas/agentes.routes.js';
import empresasRouter from './rutas/empresas.routes.js';
import miAgenciaRouter from './rutas/miAgencia.routes.js';
import clientesRouter from './rutas/clientes.routes.js';
import prospectosRouter from './rutas/prospectos.routes.js';
import proveedoresRouter from './rutas/proveedores.routes.js';
import reservacionesRouter from './rutas/reservaciones.routes.js';
import fichaReservacionRouter from './rutas/fichaReservacion.routes.js';
import pagosRouter from './rutas/pagos.routes.js';
import pagosProveedorRouter from './rutas/pagosProveedor.routes.js';
import autorizacionesRouter from './rutas/autorizaciones.routes.js';
import pendientesRouter from './rutas/pendientes.routes.js';
import bitacoraRouter from './rutas/bitacora.routes.js';
import comisionesRouter from './rutas/comisiones.routes.js';
import dashboardRouter from './rutas/dashboard.routes.js';

export { authRouter };
export { requireAuth } from './auth.js';

export const routers = {
  agentes: agentesRouter,
  empresas: empresasRouter,
  miAgencia: miAgenciaRouter,
  clientes: clientesRouter,
  prospectos: prospectosRouter,
  proveedores: proveedoresRouter,
  reservaciones: reservacionesRouter,
  fichaReservacion: fichaReservacionRouter,
  pagos: pagosRouter,
  pagosProveedor: pagosProveedorRouter,
  autorizaciones: autorizacionesRouter,
  pendientes: pendientesRouter,
  bitacora: bitacoraRouter,
  comisiones: comisionesRouter,
  dashboard: dashboardRouter,
};

// Errores de Postgres -> respuestas HTTP (los equivalentes de los de Mongo).
// Drizzle envuelve el error del driver; el código SQLSTATE viene en `cause`.
const CAMPO_UNICO = {
  agentes_user_id_key: 'userId',
  clientes_correo_por_empresa: 'correo',
};
export function respuestaErrorPg(err) {
  const e = err?.cause?.code ? err.cause : err;
  if (typeof e?.code !== 'string' || !/^[0-9A-Z]{5}$/.test(e.code)) return null;
  switch (e.code) {
    case '23505': // único repetido (Mongo: 11000)
      return [409, `Ya existe un registro con ese ${CAMPO_UNICO[e.constraint_name] || 'valor'}.`];
    case '23503': // llave foránea: no existe o es de otra empresa
      return [400, 'El registro relacionado no existe o pertenece a otra empresa.'];
    case '23514': // CHECK
    case '23502': // NOT NULL
      return [400, 'Hay un dato inválido o incompleto.'];
    case '22P02': // texto que no es del tipo esperado (p.ej. un uuid mal formado)
    case '22007':
    case '22008':
      return [400, 'Valor inválido.'];
    default:
      return null;
  }
}
