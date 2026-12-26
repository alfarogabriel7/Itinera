import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { connectDB } from '../database/index.js';
import clientesRouter from './routes/clientes.routes.js';
import proveedoresRouter from './routes/proveedores.routes.js';
import reservacionesRouter from './routes/reservaciones.routes.js';
import pagosRouter from './routes/pagos.routes.js';
import agentesRouter from './routes/agentes.routes.js';
import empresasRouter from './routes/empresas.routes.js';
import prospectosRouter from './routes/prospectos.routes.js';
import bitacoraRouter from './routes/bitacora.routes.js';
import dashboardRouter from './routes/dashboard.routes.js';
import pagosProveedorRouter from './routes/pagosProveedor.routes.js';
import pendientesRouter from './routes/pendientes.routes.js';
import comisionesRouter from './routes/comisiones.routes.js';
import fichaReservacionRouter from './routes/fichaReservacion.routes.js';
import miAgenciaRouter from './routes/miAgencia.routes.js';
import autorizacionesRouter from './routes/autorizaciones.routes.js';
import authRouter from './routes/auth.routes.js';
import { requireAuth } from './middleware/auth.js';
import * as pg from './pg/rutas.js';

// Migración a Postgres (docs/migracion-postgres.md): con BASE_DATOS=postgres el
// servidor usa las rutas de server/pg/. Las que aún no se migran responden 501
// (nunca se mezcla una base con la otra).
const usarPostgres = process.env.BASE_DATOS === 'postgres';

// La app de Express sin arrancar servidor ni conexión: la usan tanto
// server/index.js (local, `npm run server`) como api/index.js (función de Vercel).
const app = express();
const enProduccion = process.env.NODE_ENV === 'production';

app.disable('x-powered-by');
// Detrás del proxy de Vercel la IP real del cliente viene en X-Forwarded-For
// (la usa el límite de intentos de inicio de sesión).
app.set('trust proxy', process.env.VERCEL ? 1 : process.env.TRUST_PROXY === '1' ? 1 : false);

// CORS: con frontend y API en el mismo dominio (el caso de Vercel) no hace falta.
// Si el frontend vive en otro dominio, se listan en CORS_ORIGENES (separados por coma).
// En desarrollo se permite localhost.
const origenes = (process.env.CORS_ORIGENES || '').split(',').map((o) => o.trim()).filter(Boolean);
if (origenes.length) {
  app.use(cors({ origin: origenes }));
} else if (!enProduccion) {
  app.use(cors({ origin: [/^http:\/\/localhost:\d+$/, /^http:\/\/127\.0\.0\.1:\d+$/] }));
}

// Cabeceras de seguridad para todas las respuestas de la API.
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    // Datos de negocio: que ningún proxy ni el navegador los guarde en caché.
    'Cache-Control': 'no-store',
  });
  if (enProduccion) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (req, res) => res.json({ ok: true, ...(usarPostgres ? { base: 'postgres' } : {}) }));

// Conexión bajo demanda: en serverless la primera petición de cada instancia
// abre la conexión y las siguientes la reutilizan (ver database/connection.js).
// En Postgres la conexión se abre sola en la primera consulta.
if (!usarPostgres) {
  app.use('/api', (req, res, next) => {
    connectDB().then(() => next(), next);
  });
}

// /api/auth (login) es público; todo lo demás bajo /api requiere sesión.
app.use('/api/auth', usarPostgres ? pg.authRouter : authRouter);
app.use('/api', usarPostgres ? pg.requireAuth : requireAuth);

// [ruta, versión Mongo, nombre en server/pg/rutas.js]
const RUTAS = [
  ['/api/clientes', clientesRouter, 'clientes'],
  ['/api/proveedores', proveedoresRouter, 'proveedores'],
  ['/api/reservaciones', reservacionesRouter, 'reservaciones'],
  ['/api/reservaciones', fichaReservacionRouter, 'fichaReservacion'], // ficha: /:id/ficha, peticiones, documentos, notas
  ['/api/pagos', pagosRouter, 'pagos'],
  ['/api/pagos-proveedor', pagosProveedorRouter, 'pagosProveedor'],
  ['/api/agentes', agentesRouter, 'agentes'],
  ['/api/empresas', empresasRouter, 'empresas'],
  ['/api/prospectos', prospectosRouter, 'prospectos'],
  ['/api/bitacora', bitacoraRouter, 'bitacora'],
  ['/api/dashboard', dashboardRouter, 'dashboard'],
  ['/api/pendientes', pendientesRouter, 'pendientes'],
  ['/api/comisiones', comisionesRouter, 'comisiones'], // pago de comisiones a agentes (solo Administrador)
  ['/api/mi-agencia', miAgenciaRouter, 'miAgencia'], // datos, logo y parámetros de la empresa (solo Administrador)
  ['/api/autorizaciones', autorizacionesRouter, 'autorizaciones'], // pagos por autorizar (solo Administrador)
];
const noMigrada = (req, res) => res.status(501).json({ error: `Esta sección aún no está migrada a Postgres (${req.baseUrl}).` });
for (const [ruta, routerMongo, nombre] of RUTAS) {
  app.use(ruta, usarPostgres ? pg.routers[nombre] ?? noMigrada : routerMongo);
}

app.use((req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

app.use((err, req, res, next) => {
  const errorPg = pg.respuestaErrorPg(err);
  if (errorPg) {
    if (errorPg[0] >= 500) console.error(err);
    return res.status(errorPg[0]).json({ error: errorPg[1] });
  }
  if (err.name === 'ValidationError') {
    const mensajes = Object.values(err.errors).map((e) => e.message);
    return res.status(400).json({ error: mensajes.join(' ') });
  }
  // Alguien guardó el mismo registro mientras se editaba (optimisticConcurrency).
  if (err.name === 'VersionError') {
    return res.status(409).json({ error: 'El registro cambió mientras lo editabas (otro usuario registró un movimiento). Recarga e intenta de nuevo.' });
  }
  // Id mal formado (p.ej. /api/clientes/abc): es un error del cliente, no del servidor.
  if (err.name === 'CastError') {
    return res.status(400).json({ error: `Valor inválido para ${err.path}.` });
  }
  if (err.code === 11000) {
    // En índices compuestos (empresa + campo) el campo relevante no es la empresa.
    const campos = Object.keys(err.keyPattern || {}).filter((c) => c !== 'empresa');
    return res.status(409).json({ error: `Ya existe un registro con ese ${campos[0] || 'valor'}.` });
  }
  const status = err.status || err.statusCode || 500;
  // Los 4xx son errores esperados de validación/permisos; solo los 5xx van al log.
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Error interno del servidor' : err.message });
});

export default app;
