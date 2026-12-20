// Escenarios de la bandeja de Autorizaciones (requiere las sesiones de 01-auth.js).
// Los agentes registran cobros y pagos a proveedores que quedan por autorizar;
// el Administrador los autoriza (se aplican) o los rechaza (quedan cancelados).
const R = {
  cobro1: '6ad1ae1976de311e591c6f79', // de sofia, con saldo del cliente
  cobro2: '6ad1ae1976de311e591c6f7d',
  prov1: '6ad1ae1976de311e591c6f87', // servicio con saldo al proveedor
  prov2: '6ad1ae1976de311e591c6f77',
  aCancelar: '6ad1ae1976de311e591c6f7f', // se cancela con pagos por autorizar
};
const API = '/api/autorizaciones';
const accion = (tipo, clave, que) => (c) => `${API}/${tipo}/${c.ids[clave]}/${que}`;
const cobro = (clave, monto, formaPago) => (c) => ({ idReservacion: c.id(R[clave]), monto, formaPago });
const pagoProv = (clave, monto, formaPago) => (c) => ({ idReservacion: c.id(R[clave]), idDetalle: c.ids[`serv-${clave}`], monto, formaPago });
const servicio = (clave) => ({
  nombre: `servicio de ${clave}`, ruta: (c) => `/api/pagos-proveedor/reservacion/${c.id(R[clave])}`, como: 'admin',
  guardar: (c, r) => { c.ids[`serv-${clave}`] = r.cuerpo?.detalles?.[0]?.idDetalle; },
});
const guardarId = (clave) => (c, r) => { c.ids[clave] = r.cuerpo?._id; };

