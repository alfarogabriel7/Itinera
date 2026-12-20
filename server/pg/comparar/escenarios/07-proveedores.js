// Escenarios de /api/proveedores (requiere las sesiones de 01-auth.js).
const HILTON = '6ad1ae1976de311e591c6e53';
const INTERJET_BAJIO = '6ad1ae1976de311e591c6e54'; // de otra agencia, sin % guardado

const VALIDACION = 'mensaje de validación (Mongoose en inglés / texto propio)';
const proveedor = (clave) => (c) => `/api/proveedores/${c.ids[clave]}`;
const nuevo = {
  nombreProveedor: '  Proveedor Comparación ', telefono1: ' 5554445555 ', telefono2: '',
  numeroCuenta1: '012345678901234567', numeroCuenta2: '', porcentajeComision: 12.5,
};

export default [
  login('sofia', 'sofia.mendez', 'Sofia#2025'),

  // Listados.
  { nombre: 'lista (Administrador)', ruta: '/api/proveedores', como: 'admin' },
  { nombre: 'lista (Agente)', ruta: '/api/proveedores', como: 'laura' },
  { nombre: 'lista (otra agencia)', ruta: '/api/proveedores', como: 'adminBajio' },
  { nombre: 'lista siendo superAdmin → 403', ruta: '/api/proveedores', como: 'superadmin' },
  { nombre: 'lista ordenada por nombre', ruta: '/api/proveedores?orden=nombre', como: 'admin' },
  { nombre: 'búsqueda sin acento', ruta: '/api/proveedores?q=cancun', como: 'admin' },
  { nombre: 'búsqueda con comodín', ruta: '/api/proveedores?q=_', como: 'admin' },
  { nombre: 'filtro estatus Baja', ruta: '/api/proveedores?estatus=Baja', como: 'admin' },
  { nombre: 'paginación', ruta: '/api/proveedores?pagina=2&porPagina=2&orden=nombre', como: 'admin' },

  // Detalle.
  { nombre: 'detalle', ruta: (c) => `/api/proveedores/${c.id(HILTON)}`, como: 'laura' },
  { nombre: 'detalle sin % guardado (default 0)', ruta: (c) => `/api/proveedores/${c.id(INTERJET_BAJIO)}`, como: 'adminBajio' },
  { nombre: 'detalle de otra agencia → 403', ruta: (c) => `/api/proveedores/${c.id(INTERJET_BAJIO)}`, como: 'admin' },
  { nombre: 'id mal formado → 400', ruta: '/api/proveedores/abc', como: 'admin' },
  { nombre: 'id que no existe → 404', ruta: (c) => `/api/proveedores/${c.id('0000000000000000000000ff')}`, como: 'admin' },

  // Alta (cualquier usuario de la empresa).
  { nombre: 'alta (Agente)', status: 201, metodo: 'POST', ruta: '/api/proveedores', como: 'laura', cuerpo: nuevo, guardar: (c, r) => { c.ids.prov = r.cuerpo?._id; } },
  { nombre: 'alta mínima (sin %)', status: 201, metodo: 'POST', ruta: '/api/proveedores', como: 'admin',
    cuerpo: { nombreProveedor: 'Mínimo', telefono1: '1', numeroCuenta1: '123' }, guardar: (c, r) => { c.ids.provMin = r.cuerpo?._id; } },
  { nombre: 'alta con la empresa en el body (se ignora)', status: 201, metodo: 'POST', ruta: '/api/proveedores', como: 'admin',
    cuerpo: (c) => ({ nombreProveedor: 'Con empresa', telefono1: '1', numeroCuenta1: '1', empresa: c.id('6ad1ae1976de311e591c6e42') }) },
  { nombre: 'alta sin nombre → 400', metodo: 'POST', ruta: '/api/proveedores', como: 'admin', cuerpo: { telefono1: '1', numeroCuenta1: '1' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta sin cuenta → 400', metodo: 'POST', ruta: '/api/proveedores', como: 'admin', cuerpo: { nombreProveedor: 'X', telefono1: '1' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con cuenta con letras → 400', metodo: 'POST', ruta: '/api/proveedores', como: 'admin', cuerpo: { nombreProveedor: 'X', telefono1: '1', numeroCuenta1: '12A' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con cuenta 2 larga → 400', metodo: 'POST', ruta: '/api/proveedores', como: 'admin', cuerpo: { nombreProveedor: 'X', telefono1: '1', numeroCuenta1: '1', numeroCuenta2: '1'.repeat(19) }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con % negativo → 400', metodo: 'POST', ruta: '/api/proveedores', como: 'admin', cuerpo: { nombreProveedor: 'X', telefono1: '1', numeroCuenta1: '1', porcentajeComision: -1 }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con % mayor a 100 → 400', metodo: 'POST', ruta: '/api/proveedores', como: 'admin', cuerpo: { nombreProveedor: 'X', telefono1: '1', numeroCuenta1: '1', porcentajeComision: 101 }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con % no numérico → 400', metodo: 'POST', ruta: '/api/proveedores', como: 'admin', cuerpo: { nombreProveedor: 'X', telefono1: '1', numeroCuenta1: '1', porcentajeComision: 'abc' }, diferenciaEsperada: VALIDACION },
  { nombre: 'alta con estatus inválido → 400', metodo: 'POST', ruta: '/api/proveedores', como: 'admin', cuerpo: { nombreProveedor: 'X', telefono1: '1', numeroCuenta1: '1', estatus: 'Otro' }, diferenciaEsperada: VALIDACION },
  { nombre: 'detalle del nuevo', ruta: proveedor('prov'), como: 'admin' },

  // Edición.
  { nombre: 'editar teléfonos y % (Agente)', status: 200, metodo: 'PUT', ruta: proveedor('prov'), como: 'sofia', cuerpo: { telefono2: '5556667777', porcentajeComision: '15' } },
  { nombre: 'editar sin cambios', status: 200, metodo: 'PUT', ruta: proveedor('prov'), como: 'sofia', cuerpo: { porcentajeComision: 15 } },
  { nombre: 'agregar cuenta 2', status: 200, metodo: 'PUT', ruta: proveedor('prov'), como: 'admin', cuerpo: { numeroCuenta2: ' 998877 ' } },
  { nombre: 'quitar cuenta 2 y teléfono 2', status: 200, metodo: 'PUT', ruta: proveedor('prov'), como: 'admin', cuerpo: { numeroCuenta2: '', telefono2: '' } },
  { nombre: 'nombre vacío → 400', metodo: 'PUT', ruta: proveedor('prov'), como: 'admin', cuerpo: { nombreProveedor: ' ' }, diferenciaEsperada: VALIDACION },
  { nombre: 'cuenta con letras al editar → 400', metodo: 'PUT', ruta: proveedor('prov'), como: 'admin', cuerpo: { numeroCuenta1: 'ABC' }, diferenciaEsperada: VALIDACION },
  { nombre: 'dar de baja siendo Agente → 403', metodo: 'PUT', ruta: proveedor('prov'), como: 'laura', cuerpo: { estatus: 'Baja' } },
  { nombre: 'dar de baja (Administrador)', status: 200, metodo: 'PUT', ruta: proveedor('prov'), como: 'admin', cuerpo: { estatus: 'Baja' } },
  { nombre: 'editar dado de baja siendo Agente (sigue en Baja)', status: 200, metodo: 'PUT', ruta: proveedor('prov'), como: 'laura', cuerpo: { estatus: 'Baja', telefono1: '5550000001' } },
  { nombre: 'reactivar siendo Agente', status: 200, metodo: 'PUT', ruta: proveedor('prov'), como: 'laura', cuerpo: { estatus: 'Activo' } },
  { nombre: 'editar de otra agencia → 403', metodo: 'PUT', ruta: (c) => `/api/proveedores/${c.id(INTERJET_BAJIO)}`, como: 'admin', cuerpo: { telefono1: '1' } },
  { nombre: 'editar el de su agencia (otra agencia)', status: 200, metodo: 'PUT', ruta: (c) => `/api/proveedores/${c.id(INTERJET_BAJIO)}`, como: 'adminBajio', cuerpo: { porcentajeComision: 5 } },
  { nombre: 'borrar no existe → 404', metodo: 'DELETE', ruta: proveedor('provMin'), como: 'admin' },

  { nombre: 'lista final', ruta: '/api/proveedores?orden=nombre', como: 'admin' },
];

function login(clave, userId, password) {
  return {
    nombre: `login ${userId}`,
    metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId, password }, status: 200,
    guardar: (c, r) => { if (r.cuerpo?.token) c.sesiones[clave] = r.cuerpo.token; },
  };
}
