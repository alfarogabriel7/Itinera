import crypto from 'node:crypto';
import { Router } from 'express';
import { Agente, Empresa, IntentoLogin, RecuperacionPassword, registrarEvento } from '../../database/index.js';
import { enviarCorreo, urlDeLaApp, correoRecuperarPassword, correoPasswordCambiada } from '../utils/correo.js';
import { signToken, revokeToken, requireAuth, MINUTOS_INACTIVIDAD } from '../middleware/auth.js';
import { TEMA_PREDETERMINADO, normalizarTema } from '../../database/catalogos/temas.js';

const router = Router();

// Límite de intentos fallidos (fuerza bruta), en una ventana de 15 minutos:
//  - por usuario + IP: 5 intentos (frena adivinar la contraseña de una cuenta
//    sin bloquear a ese usuario desde otros equipos);
//  - por IP: 30 intentos con cualquier usuario (frena probar muchas cuentas).
const VENTANA_MS = 15 * 60 * 1000;
const LIMITES = { usuario: 5, ip: 30 };

const clavesDe = (userId, ip) => ({ usuario: `usuario:${userId}|${ip}`, ip: `ip:${ip}` });

async function minutosDeBloqueo(claves) {
  const registros = await IntentoLogin.find({ clave: { $in: [claves.usuario, claves.ip] } }).lean();
  const bloqueado = registros.find((r) =>
    (r.clave === claves.usuario && r.intentos >= LIMITES.usuario) || (r.clave === claves.ip && r.intentos >= LIMITES.ip));
  return bloqueado ? Math.max(1, Math.ceil((bloqueado.expiraEn - Date.now()) / 60000)) : 0;
}

async function registrarFallo(claves) {
  const expiraEn = new Date(Date.now() + VENTANA_MS);
  await Promise.all([claves.usuario, claves.ip].map((clave) =>
    IntentoLogin.updateOne({ clave }, { $inc: { intentos: 1 }, $setOnInsert: { expiraEn } }, { upsert: true })));
}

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

    const agente = await Agente.findOne({ userId: usuario }).select('+password');

    // Mismo mensaje genérico si el usuario no existe o si la contraseña es incorrecta,
    // para no revelar cuáles usuarios existen en el sistema.
    if (!agente || !(await agente.compararPassword(password))) {
      await registrarFallo(claves);
      return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
    }

    if (agente.estatus !== 'Activo') {
      return res.status(403).json({ error: 'Este usuario está dado de baja. Contacta a un administrador.' });
    }
    // Tema de colores de la app: el del grupo de su empresa. El superAdmin no
    // pertenece a ninguna empresa y siempre ve Rutana.
    let tema = TEMA_PREDETERMINADO;
    if (agente.rol !== 'superAdmin') {
      const empresa = await Empresa.findById(agente.empresa).select('estatus tema');
      if (!empresa || empresa.estatus !== 'Activo') {
        return res.status(403).json({ error: 'La empresa de este usuario no está activa. Contacta al administrador de la plataforma.' });
      }
      tema = normalizarTema(empresa.tema);
    }

    // Inicio de sesión correcto: se limpian los intentos de este usuario en este equipo.
    await IntentoLogin.deleteOne({ clave: claves.usuario });

    const token = signToken(agente);
    res.json({
      token,
      agente: {
        id: agente._id,
        nombre: agente.nombre,
        userId: agente.userId,
        rol: agente.rol,
        estatus: agente.estatus,
        empresa: agente.empresa || null,
        tema,
      },
    });
  } catch (err) {
    next(err);
  }
});

// La app lo llama mientras el usuario está activo (máximo una vez por minuto)
// y al presionar "Seguir conectado" en el aviso de inactividad. Devuelve un
// token nuevo de la misma sesión (mismo sid) con otros 22 minutos de vida.
// requireAuth ya validó que el token, el usuario y la empresa sigan vigentes.
router.post('/renovar', requireAuth, (req, res) => {
  res.json({ token: signToken(req.agente, req.sid || undefined), minutosInactividad: MINUTOS_INACTIVIDAD });
});

// ── Recuperar contraseña ─────────────────────────────────────────────────────
// 1. POST /olvide { userId }: si el usuario existe, está activo y tiene correo,
//    se le envía un enlace de un solo uso que vence en 30 minutos. La respuesta
//    es siempre la misma, exista o no, para no revelar qué usuarios hay.
// 2. POST /restablecer/validar { token }: la pantalla del enlace revisa si sigue vigente.
// 3. POST /restablecer { token, password }: guarda la nueva contraseña, invalida
//    el enlace y cierra todas las sesiones abiertas de ese usuario.
const MINUTOS_ENLACE = 30;
const LIMITES_OLVIDE = { usuario: 3, ip: 10 }; // solicitudes por ventana de 15 minutos
const RESPUESTA_OLVIDE = {
  mensaje: 'Si el usuario existe y tiene un correo registrado, te enviamos un enlace para restablecer tu contraseña. Revisa tu bandeja de entrada y la carpeta de spam.',
};

const hashDe = (token) => crypto.createHash('sha256').update(token).digest('hex');
const usuarioBitacora = (a) => ({ id: String(a._id), userId: a.userId, nombre: a.nombre });

