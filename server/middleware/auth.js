import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { TokenRevocado, Agente, Empresa } from '../../database/index.js';

// En producción la clave es obligatoria: con la de desarrollo cualquiera podría
// firmar un token de superAdmin.
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('Falta la variable de entorno JWT_SECRET.');
}
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
// Cierre por inactividad: la app cierra la sesión a los 20 minutos sin uso
// (avisa 2 minutos antes). Mientras el usuario trabaja, la app pide un token
// nuevo (POST /api/auth/renovar) como máximo una vez por minuto, así que cada
// token vive 22 minutos: 20 de inactividad + margen. Si alguien se queda con la
// app abierta sin usarla (o copia el token), el servidor lo rechaza solo.
// MINUTOS_INACTIVIDAD en el entorno solo sirve para probar en local; en
// producción siempre son 20.
const minutosPrueba = process.env.NODE_ENV !== 'production' && Number(process.env.MINUTOS_INACTIVIDAD);
export const MINUTOS_INACTIVIDAD = minutosPrueba > 0 ? minutosPrueba : 20;
const JWT_EXPIRES_IN = `${MINUTOS_INACTIVIDAD + 2}m`;
export const VIDA_TOKEN_MS = (MINUTOS_INACTIVIDAD + 2) * 60 * 1000;

// Compartidos con la versión de Postgres (server/pg/auth.js).
export const tokenDeLaPeticion = (req) => {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : null;
};
// Devuelve el contenido del token, o null si es inválido o venció.
export function verificarToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
}

// sid = identificador de la sesión: se conserva en cada renovación, así al
// cerrar sesión se invalidan también los tokens anteriores de esa misma sesión.
export function signToken(agente, sid = crypto.randomUUID()) {
  return jwt.sign(
    {
      id: agente._id ?? agente.id,
      userId: agente.userId,
      nombre: agente.nombre,
      rol: agente.rol,
      // Solo Administrador/Agente tienen empresa; superAdmin no.
      empresa: agente.empresa || null,
      sid,
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );
}

const claveSesion = (sid) => `sid:${sid}`;

// Marca un token como inválido antes de su expiración natural (logout real).
// Se guarda el token junto con su fecha de expiración original para poder
// limpiarlo automáticamente vía TTL index una vez que hubiera expirado igual.
// Si el token trae sid, se revoca la sesión completa: ningún token renovado de
// ella vive más de VIDA_TOKEN_MS a partir de ahora.
export async function revokeToken(token) {
  const decoded = jwt.decode(token);
  if (!decoded?.exp) return;
  const expiraEn = new Date(decoded.exp * 1000);
  await TokenRevocado.updateOne({ token }, { token, expiraEn }, { upsert: true });
  if (decoded.sid) {
    const clave = claveSesion(decoded.sid);
    await TokenRevocado.updateOne({ token: clave },
      { token: clave, expiraEn: new Date(Date.now() + VIDA_TOKEN_MS + 60 * 1000) }, { upsert: true });
  }
}

export async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'No autenticado' });

  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Sesión inválida o expirada' });
  }

  try {
    // El rol, la empresa y el estatus se leen de la base en cada petición, no
    // del token: si un agente se desactiva, cambia de empresa o la empresa se
    // da de baja, el cambio aplica de inmediato (no hasta que el token expire).
    const [revocado, agente] = await Promise.all([
      TokenRevocado.exists({ token: { $in: payload.sid ? [token, claveSesion(payload.sid)] : [token] } }),
      Agente.findById(payload.id).select('nombre userId rol empresa estatus +passwordCambiadoEn +sesionCambioPassword').lean(),
    ]);
    if (revocado) return res.status(401).json({ error: 'Sesión cerrada' });
    // Tokens emitidos antes de un cambio de contraseña dejan de servir (salvo
    // los de la sesión que hizo el cambio). iat va en segundos.
    if (agente?.passwordCambiadoEn && payload.iat * 1000 < Math.floor(agente.passwordCambiadoEn.getTime() / 1000) * 1000
      && !(payload.sid && payload.sid === agente.sesionCambioPassword)) {
      return res.status(401).json({ error: 'Tu contraseña cambió. Inicia sesión de nuevo.' });
    }
    if (!agente || agente.estatus !== 'Activo') {
      return res.status(401).json({ error: 'Tu usuario está dado de baja. Contacta a un administrador.' });
    }
    if (agente.rol !== 'superAdmin') {
      const empresa = agente.empresa && (await Empresa.findById(agente.empresa).select('estatus').lean());
      if (!empresa || empresa.estatus !== 'Activo') {
        return res.status(401).json({ error: 'La empresa de este usuario no está activa.' });
      }
    }

    req.agente = {
      id: String(agente._id),
      userId: agente.userId,
      nombre: agente.nombre,
      rol: agente.rol,
      empresa: agente.empresa ? String(agente.empresa) : null,
    };
    req.token = token;
    req.sid = payload.sid || null;
    next();
  } catch (err) {
    next(err);
  }
}