export default [
  login('sofia', 'sofia.mendez', 'Sofia#2025'),
  { nombre: 'la empresa pide autorizar todo', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia/configuracion', como: 'admin', cuerpo: { autorizarPagosClientes: true, autorizarPagosProveedores: true } },
  { nombre: 'contador inicial', ruta: `${API}/resumen`, como: 'admin' },
  { nombre: 'bandeja inicial', ruta: API, como: 'admin' },
  { nombre: 'bandeja siendo agente → 403', ruta: API, como: 'laura' },
  { nombre: 'contador siendo superAdmin → 403', ruta: `${API}/resumen`, como: 'superadmin' },

  // Los agentes registran pagos (quedan por autorizar).
  servicio('prov1'), servicio('prov2'), servicio('aCancelar'),
  { nombre: 'cobro por autorizar (laura)', status: 201, metodo: 'POST', ruta: '/api/pagos', como: 'laura', cuerpo: cobro('cobro1', 1500, 'Transferencia'), guardar: guardarId('c1') },
  { nombre: 'cobro por autorizar (sofia)', status: 201, metodo: 'POST', ruta: '/api/pagos', como: 'sofia', cuerpo: cobro('cobro2', 800.25, 'Efectivo'), guardar: guardarId('c2') },
  { nombre: 'pago a proveedor por autorizar (laura)', status: 201, metodo: 'POST', ruta: '/api/pagos-proveedor', como: 'laura', cuerpo: pagoProv('prov1', 3000, 'Transferencia'), guardar: guardarId('p1') },
  { nombre: 'pago a proveedor por autorizar (sofia)', status: 201, metodo: 'POST', ruta: '/api/pagos-proveedor', como: 'sofia', cuerpo: pagoProv('prov2', 1000, 'Depósito'), guardar: guardarId('p2') },
  { nombre: 'cobro en reservación que se cancelará', status: 201, metodo: 'POST', ruta: '/api/pagos', como: 'laura', cuerpo: cobro('aCancelar', 100, 'Efectivo'), guardar: guardarId('c3') },
  { nombre: 'pago a proveedor en reservación que se cancelará', status: 201, metodo: 'POST', ruta: '/api/pagos-proveedor', como: 'laura', cuerpo: pagoProv('aCancelar', 100, 'Efectivo'), guardar: guardarId('p3') },
  { nombre: 'contador con pendientes', ruta: `${API}/resumen`, como: 'admin' },
  { nombre: 'bandeja con pendientes', ruta: API, como: 'admin' },
  { nombre: 'bandeja de otra agencia (vacía)', ruta: API, como: 'adminBajio' },

  // Errores.
  { nombre: 'autorizar siendo agente → 403', metodo: 'POST', ruta: accion('cliente', 'c1', 'autorizar'), como: 'laura' },
  { nombre: 'autorizar de otra agencia → 404', metodo: 'POST', ruta: accion('cliente', 'c1', 'autorizar'), como: 'adminBajio' },
  { nombre: 'tipo inválido → 400', metodo: 'POST', ruta: accion('otro', 'c1', 'autorizar'), como: 'admin' },
  { nombre: 'tipo equivocado → 404', metodo: 'POST', ruta: accion('proveedor', 'c1', 'autorizar'), como: 'admin' },
  { nombre: 'id mal formado → 400', metodo: 'POST', ruta: `${API}/cliente/abc/autorizar`, como: 'admin' },
  { nombre: 'pago que no existe → 404', metodo: 'POST', ruta: (c) => `${API}/cliente/${c.id('0000000000000000000000ff')}/autorizar`, como: 'admin' },

  // Autorizar y rechazar cobros.
  { nombre: 'autorizar cobro', status: 200, metodo: 'POST', ruta: accion('cliente', 'c1', 'autorizar'), como: 'admin' },
  { nombre: 'autorizar otra vez → 409', metodo: 'POST', ruta: accion('cliente', 'c1', 'autorizar'), como: 'admin' },
  { nombre: 'rechazar uno ya autorizado → 409', metodo: 'POST', ruta: accion('cliente', 'c1', 'rechazar'), como: 'admin', cuerpo: { motivo: 'x' } },
  { nombre: 'rechazar sin motivo → 400', metodo: 'POST', ruta: accion('cliente', 'c2', 'rechazar'), como: 'admin', cuerpo: { motivo: '   ' } },
  { nombre: 'rechazar cobro', status: 200, metodo: 'POST', ruta: accion('cliente', 'c2', 'rechazar'), como: 'admin', cuerpo: { motivo: ' No se recibió el depósito ' } },
  { nombre: 'autorizar uno rechazado → 409', metodo: 'POST', ruta: accion('cliente', 'c2', 'autorizar'), como: 'admin' },

  // Autorizar y rechazar pagos a proveedores.
  { nombre: 'autorizar pago a proveedor', status: 200, metodo: 'POST', ruta: accion('proveedor', 'p1', 'autorizar'), como: 'admin' },
  { nombre: 'rechazar pago a proveedor', status: 200, metodo: 'POST', ruta: accion('proveedor', 'p2', 'rechazar'), como: 'admin', cuerpo: { motivo: 'x'.repeat(320) } },

  // Reservación cancelada con pagos por autorizar: no se aplican; se rechazan.
  { nombre: 'cancelar la reservación', status: 200, metodo: 'PATCH', ruta: (c) => `/api/reservaciones/${c.id(R.aCancelar)}/cancelar`, como: 'admin', cuerpo: { motivo: 'El cliente desistió' } },
  { nombre: 'autorizar cobro de cancelada → 409', metodo: 'POST', ruta: accion('cliente', 'c3', 'autorizar'), como: 'admin' },
  { nombre: 'autorizar pago a proveedor de cancelada → 409', metodo: 'POST', ruta: accion('proveedor', 'p3', 'autorizar'), como: 'admin' },
  { nombre: 'rechazar cobro de cancelada', status: 200, metodo: 'POST', ruta: accion('cliente', 'c3', 'rechazar'), como: 'admin', cuerpo: { motivo: 'Reservación cancelada' } },
  { nombre: 'rechazar pago a proveedor de cancelada', status: 200, metodo: 'POST', ruta: accion('proveedor', 'p3', 'rechazar'), como: 'admin', cuerpo: { motivo: 'Reservación cancelada' } },

  // Estado final.
  { nombre: 'contador final', ruta: `${API}/resumen`, como: 'admin' },
  { nombre: 'bandeja final', ruta: API, como: 'admin' },
  { nombre: 'cuenta del cliente con el cobro autorizado', ruta: (c) => `/api/pagos/resumen/${c.id(R.cobro1)}`, como: 'admin' },
  { nombre: 'cuenta del cliente con el cobro rechazado', ruta: (c) => `/api/pagos/resumen/${c.id(R.cobro2)}`, como: 'admin' },
  { nombre: 'proveedores con el pago autorizado', ruta: (c) => `/api/pagos-proveedor/reservacion/${c.id(R.prov1)}`, como: 'admin' },
  { nombre: 'proveedores con el pago rechazado', ruta: (c) => `/api/pagos-proveedor/reservacion/${c.id(R.prov2)}`, como: 'admin' },
  { nombre: 'reservación con el abono aplicado', ruta: (c) => `/api/reservaciones/${c.id(R.cobro1)}`, como: 'admin' },
];

function login(clave, userId, password) {
  return {
    nombre: `login ${userId}`,
    metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId, password }, status: 200,
    guardar: (c, r) => { if (r.cuerpo?.token) c.sesiones[clave] = r.cuerpo.token; },
  };
}
