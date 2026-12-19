// Escenarios de /api/agentes (requiere las sesiones de 01-auth.js).
const guardarIds = (c, r) => (r.cuerpo?.datos || []).forEach((a) => {
  c.ids[a.userId] = a._id;
  if (a.empresa?._id) c.ids[`empresa:${a.userId}`] = a.empresa._id;
});
const agente = (userId) => (c) => `/api/agentes/${c.ids[userId]}`;
const nuevo = { nombre: 'Prueba Comparación', userId: 'prueba.comparacion', password: 'Prueba#2026', rol: 'Agente', correo: 'Prueba.Comp@Correo.com', porcentajeComision: 7.5 };

export default [
  // Listados según quién consulta.
  { nombre: 'lista (Administrador)', ruta: '/api/agentes', como: 'admin', guardar: guardarIds },
  { nombre: 'lista (Agente: sin comisión ni correo)', ruta: '/api/agentes', como: 'laura' },
  { nombre: 'lista (superAdmin: solo Administradores)', ruta: '/api/agentes', como: 'superadmin', guardar: guardarIds },
  { nombre: 'lista (Administrador de otra agencia)', ruta: '/api/agentes', como: 'adminBajio' },
  { nombre: 'lista ordenada por nombre', ruta: '/api/agentes?orden=nombre', como: 'admin' },
  { nombre: 'búsqueda por nombre sin acento', ruta: '/api/agentes?q=sofia', como: 'admin' },
  { nombre: 'búsqueda por usuario', ruta: '/api/agentes?q=LAURA.G', como: 'admin' },
  { nombre: 'búsqueda por nombre de empresa', ruta: '/api/agentes?q=insurgentes', como: 'admin' },
  { nombre: 'búsqueda con comodines (% y _)', ruta: '/api/agentes?q=%25_', como: 'admin' },
  { nombre: 'filtro estatus Baja', ruta: '/api/agentes?estatus=Baja', como: 'admin' },
  { nombre: 'filtro rol Agente', ruta: '/api/agentes?rol=Agente', como: 'admin' },
  { nombre: 'paginación (página 2 de 2 por página)', ruta: '/api/agentes?pagina=2&porPagina=2', como: 'admin' },

  // Detalle.
  { nombre: 'detalle propio', ruta: agente('admin'), como: 'admin' },
  { nombre: 'detalle de un agente (Agente: sin comisión ni correo)', ruta: agente('laura.gomez'), como: 'laura' },
  { nombre: 'detalle de otra agencia → 403', ruta: agente('admin.bajio'), como: 'admin' },
  { nombre: 'detalle de un Agente siendo superAdmin → 403', ruta: agente('laura.gomez'), como: 'superadmin' },
  { nombre: 'detalle de un Administrador siendo superAdmin', ruta: agente('admin'), como: 'superadmin' },
  { nombre: 'id mal formado → 400', ruta: '/api/agentes/no-es-un-id', como: 'admin' },
  { nombre: 'id que no existe → 404', ruta: (c) => `/api/agentes/${c.id('0000000000000000000000ff')}`, como: 'admin' },

  // Alta.
  { nombre: 'alta de agente', status: 201, metodo: 'POST', ruta: '/api/agentes', como: 'admin', cuerpo: nuevo, guardar: (c, r) => { c.ids.nuevo = r.cuerpo?._id; } },
  { nombre: 'alta con usuario repetido → 409', metodo: 'POST', ruta: '/api/agentes', como: 'admin', cuerpo: { ...nuevo, correo: '' } },
  { nombre: 'alta con contraseña débil → 400', metodo: 'POST', ruta: '/api/agentes', como: 'admin', cuerpo: { ...nuevo, userId: 'otra.prueba', password: 'debil' } },
  { nombre: 'alta con correo inválido → 400', metodo: 'POST', ruta: '/api/agentes', como: 'admin', cuerpo: { ...nuevo, userId: 'otra.prueba', correo: 'no-es-correo' } },
  { nombre: 'alta con usuario con espacios → 400', metodo: 'POST', ruta: '/api/agentes', como: 'admin', cuerpo: { ...nuevo, userId: 'con espacios' } },
  { nombre: 'alta siendo Agente → 403', metodo: 'POST', ruta: '/api/agentes', como: 'laura', cuerpo: { ...nuevo, userId: 'otra.prueba' } },
  { nombre: 'alta de Administrador siendo Administrador → 403', metodo: 'POST', ruta: '/api/agentes', como: 'admin', cuerpo: { ...nuevo, userId: 'otra.prueba', rol: 'Administrador' } },
  { nombre: 'alta de 2º Administrador (superAdmin) → 409', metodo: 'POST', ruta: '/api/agentes', como: 'superadmin', cuerpo: (c) => ({ ...nuevo, userId: 'otra.prueba', rol: 'Administrador', empresa: c.ids['empresa:admin'] }) },
  { nombre: 'detalle del nuevo', ruta: (c) => `/api/agentes/${c.ids.nuevo}`, como: 'admin' },
  login('nuevo', 'prueba.comparacion', 'Prueba#2026'),

  // Edición.
  { nombre: 'editar nombre, correo y comisión', status: 200, metodo: 'PUT', ruta: (c) => `/api/agentes/${c.ids.nuevo}`, como: 'admin', cuerpo: { nombre: 'Prueba Editada', correo: 'editada@correo.com', porcentajeComision: 10 } },
  { nombre: 'editar sin cambios', status: 200, metodo: 'PUT', ruta: (c) => `/api/agentes/${c.ids.nuevo}`, como: 'admin', cuerpo: { nombre: 'Prueba Editada' } },
  { nombre: 'quitar el correo', status: 200, metodo: 'PUT', ruta: (c) => `/api/agentes/${c.ids.nuevo}`, como: 'admin', cuerpo: { correo: '' } },
  { nombre: 'cambiar su contraseña (cierra sus sesiones)', status: 200, metodo: 'PUT', ruta: (c) => `/api/agentes/${c.ids.nuevo}`, como: 'admin', cuerpo: { password: 'Cambiada#2026' } },
  { nombre: 'su sesión anterior ya no sirve', status: 401, ruta: '/api/agentes', como: 'nuevo' },
  { nombre: 'login con la contraseña anterior', status: 401, metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId: 'prueba.comparacion', password: 'Prueba#2026' } },
  login('nuevo', 'prueba.comparacion', 'Cambiada#2026'),
  { nombre: 'editar rol siendo Administrador → 403', metodo: 'PUT', ruta: (c) => `/api/agentes/${c.ids.nuevo}`, como: 'admin', cuerpo: { rol: 'Administrador' } },
  { nombre: 'darse de baja a sí mismo → 400', metodo: 'PUT', ruta: agente('admin'), como: 'admin', cuerpo: { estatus: 'Baja' } },
  { nombre: 'editar agente de otra agencia → 403', metodo: 'PUT', ruta: agente('admin.bajio'), como: 'admin', cuerpo: { nombre: 'X' } },
  { nombre: 'editar con contraseña débil → 400', metodo: 'PUT', ruta: (c) => `/api/agentes/${c.ids.nuevo}`, como: 'admin', cuerpo: { password: 'debil' } },
  { nombre: 'editar a un usuario ya usado → 409', metodo: 'PUT', ruta: (c) => `/api/agentes/${c.ids.nuevo}`, como: 'admin', cuerpo: { userId: 'laura.gomez' } },
  { nombre: 'mover de agencia con historial (superAdmin) → 409', metodo: 'PUT', ruta: agente('laura.gomez'), como: 'superadmin', cuerpo: (c) => ({ empresa: c.ids['empresa:admin.bajio'] }) },

  // Baja.
  { nombre: 'baja del nuevo', status: 204, metodo: 'DELETE', ruta: (c) => `/api/agentes/${c.ids.nuevo}`, como: 'admin' },
  { nombre: 'su sesión ya no sirve tras la baja', status: 401, ruta: '/api/agentes', como: 'nuevo' },
  { nombre: 'baja otra vez → 409', metodo: 'DELETE', ruta: (c) => `/api/agentes/${c.ids.nuevo}`, como: 'admin' },
  { nombre: 'baja de sí mismo → 400', metodo: 'DELETE', ruta: agente('admin'), como: 'admin' },
  { nombre: 'baja siendo Agente → 403', metodo: 'DELETE', ruta: agente('sofia.mendez'), como: 'laura' },
  { nombre: 'lista final', ruta: '/api/agentes', como: 'admin' },
];

function login(clave, userId, password) {
  return {
    nombre: `login ${userId}`,
    metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId, password }, status: 200,
    guardar: (c, r) => { if (r.cuerpo?.token) c.sesiones[clave] = r.cuerpo.token; },
  };
}
