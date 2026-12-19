// requireAuth y revokeToken en Postgres. Mismas reglas que server/middleware/auth.js;
// la firma y verificación del JWT se comparten con esa versión.
import jwt from 'jsonwebtoken';
import { and, eq, gt, inArray } from 'drizzle-orm';
import { db } from '../../database/pg/conexion.js';
import { agentes, empresas, tokensRevocados } from '../../database/pg/esquema.js';
import { esUuid } from '../../database/pg/ids.js';
import { tokenDeLaPeticion, verificarToken, VIDA_TOKEN_MS } from '../middleware/auth.js';

export { signToken, MINUTOS_INACTIVIDAD } from '../middleware/auth.js';

const claveSesion = (sid) => `sid:${sid}`;

// Logout: el token (y su sesión completa, si trae sid) deja de servir desde ya.
export async function revokeToken(token) {
  const decoded = jwt.decode(token);
  if (!decoded?.exp) return;
  const filas = [{ token, expiraEn: new Date(decoded.exp * 1000) }];
  if (decoded.sid) filas.push({ token: claveSesion(decoded.sid), expiraEn: new Date(Date.now() + VIDA_TOKEN_MS + 60 * 1000) });
  for (const fila of filas) {
    await db().insert(tokensRevocados).values(fila)
      .onConflictDoUpdate({ target: tokensRevocados.token, set: { expiraEn: fila.expiraEn } });
  }
}

export async function requireAuth(req, res, next) {
  const token = tokenDeLaPeticion(req);
  if (!token) return res.status(401).json({ error: 'No autenticado' });
  const payload = verificarToken(token);
  // Tokens emitidos por la versión de Mongo (id de 24 hex) no sirven aquí.
  if (!payload || !esUuid(String(payload.id))) return res.status(401).json({ error: 'Sesión inválida o expirada' });

  try {
    // Rol, empresa y estatus se leen de la base en cada petición (no del token):
    // una baja o un cambio aplica de inmediato.
    const [revocado, [agente]] = await Promise.all([
      db().select({ token: tokensRevocados.token }).from(tokensRevocados)
        .where(and(inArray(tokensRevocados.token, payload.sid ? [token, claveSesion(payload.sid)] : [token]), gt(tokensRevocados.expiraEn, new Date())))
        .limit(1),
      db().select({
        id: agentes.id, nombre: agentes.nombre, userId: agentes.userId, rol: agentes.rol, empresaId: agentes.empresaId,
        estatus: agentes.estatus, passwordCambiadoEn: agentes.passwordCambiadoEn, sesionCambioPassword: agentes.sesionCambioPassword,
        empresaEstatus: empresas.estatus,
      }).from(agentes).leftJoin(empresas, eq(empresas.id, agentes.empresaId)).where(eq(agentes.id, payload.id)),
    ]);
    if (revocado.length) return res.status(401).json({ error: 'Sesión cerrada' });
    // Tokens emitidos antes de un cambio de contraseña dejan de servir (salvo
    // los de la sesión que hizo el cambio). iat va en segundos.
    if (agente?.passwordCambiadoEn && payload.iat * 1000 < Math.floor(agente.passwordCambiadoEn.getTime() / 1000) * 1000
      && !(payload.sid && payload.sid === agente.sesionCambioPassword)) {
      return res.status(401).json({ error: 'Tu contraseña cambió. Inicia sesión de nuevo.' });
    }
    if (!agente || agente.estatus !== 'Activo') {
      return res.status(401).json({ error: 'Tu usuario está dado de baja. Contacta a un administrador.' });
    }
    if (agente.rol !== 'superAdmin' && agente.empresaEstatus !== 'Activo') {
      return res.status(401).json({ error: 'La empresa de este usuario no está activa.' });
    }

    req.agente = { id: agente.id, userId: agente.userId, nombre: agente.nombre, rol: agente.rol, empresa: agente.empresaId };
    req.token = token;
    req.sid = payload.sid || null;
    next();
  } catch (err) {
    next(err);
  }
}