// Cuenta la solicitud y dice si ya pasó el límite (por usuario y por IP).
async function excedeLimiteOlvide(usuario, ip) {
  const claves = { usuario: `olvide:usuario:${usuario}`, ip: `olvide:ip:${ip}` };
  const expiraEn = new Date(Date.now() + VENTANA_MS);
  const registros = await Promise.all(Object.entries(claves).map(([tipo, clave]) =>
    IntentoLogin.findOneAndUpdate({ clave }, { $inc: { intentos: 1 }, $setOnInsert: { expiraEn } }, { upsert: true, new: true })
      .lean().then((r) => r.intentos > LIMITES_OLVIDE[tipo])));
  return registros.some(Boolean);
}

// El enlace vigente (no usado ni vencido) y su agente activo, o null.
async function enlaceVigente(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const enlace = await RecuperacionPassword.findOne({ tokenHash: hashDe(token), usadoEn: null, expiraEn: { $gt: new Date() } }).lean();
  if (!enlace) return null;
  const agente = await Agente.findById(enlace.agente);
  if (!agente || agente.estatus !== 'Activo') return null;
  return { enlace, agente };
}

router.post('/olvide', async (req, res, next) => {
  try {
    const { userId } = req.body;
    if (typeof userId !== 'string' || !userId.trim()) {
      return res.status(400).json({ error: 'Escribe tu usuario.' });
    }
    const usuario = userId.trim().toLowerCase().slice(0, 40);
    if (await excedeLimiteOlvide(usuario, req.ip)) {
      return res.status(429).json({ error: 'Ya pediste varios enlaces. Espera 15 minutos o revisa el último correo que te llegó.' });
    }

    const agente = await Agente.findOne({ userId: usuario });
    if (!agente || agente.estatus !== 'Activo' || !agente.correo) return res.json(RESPUESTA_OLVIDE);
    if (agente.rol !== 'superAdmin') {
      const empresa = await Empresa.findById(agente.empresa).select('estatus').lean();
      if (!empresa || empresa.estatus !== 'Activo') return res.json(RESPUESTA_OLVIDE);
    }

    // Solo el enlace más reciente sirve: los anteriores sin usar se invalidan.
    await RecuperacionPassword.updateMany({ agente: agente._id, usadoEn: null }, { usadoEn: new Date() });
    const token = crypto.randomBytes(32).toString('base64url');
    await RecuperacionPassword.create({
      agente: agente._id, tokenHash: hashDe(token), ip: req.ip,
      expiraEn: new Date(Date.now() + MINUTOS_ENLACE * 60 * 1000),
    });

    const enlace = `${urlDeLaApp()}/restablecer?token=${token}`;
    try {
      await enviarCorreo({ para: agente.correo, ...correoRecuperarPassword({ nombre: agente.nombre, userId: agente.userId, enlace, minutos: MINUTOS_ENLACE }) });
    } catch (err) {
      // No se le dice al usuario (revelaría que existe); queda en los logs del servidor.
      console.error('No se pudo enviar el correo de recuperación:', err.message);
    }
    await registrarEvento({
      entidad: 'Agente', entidadId: agente._id, empresa: agente.empresa, evento: 'solicitud de recuperación de contraseña',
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
    // Para que la pantalla salude y el medidor de contraseña evite el nombre/usuario.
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
    if (!vigente) return res.status(400).json({ error: 'El enlace ya no es válido: venció o ya se usó. Pide uno nuevo.' });
    const { enlace, agente } = vigente;

    // Se valida la contraseña antes de gastar el enlace (si es débil, puede corregirla).
    agente.cambiarPassword(password);
    await agente.validate(['password']);

    // Se marca el enlace como usado de forma atómica: si llegan dos peticiones
    // con el mismo enlace, solo la primera continúa.
    const tomado = await RecuperacionPassword.findOneAndUpdate({ _id: enlace._id, usadoEn: null }, { usadoEn: new Date() });
    if (!tomado) return res.status(400).json({ error: 'El enlace ya no es válido: venció o ya se usó. Pide uno nuevo.' });

    await agente.save(); // cierra todas sus sesiones (passwordCambiadoEn)
    // Ya puede entrar aunque antes hubiera fallado varios intentos.
    await IntentoLogin.deleteMany({ clave: { $regex: `^usuario:${agente.userId.replace(/[.]/g, '\\.')}\\|` } });
    await registrarEvento({
      entidad: 'Agente', entidadId: agente._id, empresa: agente.empresa, evento: 'cambio de contraseña',
      detalle: 'restablecida con el enlace enviado por correo', usuario: usuarioBitacora(agente),
    });
    // Aviso de seguridad (se espera: en Vercel la función se congela al responder).
    if (agente.correo) {
      await enviarCorreo({ para: agente.correo, ...correoPasswordCambiada({ nombre: agente.nombre, userId: agente.userId, fecha: new Date() }) })
        .catch((err) => console.error('No se pudo enviar el aviso de cambio de contraseña:', err.message));
    }
    res.json({ mensaje: 'Tu contraseña se actualizó. Ya puedes iniciar sesión.', userId: agente.userId });
  } catch (err) {
    next(err);
  }
});

// Revoca el token actual: aunque no haya expirado, requireAuth lo rechazará
// desde este momento (queda registrado en TokenRevocado).
router.post('/logout', async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (token) {
      await revokeToken(token);
    }
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
