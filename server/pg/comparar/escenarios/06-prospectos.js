// Escenarios de /api/prospectos (requiere las sesiones de 01-auth.js).
const ALEJANDRA = '6ad1ae1976de311e591c7166'; // de laura.gomez, con acciones completadas
const LUCIA = '6ad1ae1976de311e591c716e'; // de sofia.mendez

const VALIDACION = 'mensaje de validación (Mongoose en inglés / texto propio)';
const prospecto = (clave) => (c) => `/api/prospectos/${c.ids[clave]}`;
const guardarProspecto = (clave) => (c, r) => {
  const p = r.cuerpo?.prospecto || r.cuerpo;
  if (p?._id) c.ids[clave] = p._id;
  if (p?.notas) c.ids[`notas:${clave}`] = p.notas;
  if (r.cuerpo?.cliente?._id) c.ids[`cliente:${clave}`] = r.cuerpo.cliente._id;
};
const accion = (clave, iNota, iAccion) => (c) => {
  const n = c.ids[`notas:${clave}`]?.[iNota];
  return `/api/prospectos/${c.ids[clave]}/notas/${n?._id}/acciones/${n?.accionesNotas?.[iAccion]?._id}`;
};

const nuevo = {
  nombreCompleto: ' Prospecto Comparación ', correo: 'Prospecto.Comp@Correo.com', telefono: '5552223333',
  fechaNacimiento: '1988-07-20', ciudad: 'Querétaro',
  // Campos que controla el servidor: se ignoran.
  estatus: 'cliente', fechaRegistro: '2020-01-01T00:00:00.000Z',
  notas: [
    {
      texto: 'Interesado en Cancún', fecha: '2026-11-02T16:00:00.000Z',
      accionesNotas: [
        { descripcion: 'Mandar opciones de hotel', fecha: '2026-11-03T16:00:00.000Z' },
        { descripcion: 'Primer contacto', estatus: 'Completada', fecha: '2026-11-02T16:00:00.000Z', fechaCompletada: '2026-11-02T17:00:00.000Z' },
        { descripcion: 'Confirmar presupuesto', fecha: '2026-11-04T16:00:00.000Z' },
      ],
    },
    {
      texto: 'Solo historial', fecha: '2026-11-05T16:00:00.000Z',
      accionesNotas: [{ descripcion: 'Llamada hecha', estatus: 'Completada', fecha: '2026-11-05T16:00:00.000Z' }],
    },
  ],
};

