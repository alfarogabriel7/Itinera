// Escenarios de /api/auth. Cada paso corre igual en Mongo y en Postgres.
//   como: sesión con la que se hace la petición (guardada por un paso de login)
//   guardar(c, respuesta): guarda tokens o ids de ese lado
//   c.id(objectId): el id en el formato de ese lado
const login = (clave, userId, password) => ({
  nombre: `login ${userId}`,
  metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId, password }, status: 200,
  guardar: (c, r) => { if (r.cuerpo?.token) c.sesiones[clave] = r.cuerpo.token; },
});

export default [
  login('superadmin', 'superadmin', 'SuperAdmin#1'),
  login('admin', 'admin', 'Admin!234'),
  login('laura', 'laura.gomez', 'Laura#2024'),
  login('adminBajio', 'admin.bajio', 'Bajio#2026'),
  { nombre: 'login con mayúsculas y espacios', status: 200, metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId: '  ADMIN ', password: 'Admin!234' } },
  { nombre: 'login contraseña incorrecta', status: 401, metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId: 'sofia.mendez', password: 'Mala#1234' } },
  { nombre: 'login usuario que no existe', status: 401, metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId: 'nadie.existe', password: 'Mala#1234' } },
  { nombre: 'login sin datos', status: 400, metodo: 'POST', ruta: '/api/auth/login', cuerpo: {} },
  { nombre: 'login usuario dado de baja', status: 403, metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId: 'ricardo.torres', password: 'Ricardo$99' } },
  { nombre: 'sin token', status: 401, ruta: '/api/agentes' },
  { nombre: 'token inválido', status: 401, ruta: '/api/agentes', como: 'inexistente' },
  { nombre: 'renovar sesión', status: 200, metodo: 'POST', ruta: '/api/auth/renovar', como: 'admin' },
  { nombre: 'olvidé mi contraseña (usuario existente)', status: 200, metodo: 'POST', ruta: '/api/auth/olvide', cuerpo: { userId: 'laura.gomez' } },
  { nombre: 'olvidé mi contraseña (no existe)', status: 200, metodo: 'POST', ruta: '/api/auth/olvide', cuerpo: { userId: 'nadie.existe' } },
  { nombre: 'olvidé mi contraseña (vacío)', status: 400, metodo: 'POST', ruta: '/api/auth/olvide', cuerpo: { userId: ' ' } },
  { nombre: 'validar enlace falso', status: 200, metodo: 'POST', ruta: '/api/auth/restablecer/validar', cuerpo: { token: 'x'.repeat(43) } },
  { nombre: 'restablecer con enlace falso', status: 400, metodo: 'POST', ruta: '/api/auth/restablecer', cuerpo: { token: 'x'.repeat(43), password: 'Nueva#2026' } },
  { nombre: 'restablecer sin contraseña', status: 400, metodo: 'POST', ruta: '/api/auth/restablecer', cuerpo: { token: 'x'.repeat(43) } },
  // Logout: el token deja de servir.
  login('desechable', 'sofia.mendez', 'Sofia#2025'),
  { nombre: 'logout', status: 204, metodo: 'POST', ruta: '/api/auth/logout', como: 'desechable' },
  { nombre: 'token después de logout', status: 401, ruta: '/api/agentes', como: 'desechable' },
];
