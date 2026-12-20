// Escenarios de pendientes / "Mi día" (requiere las sesiones de 01-auth.js).
// La primera consulta dispara el generador de pendientes automáticos en los dos
// servidores (cobro, proveedor, documentos, regreso, prospecto, recompra, cumpleaños).
const A = {
  admin: '6ad1ae1676de311e591c6e44',
  laura: '6ad1ae1676de311e591c6e45',
  ricardo: '6ad1ae1676de311e591c6e46', // de baja
  sofia: '6ad1ae1676de311e591c6e47',
};
const REG = {
  prospecto: '6ad1ae1976de311e591c716a', // de laura
  cliente: '6ad1ae1976de311e591c6e4d',
  reservacion: '6ad1ae1976de311e591c6f9f',
  reservacionLaura: '6ad1ae1976de311e591c6f71',
};
const VALIDACION = 'mensaje de validación (Mongoose en inglés / texto propio)';
const API = '/api/pendientes';
// Los pendientes que el generador crea hoy empatan en fecha y hora; su desempate
// (orden de alta, con reglas corriendo en paralelo) no está definido ni en Mongo.
const DIA_LIBRE = ['vencidos', 'hoyLista', 'proximos'];
const EQUIPO_LIBRE = ['sinAsignar', 'vencidosAntiguos'];
const uno = (clave, sufijo = '') => (c) => `${API}/${c.ids[clave]}${sufijo}`;
const guardarId = (clave) => (c, r) => { c.ids[clave] = r.cuerpo?._id; };
const conIds = (datos) => (c) => Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, A[v] ? c.id(A[v]) : REG[v] ? c.id(REG[v]) : v]));

