// /api/auth en Postgres. Mismo comportamiento que server/routes/auth.routes.js.
import crypto from 'node:crypto';
import { Router } from 'express';
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import { agentes, empresas, intentosLogin, recuperacionesPassword } from '../../../database/pg/esquema.js';
import { registrarEvento } from '../../../database/pg/bitacora.js';
import { compararPassword, validarAgente, columnasCambioPassword } from '../../../database/pg/modelos/agentes.js';
import { enviarCorreo, urlDeLaApp, correoRecuperarPassword, correoPasswordCambiada } from '../../utils/correo.js';
import { signToken, revokeToken, requireAuth, MINUTOS_INACTIVIDAD } from '../auth.js';
import { tokenDeLaPeticion } from '../../middleware/auth.js';
import { TEMA_PREDETERMINADO, normalizarTema } from '../../../database/catalogos/temas.js';

const router = Router();

// Límite de intentos fallidos (fuerza bruta), en una ventana de 15 minutos:
//  - por usuario + IP: 5 intentos; - por IP: 30 intentos con cualquier usuario.
const VENTANA_MS = 15 * 60 * 1000;
const LIMITES = { usuario: 5, ip: 30 };
const clavesDe = (userId, ip) => ({ usuario: `usuario:${userId}|${ip}`, ip: `ip:${ip}` });

// Suma un intento a la clave y devuelve el total. Si el registro anterior ya
// venció, empieza de nuevo (en Mongo el TTL lo habría borrado).
async function sumarIntento(clave) {
  const expiraEn = new Date(Date.now() + VENTANA_MS);
  const [fila] = await db().insert(intentosLogin).values({ clave, intentos: 1, expiraEn })
    .onConflictDoUpdate({
      target: intentosLogin.clave,
      set: {
        intentos: sql`case when ${intentosLogin.expiraEn} <= now() then 1 else ${intentosLogin.intentos} + 1 end`,
        expiraEn: sql`case when ${intentosLogin.expiraEn} <= now() then excluded.expira_en else ${intentosLogin.expiraEn} end`,
      },
    })
    .returning({ intentos: intentosLogin.intentos });
  return fila.intentos;
}

async function minutosDeBloqueo(claves) {
  const registros = await db().select().from(intentosLogin)
    .where(and(inArray(intentosLogin.clave, [claves.usuario, claves.ip]), gt(intentosLogin.expiraEn, new Date())));
  const bloqueado = registros.find((r) =>
    (r.clave === claves.usuario && r.intentos >= LIMITES.usuario) || (r.clave === claves.ip && r.intentos >= LIMITES.ip));
  return bloqueado ? Math.max(1, Math.ceil((bloqueado.expiraEn - Date.now()) / 60000)) : 0;
}

const agentePorUsuario = async (userId) => (await db().select().from(agentes).where(eq(agentes.userId, userId)))[0];
const estatusEmpresa = async (id) => (id ? (await db().select({ estatus: empresas.estatus, tema: empresas.tema }).from(empresas).where(eq(empresas.id, id)))[0] : undefined);

