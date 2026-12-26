// Escenarios de la consulta de bitácora (requiere las sesiones de 01-auth.js).
// El _id de cada registro es un ObjectId en Mongo y un número consecutivo en Postgres.
const IGNORAR = ['datos.*._id'];
const API = '/api/bitacora';
const ids = {
  empresa: '6ad1ae1676de311e591c6e41',
  laura: '6ad1ae1676de311e591c6e45',
  cliente: '6ad1ae1976de311e591c6e49',
  reservacion: '6ad1ae1976de311e591c6ef1',
};
const de = (entidad, clave) => (c) => `${API}?entidad=${entidad}&entidadId=${c.id(ids[clave])}&porPagina=100`;

export default [
  // Un cambio nuevo, para ver que aparece en la consulta.
  { nombre: 'cambio en un cliente', status: 200, metodo: 'PUT', ruta: (c) => `/api/clientes/${c.id(ids.cliente)}`, como: 'admin', cuerpo: { ciudad: 'Querétaro' } },

  { nombre: 'bitácora de la empresa', ruta: API, como: 'admin', ignorar: IGNORAR },
  { nombre: 'bitácora (página 3)', ruta: `${API}?porPagina=10&pagina=3`, como: 'admin', ignorar: IGNORAR },
  { nombre: 'bitácora de clientes', ruta: `${API}?entidad=Cliente&porPagina=100`, como: 'admin', ignorar: IGNORAR },
  { nombre: 'bitácora de un cliente', ruta: de('Cliente', 'cliente'), como: 'admin', ignorar: IGNORAR },
  { nombre: 'bitácora de una reservación', ruta: de('Reservacion', 'reservacion'), como: 'admin', ignorar: IGNORAR },
  { nombre: 'bitácora de un agente', ruta: de('Agente', 'laura'), como: 'admin', ignorar: IGNORAR },
  { nombre: 'bitácora de la empresa misma', ruta: de('Empresa', 'empresa'), como: 'admin', ignorar: IGNORAR },
  { nombre: 'bitácora de pendientes', ruta: `${API}?entidad=Pendiente&porPagina=100`, como: 'admin', ignorar: IGNORAR },
  { nombre: 'bitácora de una entidad que no existe (vacía)', ruta: `${API}?entidad=Nada`, como: 'admin' },
  { nombre: 'entidadId mal formado → 400', ruta: `${API}?entidadId=abc`, como: 'admin' },
  { nombre: 'bitácora siendo agente → 403', ruta: API, como: 'laura' },
  { nombre: 'bitácora de otra agencia', ruta: API, como: 'adminBajio', ignorar: IGNORAR },
  { nombre: 'otra agencia no ve un cliente ajeno (vacía)', ruta: de('Cliente', 'cliente'), como: 'adminBajio' },
  { nombre: 'superAdmin ve todas las empresas', ruta: `${API}?porPagina=50`, como: 'superadmin', ignorar: IGNORAR },
  { nombre: 'superAdmin: empresas', ruta: `${API}?entidad=Empresa&porPagina=100`, como: 'superadmin', ignorar: IGNORAR },
];