const pasos = [
  login('sofia', 'sofia.mendez', 'Sofia#2025'),

  // Consulta (la primera genera los automáticos).
  { nombre: 'contador del menú (genera automáticos)', ruta: `${API}/resumen`, como: 'laura' },
  { nombre: 'mi día (laura)', ruta: `${API}/mi-dia`, como: 'laura' },
  { nombre: 'mi día (sofia)', ruta: `${API}/mi-dia`, como: 'sofia' },
  { nombre: 'mi día (Administrador)', ruta: `${API}/mi-dia`, como: 'admin' },
  { nombre: 'el Administrador ve el día de laura', ruta: (c) => `${API}/mi-dia?agente=${c.id(A.laura)}`, como: 'admin' },
  { nombre: 'un agente no ve el día de otro (ve el suyo)', ruta: (c) => `${API}/mi-dia?agente=${c.id(A.laura)}`, como: 'sofia' },
  { nombre: 'mi día con agente mal formado (ve el suyo)', ruta: `${API}/mi-dia?agente=abc`, como: 'admin' },
  { nombre: 'mi día de otra agencia', ruta: `${API}/mi-dia`, como: 'adminBajio' },
  { nombre: 'mi día siendo superAdmin → 403', ruta: `${API}/mi-dia`, como: 'superadmin' },
  { nombre: 'pendientes del equipo', ruta: `${API}/equipo`, como: 'admin' },
  { nombre: 'equipo siendo agente → 403', ruta: `${API}/equipo`, como: 'laura' },
  { nombre: 'equipo de otra agencia', ruta: `${API}/equipo`, como: 'adminBajio' },
  { nombre: 'de un registro: sin indicar cuál → 400', ruta: API, como: 'laura' },
  { nombre: 'de un registro mal formado → 400', ruta: `${API}?prospecto=abc`, como: 'laura' },
  { nombre: 'de una reservación', ruta: (c) => `${API}?reservacion=${c.id(REG.reservacion)}`, como: 'sofia' },
  { nombre: 'de un cliente (hechos)', ruta: (c) => `${API}?cliente=${c.id(REG.cliente)}&estatus=hecho`, como: 'laura' },
  { nombre: 'de un prospecto', ruta: (c) => `${API}?prospecto=${c.id(REG.prospecto)}`, como: 'laura' },
  { nombre: 'de un registro de otra agencia (vacío)', ruta: (c) => `${API}?reservacion=${c.id(REG.reservacion)}`, como: 'adminBajio' },

  // Alta.
  { nombre: 'alta con prospecto', status: 201, metodo: 'POST', ruta: API, como: 'laura',
    cuerpo: conIds({ titulo: ' Llamar para cerrar ', detalle: 'Le interesa Cancún', tipo: 'cotizacion', fecha: '2026-12-22', hora: '10:30', prospecto: 'prospecto' }),
    guardar: guardarId('p1') },
  { nombre: 'alta con reservación (toma su cliente)', status: 201, metodo: 'POST', ruta: API, como: 'laura',
    cuerpo: conIds({ titulo: 'Confirmar traslado', reservacion: 'reservacionLaura' }), guardar: guardarId('p2') },
  { nombre: 'alta asignada por el Administrador', status: 201, metodo: 'POST', ruta: API, como: 'admin',
    cuerpo: conIds({ titulo: 'Revisar cotización', tipo: 'otro', fecha: '2026-12-18', agente: 'sofia' }), guardar: guardarId('p3') },
  { nombre: 'un agente no asigna a otro (queda suyo)', status: 201, metodo: 'POST', ruta: API, como: 'laura',
    cuerpo: conIds({ titulo: 'Para mí', agente: 'sofia', hora: '' }), guardar: guardarId('p4') },
  { nombre: 'alta asignada a usuario de baja → 400', metodo: 'POST', ruta: API, como: 'admin', cuerpo: conIds({ titulo: 'x', agente: 'ricardo' }) },
  { nombre: 'alta sin título → 400', metodo: 'POST', ruta: API, como: 'laura', cuerpo: { titulo: '   ' } },
  { nombre: 'alta con título muy largo → 400', metodo: 'POST', ruta: API, como: 'laura', cuerpo: { titulo: 'x'.repeat(201) }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con tipo inválido → 400', metodo: 'POST', ruta: API, como: 'laura', cuerpo: { titulo: 'x', tipo: 'reunion' } },
  { nombre: 'alta con hora inválida → 400', metodo: 'POST', ruta: API, como: 'laura', cuerpo: { titulo: 'x', hora: '25:00' } },
  { nombre: 'alta con fecha inexistente → 400', metodo: 'POST', ruta: API, como: 'laura', cuerpo: { titulo: 'x', fecha: '2026-02-30' } },
  { nombre: 'alta con prospecto mal formado → 400', metodo: 'POST', ruta: API, como: 'laura', cuerpo: { titulo: 'x', prospecto: 'abc' } },
  { nombre: 'alta con prospecto de otra agencia → 400', metodo: 'POST', ruta: API, como: 'adminBajio', cuerpo: conIds({ titulo: 'x', prospecto: 'prospecto' }) },
  { nombre: 'alta siendo superAdmin → 403', metodo: 'POST', ruta: API, como: 'superadmin', cuerpo: { titulo: 'x' } },

  // Edición.
  { nombre: 'editar (borra detalle y hora)', status: 200, metodo: 'PUT', ruta: uno('p1'), como: 'laura',
    cuerpo: { titulo: 'Llamar para cerrar la venta', detalle: '', hora: '', fecha: '2026-12-23' } },
  { nombre: 'editar el de otro → 403', metodo: 'PUT', ruta: uno('p1'), como: 'sofia', cuerpo: { titulo: 'x' } },
  { nombre: 'agente que reasigna → 403', metodo: 'PUT', ruta: uno('p1'), como: 'laura', cuerpo: conIds({ agente: 'sofia' }) },
  { nombre: 'el Administrador reasigna', status: 200, metodo: 'PUT', ruta: uno('p1'), como: 'admin', cuerpo: conIds({ agente: 'sofia', tipo: 'pago' }) },
  { nombre: 'editar dejando el título vacío → 400', metodo: 'PUT', ruta: uno('p1'), como: 'admin', cuerpo: { titulo: '' } },
  { nombre: 'editar con fecha inválida → 400', metodo: 'PUT', ruta: uno('p1'), como: 'admin', cuerpo: { fecha: 'mañana' } },
  { nombre: 'editar mal formado → 400', metodo: 'PUT', ruta: `${API}/abc`, como: 'admin', cuerpo: { titulo: 'x' } },
  { nombre: 'editar uno que no existe → 404', metodo: 'PUT', ruta: (c) => `${API}/${c.id('0000000000000000000000ff')}`, como: 'admin', cuerpo: { titulo: 'x' } },
  { nombre: 'editar de otra agencia → 404', metodo: 'PUT', ruta: uno('p1'), como: 'adminBajio', cuerpo: { titulo: 'x' } },

  // Hecho, reabrir, posponer, eliminar.
  { nombre: 'marcar hecho', status: 200, metodo: 'PATCH', ruta: uno('p2', '/hecho'), como: 'laura', cuerpo: {} },
  { nombre: 'reabrir', status: 200, metodo: 'PATCH', ruta: uno('p2', '/hecho'), como: 'laura', cuerpo: { hecho: false } },
  { nombre: 'posponer 3 días', status: 200, metodo: 'PATCH', ruta: uno('p2', '/posponer'), como: 'laura', cuerpo: { dias: 3 } },
  { nombre: 'posponer a una fecha', status: 200, metodo: 'PATCH', ruta: uno('p2', '/posponer'), como: 'laura', cuerpo: { fecha: '2027-01-10' } },
  { nombre: 'posponer al pasado → 400', metodo: 'PATCH', ruta: uno('p2', '/posponer'), como: 'laura', cuerpo: { fecha: '2020-01-01' } },
  { nombre: 'posponer 0 días → 400', metodo: 'PATCH', ruta: uno('p2', '/posponer'), como: 'laura', cuerpo: { dias: 0 } },
  { nombre: 'posponer uno vencido (desde hoy)', status: 200, metodo: 'PATCH', ruta: uno('p3', '/posponer'), como: 'sofia', cuerpo: { dias: 1 } },
  { nombre: 'marcar hecho (Administrador)', status: 200, metodo: 'PATCH', ruta: uno('p3', '/hecho'), como: 'admin', cuerpo: { hecho: true } },
  { nombre: 'posponer uno hecho → 400', metodo: 'PATCH', ruta: uno('p3', '/posponer'), como: 'sofia', cuerpo: { dias: 1 } },
  { nombre: 'marcar hecho el de otro → 403', metodo: 'PATCH', ruta: uno('p2', '/hecho'), como: 'sofia', cuerpo: {} },
  { nombre: 'eliminar', status: 204, metodo: 'DELETE', ruta: uno('p4'), como: 'laura' },
  { nombre: 'eliminar otra vez → 404', metodo: 'DELETE', ruta: uno('p4'), como: 'laura' },
  { nombre: 'eliminar el de otro → 403', metodo: 'DELETE', ruta: uno('p2'), como: 'sofia' },

  // Reasignar todo lo abierto de un usuario.
  { nombre: 'reasignar siendo agente → 403', metodo: 'POST', ruta: `${API}/reasignar`, como: 'laura', cuerpo: conIds({ de: 'sofia', a: 'laura' }) },
  { nombre: 'reasignar sin datos → 400', metodo: 'POST', ruta: `${API}/reasignar`, como: 'admin', cuerpo: {} },
  { nombre: 'reasignar al mismo → 400', metodo: 'POST', ruta: `${API}/reasignar`, como: 'admin', cuerpo: conIds({ de: 'sofia', a: 'sofia' }) },
  { nombre: 'reasignar a uno de baja → 400', metodo: 'POST', ruta: `${API}/reasignar`, como: 'admin', cuerpo: conIds({ de: 'sofia', a: 'ricardo' }) },
  { nombre: 'reasignar de otra agencia → 400', metodo: 'POST', ruta: `${API}/reasignar`, como: 'adminBajio', cuerpo: conIds({ de: 'sofia', a: 'laura' }) },
  { nombre: 'reasignar de uno sin pendientes', status: 200, metodo: 'POST', ruta: `${API}/reasignar`, como: 'admin', cuerpo: conIds({ de: 'ricardo', a: 'laura' }) },
  { nombre: 'reasignar lo de sofia a laura', status: 200, metodo: 'POST', ruta: `${API}/reasignar`, como: 'admin', cuerpo: conIds({ de: 'sofia', a: 'laura' }) },

  // Estado final.
  { nombre: 'mi día final (laura)', ruta: `${API}/mi-dia`, como: 'laura' },
  { nombre: 'mi día final (sofia)', ruta: `${API}/mi-dia`, como: 'sofia' },
  { nombre: 'equipo final', ruta: `${API}/equipo`, como: 'admin' },
  { nombre: 'contador final', ruta: `${API}/resumen`, como: 'laura' },
  { nombre: 'del prospecto al final', ruta: (c) => `${API}?prospecto=${c.id(REG.prospecto)}`, como: 'admin' },
  { nombre: 'de la reservación al final', ruta: (c) => `${API}?reservacion=${c.id(REG.reservacionLaura)}`, como: 'admin' },
];

// Consultas de listas: desempate libre (ver DIA_LIBRE). Lo de un registro ('?prospecto=...') es la respuesta misma.
const rutaDe = (p) => String(p.ruta);
export default pasos.map((p) => {
  if (p.metodo) return p;
  if (rutaDe(p).includes('/mi-dia')) return { ...p, ordenLibre: DIA_LIBRE };
  if (rutaDe(p).includes('/equipo')) return { ...p, ordenLibre: EQUIPO_LIBRE };
  if (rutaDe(p).includes('${API}?')) return { ...p, ordenLibre: [''] };
  return p;
});

function login(clave, userId, password) {
  return {
    nombre: `login ${userId}`,
    metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId, password }, status: 200,
    guardar: (c, r) => { if (r.cuerpo?.token) c.sesiones[clave] = r.cuerpo.token; },
  };
}