router.post('/login', async (req, res, next) => {
  try {
    const { userId, password } = req.body;
    if (typeof userId !== 'string' || typeof password !== 'string' || !userId || !password) {
      return res.status(400).json({ error: 'Usuario y contraseña son obligatorios' });
    }

    const usuario = userId.trim().toLowerCase();
    const claves = clavesDe(usuario, req.ip);
    const minutos = await minutosDeBloqueo(claves);
    if (minutos) {
      res.set('Retry-After', String(minutos * 60));
      return res.status(429).json({ error: `Demasiados intentos fallidos. Intenta de nuevo en ${minutos} minuto(s).` });
    }

    const agente = await agentePorUsuario(usuario);
    // Mismo mensaje si el usuario no existe o la contraseña es incorrecta.
    if (!agente || !(await compararPassword(password, agente.passwordHash))) {
      await Promise.all([sumarIntento(claves.usuario), sumarIntento(claves.ip)]);
      return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
    }
    if (agente.estatus !== 'Activo') {
      return res.status(403).json({ error: 'Este usuario está dado de baja. Contacta a un administrador.' });
    }
    // Tema de colores: el del grupo de su empresa; el superAdmin siempre ve Rutana.
    let tema = TEMA_PREDETERMINADO;
    if (agente.rol !== 'superAdmin') {
      const empresa = await estatusEmpresa(agente.empresaId);
      if (!empresa || empresa.estatus !== 'Activo') {
        return res.status(403).json({ error: 'La empresa de este usuario no está activa. Contacta al administrador de la plataforma.' });
      }
      tema = normalizarTema(empresa.tema);
    }

    await db().delete(intentosLogin).where(eq(intentosLogin.clave, claves.usuario));

    const token = signToken({ id: agente.id, userId: agente.userId, nombre: agente.nombre, rol: agente.rol, empresa: agente.empresaId });
    res.json({
      token,
      agente: {
        id: agente.id, nombre: agente.nombre, userId: agente.userId, rol: agente.rol,
        estatus: agente.estatus, empresa: agente.empresaId || null, tema,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/renovar', requireAuth, (req, res) => {
  res.json({ token: signToken(req.agente, req.sid || undefined), minutosInactividad: MINUTOS_INACTIVIDAD });
});

// ── Recuperar contraseña (ver la versión de Mongo para el flujo completo) ──
const MINUTOS_ENLACE = 30;
const LIMITES_OLVIDE = { usuario: 3, ip: 10 };
const RESPUESTA_OLVIDE = {
  mensaje: 'Si el usuario existe y tiene un correo registrado, te enviamos un enlace para restablecer tu contraseña. Revisa tu bandeja de entrada y la carpeta de spam.',
};
const hashDe = (token) => crypto.createHash('sha256').update(token).digest('hex');
const usuarioBitacora = (a) => ({ id: a.id, userId: a.userId, nombre: a.nombre });

async function excedeLimiteOlvide(usuario, ip) {
  const [porUsuario, porIp] = await Promise.all([sumarIntento(`olvide:usuario:${usuario}`), sumarIntento(`olvide:ip:${ip}`)]);
  return porUsuario > LIMITES_OLVIDE.usuario || porIp > LIMITES_OLVIDE.ip;
}

async function enlaceVigente(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const [enlace] = await db().select().from(recuperacionesPassword)
    .where(and(eq(recuperacionesPassword.tokenHash, hashDe(token)), isNull(recuperacionesPassword.usadoEn), gt(recuperacionesPassword.expiraEn, new Date())));
  if (!enlace) return null;
  const [agente] = await db().select().from(agentes).where(eq(agentes.id, enlace.agenteId));
  if (!agente || agente.estatus !== 'Activo') return null;
  return { enlace, agente };
}

router.post('/olvide', async (req, res, next) => {
  try {
    const { userId } = req.body;
    if (typeof userId !== 'string' || !userId.trim()) return res.status(400).json({ error: 'Escribe tu usuario.' });
    const usuario = userId.trim().toLowerCase().slice(0, 40);
    if (await excedeLimiteOlvide(usuario, req.ip)) {
      return res.status(429).json({ error: 'Ya pediste varios enlaces. Espera 15 minutos o revisa el último correo que te llegó.' });
    }

    const agente = await agentePorUsuario(usuario);
    if (!agente || agente.estatus !== 'Activo' || !agente.correo) return res.json(RESPUESTA_OLVIDE);
    if (agente.rol !== 'superAdmin') {
      const empresa = await estatusEmpresa(agente.empresaId);
      if (!empresa || empresa.estatus !== 'Activo') return res.json(RESPUESTA_OLVIDE);
    }

    const token = crypto.randomBytes(32).toString('base64url');
    // Solo el enlace más reciente sirve: los anteriores sin usar se invalidan.
    await transaccion(async (tx) => {
      await tx.update(recuperacionesPassword).set({ usadoEn: new Date() })
        .where(and(eq(recuperacionesPassword.agenteId, agente.id), isNull(recuperacionesPassword.usadoEn)));
      await tx.insert(recuperacionesPassword).values({
        agenteId: agente.id, tokenHash: hashDe(token), ip: req.ip,
        expiraEn: new Date(Date.now() + MINUTOS_ENLACE * 60 * 1000),
      });
    });

    const enlace = `${urlDeLaApp()}/restablecer?token=${token}`;
    try {
      await enviarCorreo({ para: agente.correo, ...correoRecuperarPassword({ nombre: agente.nombre, userId: agente.userId, enlace, minutos: MINUTOS_ENLACE }) });
    } catch (err) {
      console.error('No se pudo enviar el correo de recuperación:', err.message);
    }
    await registrarEvento({
      entidad: 'Agente', entidadId: agente.id, empresa: agente.empresaId, evento: 'solicitud de recuperación de contraseña',
      detalle: `enlace enviado a ${agente.correo}`, usuario: usuarioBitacora(agente),
    });
    res.json(RESPUESTA_OLVIDE);
  } catch (err) {
    next(err);
  }
});

router.post('/restablecer/validar', async (req, res, next) => {
  try {
    const vigente = await enlaceVigente(req.body.token);
    if (!vigente) return res.json({ valido: false });
    res.json({ valido: true, nombre: vigente.agente.nombre, userId: vigente.agente.userId });
  } catch (err) {
    next(err);
  }
});

router.post('/restablecer', async (req, res, next) => {
  try {
    const { token, password } = req.body;
    if (typeof password !== 'string' || !password) return res.status(400).json({ error: 'Escribe tu nueva contraseña.' });
    const vigente = await enlaceVigente(token);
    const invalido = { error: 'El enlace ya no es válido: venció o ya se usó. Pide uno nuevo.' };
    if (!vigente) return res.status(400).json(invalido);
    const { enlace, agente } = vigente;

    // Se valida la contraseña antes de gastar el enlace (si es débil, puede corregirla).
    validarAgente({ password });
    const columnas = await columnasCambioPassword(password); // sin sid: se cierran todas sus sesiones

    // Enlace usado + contraseña nueva, juntos o nada. Si llegan dos peticiones
    // con el mismo enlace, solo la primera encuentra usado_en vacío.
    const tomado = await transaccion(async (tx) => {
      const [usado] = await tx.update(recuperacionesPassword).set({ usadoEn: new Date() })
        .where(and(eq(recuperacionesPassword.id, enlace.id), isNull(recuperacionesPassword.usadoEn)))
        .returning({ id: recuperacionesPassword.id });
      if (!usado) return false;
      await tx.update(agentes).set(columnas).where(eq(agentes.id, agente.id));
      // Ya puede entrar aunque antes hubiera fallado varios intentos.
      await tx.delete(intentosLogin).where(sql`starts_with(${intentosLogin.clave}, ${`usuario:${agente.userId}|`})`);
      await registrarEvento({
        entidad: 'Agente', entidadId: agente.id, empresa: agente.empresaId, evento: 'cambio de contraseña',
        detalle: 'restablecida con el enlace enviado por correo', usuario: usuarioBitacora(agente),
      }, tx);
      return true;
    });
    if (!tomado) return res.status(400).json(invalido);

    if (agente.correo) {
      await enviarCorreo({ para: agente.correo, ...correoPasswordCambiada({ nombre: agente.nombre, userId: agente.userId, fecha: new Date() }) })
        .catch((err) => console.error('No se pudo enviar el aviso de cambio de contraseña:', err.message));
    }
    res.json({ mensaje: 'Tu contraseña se actualizó. Ya puedes iniciar sesión.', userId: agente.userId });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', async (req, res, next) => {
  try {
    const token = tokenDeLaPeticion(req);
    if (token) await revokeToken(token);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
