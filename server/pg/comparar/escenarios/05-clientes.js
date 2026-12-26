// Escenarios de /api/clientes (requiere las sesiones de 01-auth.js).
const MARIA = '6ad1ae1976de311e591c6e49'; // de laura.gomez
const CARLOS_BAJIO = '6ad1ae1976de311e591c6e4b'; // de otra agencia
const GABRIEL = '6afa4c27da517ced64e76c43'; // con fechaNacimiento null y tipoDocumento

const VALIDACION = 'mensaje de validación (Mongoose en inglés / texto propio)';
const guardarAgentes = (c, r) => (r.cuerpo?.datos || []).forEach((a) => { c.ids[a.userId] = a._id; });
const cliente = (clave) => (c) => `/api/clientes/${c.ids[clave]}`;
const guardarCliente = (clave) => (c, r) => {
  if (r.cuerpo?._id) c.ids[clave] = r.cuerpo._id;
  if (r.cuerpo?.notas) c.ids[`notas:${clave}`] = r.cuerpo.notas;
};
const accion = (clave, iNota, iAccion) => (c) => {
  const n = c.ids[`notas:${clave}`]?.[iNota];
  return `/api/clientes/${c.ids[clave]}/notas/${n?._id}/acciones/${n?.accionesNotas?.[iAccion]?._id}`;
};

const nuevo = {
  nombreCompleto: '  Cliente Comparación ', correo: 'Cliente.Comp@Correo.com', telefono: '5551234567',
  tipoDocumento: 'INE', numeroDocumento: 'abc123', fechaNacimiento: '1992-03-04', ciudad: 'Ciudad de México',
  observaciones: 'Viaja en agosto', estatus: 'Activo',
  notas: [{
    texto: 'Primera llamada', fecha: '2026-11-02T16:00:00.000Z',
    accionesNotas: [
      { descripcion: 'Enviar cotización', fecha: '2026-11-03T16:00:00.000Z' },
      { descripcion: 'Llamar de nuevo', estatus: 'Completada', fecha: '2026-11-04T16:00:00.000Z', fechaCompletada: '2026-11-05T16:00:00.000Z' },
    ],
  }],
};