export default [
  login('sofia', 'sofia.mendez', 'Sofia#2025'),

  // Listados (solo los que siguen como prospecto).
  { nombre: 'lista (Administrador)', ruta: '/api/prospectos', como: 'admin' },
  { nombre: 'lista (Agente: ve todos los de la empresa)', ruta: '/api/prospectos', como: 'laura' },
  { nombre: 'lista (otra agencia)', ruta: '/api/prospectos', como: 'adminBajio' },
  { nombre: 'lista siendo superAdmin → 403', ruta: '/api/prospectos', como: 'superadmin' },
  { nombre: 'búsqueda sin acento', ruta: '/api/prospectos?q=lucia', como: 'admin' },
  { nombre: 'mis prospectos (laura)', ruta: '/api/prospectos?mios=1', como: 'laura' },
  { nombre: 'paginación', ruta: '/api/prospectos?pagina=2&porPagina=2', como: 'admin' },

  // Estadísticas del mes.
  { nombre: 'estadísticas (Administrador)', ruta: '/api/prospectos/estadisticas', como: 'admin' },
  { nombre: 'estadísticas siendo Agente → 403', ruta: '/api/prospectos/estadisticas', como: 'laura' },

  // Detalle.
  { nombre: 'detalle (cualquier usuario de la empresa)', ruta: (c) => `/api/prospectos/${c.id(ALEJANDRA)}`, como: 'sofia' },
  { nombre: 'detalle de otra agencia → 403', ruta: (c) => `/api/prospectos/${c.id(ALEJANDRA)}`, como: 'adminBajio' },
  { nombre: 'id mal formado → 400', ruta: '/api/prospectos/123', como: 'admin' },
  { nombre: 'id que no existe → 404', ruta: (c) => `/api/prospectos/${c.id('0000000000000000000000ff')}`, como: 'admin' },

  // Alta.
  { nombre: 'alta con notas (estatus y fecha de registro se ignoran)', status: 201, metodo: 'POST', ruta: '/api/prospectos', como: 'laura', cuerpo: nuevo, guardar: guardarProspecto('nuevo') },
  { nombre: 'alta mínima (Administrador)', status: 201, metodo: 'POST', ruta: '/api/prospectos', como: 'admin', cuerpo: { nombreCompleto: 'Prospecto Mínimo', telefono: '5550000000' }, guardar: guardarProspecto('minimo') },
  { nombre: 'alta sin teléfono → 400', metodo: 'POST', ruta: '/api/prospectos', como: 'laura', cuerpo: { nombreCompleto: 'X' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con nombre largo → 400', metodo: 'POST', ruta: '/api/prospectos', como: 'laura', cuerpo: { nombreCompleto: 'x'.repeat(121), telefono: '1' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con correo inválido → 400', metodo: 'POST', ruta: '/api/prospectos', como: 'laura', cuerpo: { nombreCompleto: 'X', telefono: '1', correo: 'a@b' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con acción sin descripción → 400', metodo: 'POST', ruta: '/api/prospectos', como: 'laura', cuerpo: { nombreCompleto: 'X', telefono: '1', notas: [{ texto: 'n', accionesNotas: [{ descripcion: '' }] }] }, diferenciaEsperada: VALIDACION },
  { nombre: 'detalle del nuevo', ruta: prospecto('nuevo'), como: 'admin' },
  { nombre: 'estadísticas con los nuevos', ruta: '/api/prospectos/estadisticas', como: 'admin' },

  // Edición: solo el agente responsable o el Administrador.
  { nombre: 'editar siendo otro agente → 403', metodo: 'PUT', ruta: prospecto('nuevo'), como: 'sofia', cuerpo: { ciudad: 'X' } },
  { nombre: 'editar (agente responsable)', status: 200, metodo: 'PUT', ruta: prospecto('nuevo'), como: 'laura', cuerpo: { ciudad: ' León ', direccion: 'Calle 1', estatus: 'cliente' } },
  { nombre: 'editar sin cambios', status: 200, metodo: 'PUT', ruta: prospecto('nuevo'), como: 'laura', cuerpo: { ciudad: 'León' } },
  { nombre: 'editar (Administrador)', status: 200, metodo: 'PUT', ruta: prospecto('nuevo'), como: 'admin', cuerpo: { correo: '', fechaNacimiento: '1988-07-21' } },
  { nombre: 'teléfono vacío → 400', metodo: 'PUT', ruta: prospecto('nuevo'), como: 'laura', cuerpo: { telefono: '  ' }, diferenciaEsperada: VALIDACION },
  { nombre: 'editar de otra agencia → 403', metodo: 'PUT', ruta: prospecto('nuevo'), como: 'adminBajio', cuerpo: { ciudad: 'X' } },
  { nombre: 'agregar nota (conserva las anteriores)', status: 200, metodo: 'PUT', ruta: prospecto('nuevo'), como: 'laura',
    cuerpo: (c) => ({ notas: [...c.ids['notas:nuevo'], { texto: 'Nota extra', fecha: '2026-11-06T16:00:00.000Z', accionesNotas: [{ descripcion: 'Agendar cita', fecha: '2026-11-07T16:00:00.000Z' }] }] }),
    guardar: guardarProspecto('nuevo') },

  // Estatus de acciones.
  { nombre: 'completar acción siendo otro agente → 403', metodo: 'PATCH', ruta: accion('nuevo', 0, 0), como: 'sofia', cuerpo: { estatus: 'Completada' } },
  { nombre: 'completar acción (responsable)', status: 200, metodo: 'PATCH', ruta: accion('nuevo', 2, 0), como: 'laura', cuerpo: { estatus: 'Completada' } },
  { nombre: 'regresar a seguimiento (Administrador)', status: 200, metodo: 'PATCH', ruta: accion('nuevo', 0, 1), como: 'admin', cuerpo: { estatus: 'En seguimiento' } },
  { nombre: 'estatus inválido → 400', metodo: 'PATCH', ruta: accion('nuevo', 0, 0), como: 'laura', cuerpo: {} },
  { nombre: 'acción que no existe → 404', metodo: 'PATCH', ruta: (c) => accion('nuevo', 0, 0)(c).replace(/acciones\/.*/, `acciones/${c.id('0000000000000000000000ff')}`), como: 'laura', cuerpo: { estatus: 'Completada' } },
  { nombre: 'acciones de la empresa', ruta: '/api/prospectos/acciones', como: 'admin' },
  { nombre: 'mis acciones (laura)', ruta: '/api/prospectos/acciones?mios=1', como: 'laura' },

  // Conversión a cliente.
  { nombre: 'convertir siendo otro agente → 403', metodo: 'POST', ruta: (c) => `${prospecto('nuevo')(c)}/convertir`, como: 'sofia' },
  { nombre: 'convertir (pasa el seguimiento pendiente)', status: 200, metodo: 'POST', ruta: (c) => `${prospecto('nuevo')(c)}/convertir`, como: 'laura', guardar: guardarProspecto('nuevo') },
  { nombre: 'convertir otra vez → 409', metodo: 'POST', ruta: (c) => `${prospecto('nuevo')(c)}/convertir`, como: 'laura' },
  { nombre: 'convertir uno con pendientes y sin acciones abiertas', status: 200, metodo: 'POST', ruta: (c) => `/api/prospectos/${c.id(ALEJANDRA)}/convertir`, como: 'admin', guardar: guardarProspecto('alejandra') },
  { nombre: 'convertir de otro agente (Administrador)', status: 200, metodo: 'POST', ruta: (c) => `/api/prospectos/${c.id(LUCIA)}/convertir`, como: 'admin' },
  { nombre: 'detalle del convertido', ruta: prospecto('nuevo'), como: 'laura' },
  { nombre: 'el cliente nuevo', ruta: (c) => `/api/clientes/${c.ids['cliente:nuevo']}`, como: 'laura' },
  { nombre: 'acciones de clientes (laura) con lo migrado', ruta: '/api/clientes/acciones?mios=1', como: 'laura' },
  { nombre: 'acciones de prospectos tras convertir', ruta: '/api/prospectos/acciones', como: 'admin' },
  { nombre: 'lista sin los convertidos', ruta: '/api/prospectos', como: 'admin' },
  { nombre: 'estadísticas finales', ruta: '/api/prospectos/estadisticas', como: 'admin' },
];

function login(clave, userId, password) {
  return {
    nombre: `login ${userId}`,
    metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId, password }, status: 200,
    guardar: (c, r) => { if (r.cuerpo?.token) c.sesiones[clave] = r.cuerpo.token; },
  };
}