export default [
  { nombre: 'agentes de la agencia (para sus ids)', ruta: '/api/agentes', como: 'admin', guardar: guardarAgentes },
  { nombre: 'administradores de las agencias (para sus ids)', ruta: '/api/agentes', como: 'superadmin', guardar: guardarAgentes },
  login('sofia', 'sofia.mendez', 'Sofia#2025'),

  // Listados.
  { nombre: 'lista (Administrador)', ruta: '/api/clientes', como: 'admin' },
  { nombre: 'lista (Agente: ve todos los de la empresa)', ruta: '/api/clientes', como: 'laura' },
  { nombre: 'lista (Administrador de otra agencia)', ruta: '/api/clientes', como: 'adminBajio' },
  { nombre: 'lista siendo superAdmin → 403', ruta: '/api/clientes', como: 'superadmin' },
  { nombre: 'lista ordenada por nombre', ruta: '/api/clientes?orden=nombre', como: 'admin' },
  { nombre: 'búsqueda sin acento', ruta: '/api/clientes?q=gonzalez', como: 'admin' },
  { nombre: 'búsqueda por teléfono parcial', ruta: '/api/clientes?q=55', como: 'admin' },
  { nombre: 'filtro estatus Baja (otra agencia)', ruta: '/api/clientes?estatus=Baja', como: 'adminBajio' },
  { nombre: 'mis clientes (laura)', ruta: '/api/clientes?mios=1', como: 'laura' },
  { nombre: 'clientes de un agente', ruta: (c) => `/api/clientes?agente=${c.ids['sofia.mendez']}`, como: 'admin' },
  { nombre: 'agente mal formado → 400', ruta: '/api/clientes?agente=xyz', como: 'admin' },
  { nombre: 'paginación', ruta: '/api/clientes?pagina=2&porPagina=5&orden=nombre', como: 'admin' },

  // Detalle.
  { nombre: 'detalle (otro agente de la empresa)', ruta: (c) => `/api/clientes/${c.id(MARIA)}`, como: 'sofia' },
  { nombre: 'detalle con fecha de nacimiento null', ruta: (c) => `/api/clientes/${c.id(GABRIEL)}`, como: 'admin' },
  { nombre: 'detalle de otra agencia → 403', ruta: (c) => `/api/clientes/${c.id(CARLOS_BAJIO)}`, como: 'admin' },
  { nombre: 'id mal formado → 400', ruta: '/api/clientes/no-es-un-id', como: 'admin' },
  { nombre: 'id que no existe → 404', ruta: (c) => `/api/clientes/${c.id('0000000000000000000000ff')}`, como: 'admin' },

  // Alta.
  { nombre: 'alta (Agente; el agente pedido se ignora)', status: 201, metodo: 'POST', ruta: '/api/clientes', como: 'laura',
    cuerpo: (c) => ({ ...nuevo, agente: c.ids['sofia.mendez'] }), guardar: guardarCliente('nuevo') },
  { nombre: 'alta con agente elegido (Administrador)', status: 201, metodo: 'POST', ruta: '/api/clientes', como: 'admin',
    cuerpo: (c) => ({ nombreCompleto: 'Cliente de Sofía', telefono: '5559876543', agente: c.ids['sofia.mendez'] }), guardar: guardarCliente('deSofia') },
  { nombre: 'alta con agente de otra agencia → 400', metodo: 'POST', ruta: '/api/clientes', como: 'admin',
    cuerpo: (c) => ({ nombreCompleto: 'X', telefono: '1', agente: c.ids['admin.bajio'] || c.id('0000000000000000000000fe') }) },
  { nombre: 'alta con agente dado de baja → 400', metodo: 'POST', ruta: '/api/clientes', como: 'admin',
    cuerpo: (c) => ({ nombreCompleto: 'X', telefono: '1', agente: c.ids['ricardo.torres'] }) },
  { nombre: 'alta con correo repetido → 409', metodo: 'POST', ruta: '/api/clientes', como: 'admin',
    cuerpo: { nombreCompleto: 'Repetido', telefono: '1', correo: 'cliente.comp@correo.com' } },
  { nombre: 'alta sin nombre → 400', metodo: 'POST', ruta: '/api/clientes', como: 'admin', cuerpo: { telefono: '1' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta sin teléfono → 400', metodo: 'POST', ruta: '/api/clientes', como: 'admin', cuerpo: { nombreCompleto: 'X' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con tipo de documento vacío → 400', metodo: 'POST', ruta: '/api/clientes', como: 'admin', cuerpo: { nombreCompleto: 'X', telefono: '1', tipoDocumento: '' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con documento con guiones → 400', metodo: 'POST', ruta: '/api/clientes', como: 'admin', cuerpo: { nombreCompleto: 'X', telefono: '1', numeroDocumento: 'AB-12' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con correo inválido → 400', metodo: 'POST', ruta: '/api/clientes', como: 'admin', cuerpo: { nombreCompleto: 'X', telefono: '1', correo: 'no-es-correo' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con país vacío → 400', metodo: 'POST', ruta: '/api/clientes', como: 'admin', cuerpo: { nombreCompleto: 'X', telefono: '1', pais: '' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con nota sin texto → 400', metodo: 'POST', ruta: '/api/clientes', como: 'admin', cuerpo: { nombreCompleto: 'X', telefono: '1', notas: [{ texto: ' ' }] }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta siendo superAdmin → 403', metodo: 'POST', ruta: '/api/clientes', como: 'superadmin', cuerpo: { nombreCompleto: 'X', telefono: '1' } },
  { nombre: 'detalle del nuevo', ruta: cliente('nuevo'), como: 'admin' },
  { nombre: 'búsqueda por observaciones', ruta: '/api/clientes?q=AGOSTO', como: 'admin' },

  // Edición.
  { nombre: 'editar teléfono y ciudad (Agente)', status: 200, metodo: 'PUT', ruta: cliente('nuevo'), como: 'sofia', cuerpo: { telefono: ' 5550001111 ', ciudad: 'Puebla' } },
  { nombre: 'editar sin cambios', status: 200, metodo: 'PUT', ruta: cliente('nuevo'), como: 'laura', cuerpo: { ciudad: 'Puebla' } },
  { nombre: 'cambiar fecha de nacimiento', status: 200, metodo: 'PUT', ruta: cliente('nuevo'), como: 'laura', cuerpo: { fechaNacimiento: '1992-03-05' } },
  { nombre: 'quitar observaciones y fecha', status: 200, metodo: 'PUT', ruta: cliente('nuevo'), como: 'laura', cuerpo: { observaciones: '', fechaNacimiento: '' } },
  { nombre: 'dar de baja siendo Agente → 403', metodo: 'PUT', ruta: cliente('nuevo'), como: 'laura', cuerpo: { estatus: 'Baja' } },
  { nombre: 'reasignar siendo Agente → 403', metodo: 'PUT', ruta: cliente('nuevo'), como: 'laura', cuerpo: (c) => ({ agente: c.ids['sofia.mendez'] }) },
  { nombre: 'mismo agente siendo Agente (no es reasignar)', status: 200, metodo: 'PUT', ruta: cliente('nuevo'), como: 'laura', cuerpo: (c) => ({ agente: c.ids['laura.gomez'] }) },
  { nombre: 'reasignar a sofía (Administrador)', status: 200, metodo: 'PUT', ruta: cliente('nuevo'), como: 'admin', cuerpo: (c) => ({ agente: c.ids['sofia.mendez'] }) },
  { nombre: 'reasignar a agente de baja → 400', metodo: 'PUT', ruta: cliente('nuevo'), como: 'admin', cuerpo: (c) => ({ agente: c.ids['ricardo.torres'] }) },
  { nombre: 'tipo de documento vacío al editar → 400', metodo: 'PUT', ruta: cliente('nuevo'), como: 'admin', cuerpo: { tipoDocumento: '' }, diferenciaEsperada: VALIDACION },
  { nombre: 'quitar tipo de documento (null)', status: 200, metodo: 'PUT', ruta: cliente('nuevo'), como: 'admin', cuerpo: { tipoDocumento: null } },
  { nombre: 'nombre vacío al editar → 400', metodo: 'PUT', ruta: cliente('nuevo'), como: 'admin', cuerpo: { nombreCompleto: '' }, diferenciaEsperada: VALIDACION },
  { nombre: 'correo de otro cliente → 409', metodo: 'PUT', ruta: cliente('deSofia'), como: 'admin', cuerpo: { correo: 'CLIENTE.comp@correo.com' } },
  { nombre: 'editar cliente de otra agencia → 403', metodo: 'PUT', ruta: (c) => `/api/clientes/${c.id(CARLOS_BAJIO)}`, como: 'admin', cuerpo: { ciudad: 'X' } },
  { nombre: 'dar de baja (Administrador)', status: 200, metodo: 'PUT', ruta: cliente('deSofia'), como: 'admin', cuerpo: { estatus: 'Baja' } },
  { nombre: 'reactivar siendo Agente (no es baja)', status: 200, metodo: 'PUT', ruta: cliente('deSofia'), como: 'sofia', cuerpo: { estatus: 'Activo' } },

  // Notas: se editan conservando los ids de la nota y de sus acciones.
  { nombre: 'editar notas (conserva ids, agrega otra)', status: 200, metodo: 'PUT', ruta: cliente('nuevo'), como: 'laura',
    cuerpo: (c) => {
      const [n] = c.ids['notas:nuevo'];
      return { notas: [
        { ...n, texto: 'Primera llamada (editada)', accionesNotas: [n.accionesNotas[0], { ...n.accionesNotas[1], estatus: 'En seguimiento' }] },
        { texto: 'Segunda nota', fecha: '2026-11-10T16:00:00.000Z', accionesNotas: [{ descripcion: 'Confirmar fechas', fecha: '2026-11-11T16:00:00.000Z' }] },
      ] };
    },
    guardar: guardarCliente('nuevo') },
  { nombre: 'ids de otra nota no se reutilizan', status: 200, metodo: 'PUT', ruta: cliente('deSofia'), como: 'admin',
    cuerpo: (c) => ({ notas: [{ ...c.ids['notas:nuevo'][1], texto: 'Copia' }] }), guardar: guardarCliente('deSofia'),
    idsAislados: true, diferenciaEsperada: 'Mongo reutiliza el _id de la nota de otro cliente (ids duplicados); Postgres le da uno nuevo' },
  { nombre: 'quitar las notas copiadas', status: 200, metodo: 'PUT', ruta: cliente('deSofia'), como: 'admin', cuerpo: { notas: [] } },

  // Estatus de una acción sin reenviar el cliente.
  { nombre: 'completar una acción', status: 200, metodo: 'PATCH', ruta: accion('nuevo', 0, 0), como: 'laura', cuerpo: { estatus: 'Completada' } },
  { nombre: 'regresarla a seguimiento', status: 200, metodo: 'PATCH', ruta: accion('nuevo', 0, 0), como: 'laura', cuerpo: { estatus: 'En seguimiento' } },
  { nombre: 'completar otra', status: 200, metodo: 'PATCH', ruta: accion('nuevo', 1, 0), como: 'admin', cuerpo: { estatus: 'Completada' } },
  { nombre: 'estatus inválido → 400', metodo: 'PATCH', ruta: accion('nuevo', 0, 0), como: 'laura', cuerpo: { estatus: 'Lista' } },
  { nombre: 'acción de otro cliente → 404', metodo: 'PATCH', ruta: (c) => accion('nuevo', 0, 0)(c).replace(c.ids.nuevo, c.ids.deSofia), como: 'admin', cuerpo: { estatus: 'Completada' } },
  { nombre: 'acción mal formada → 404', metodo: 'PATCH', ruta: (c) => `/api/clientes/${c.ids.nuevo}/notas/x/acciones/y`, como: 'admin', cuerpo: { estatus: 'Completada' } },
  { nombre: 'acción de otra agencia → 403', metodo: 'PATCH', ruta: (c) => `/api/clientes/${c.id(CARLOS_BAJIO)}/notas/x/acciones/y`, como: 'admin', cuerpo: { estatus: 'Completada' } },
  { nombre: 'detalle con las notas editadas', ruta: cliente('nuevo'), como: 'admin' },

  // Panel de seguimiento.
  { nombre: 'acciones de la empresa', ruta: '/api/clientes/acciones', como: 'admin' },
  { nombre: 'mis acciones (sofía)', ruta: '/api/clientes/acciones?mios=1', como: 'sofia' },
  { nombre: 'mis acciones (laura: ninguna)', ruta: '/api/clientes/acciones?mios=1', como: 'laura' },

  { nombre: 'lista final', ruta: '/api/clientes?orden=nombre&porPagina=50', como: 'admin' },
];

function login(clave, userId, password) {
  return {
    nombre: `login ${userId}`,
    metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId, password }, status: 200,
    guardar: (c, r) => { if (r.cuerpo?.token) c.sesiones[clave] = r.cuerpo.token; },
  };
}
