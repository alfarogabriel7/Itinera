// Escenarios de pagos a proveedores (requiere las sesiones de 01-auth.js).
// La empresa de admin/laura/sofia pide autorizar los pagos de los agentes:
// lo de los agentes queda Pendiente y lo del Administrador se aplica directo.
const R = {
  sofia: '6ad1ae1976de311e591c6f87', // activa, 1 servicio pagado a la mitad
  laura: '6ad1ae1976de311e591c6f71', // activa, 1 servicio sin pagos
  completada: '6ad1ae1976de311e591c6e67', // proveedores pagados
  usd: '6b0372526df1aeacf3fcab75',
  cancelada: '6ad1ae1976de311e591c6e55',
};
const VALIDACION = 'mensaje de validación (Mongoose en inglés / texto propio)';
const API = '/api/pagos-proveedor';
const res = (clave) => (c) => c.id(R[clave]);
const cuenta = (clave) => (c) => `${API}/reservacion/${c.id(R[clave])}`;
const cancelar = (clave) => (c) => `${API}/${c.ids[clave]}/cancelar`;
// Pago al servicio guardado en c.ids[servicio] de la reservación `clave`.
const pago = (clave, servicio, datos) => (c) => ({ idReservacion: c.id(R[clave]), idDetalle: c.ids[servicio], ...datos });
const pendientes = (query = '') => `${API}/pendientes?porPagina=100${query}`;

export default [
  login('sofia', 'sofia.mendez', 'Sofia#2025'),
  { nombre: 'la empresa pide autorizar pagos a proveedores', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia/configuracion', como: 'admin', cuerpo: { autorizarPagosProveedores: true } },

  // Estado de cuenta con proveedores.
  { nombre: 'estado de cuenta (agente)', ruta: cuenta('sofia'), como: 'laura',
    guardar: (c, r) => { c.ids.servSofia = r.cuerpo?.detalles?.[0]?.idDetalle; c.ids.prov = r.cuerpo?.detalles?.[0]?.proveedor?.id; } },
  { nombre: 'estado de cuenta sin pagos', ruta: cuenta('laura'), como: 'laura', guardar: (c, r) => { c.ids.servLaura = r.cuerpo?.detalles?.[0]?.idDetalle; } },
  { nombre: 'estado de cuenta en USD', ruta: cuenta('usd'), como: 'admin', guardar: (c, r) => { c.ids.servUsd = r.cuerpo?.detalles?.[0]?.idDetalle; } },
  { nombre: 'estado de cuenta completada', ruta: cuenta('completada'), como: 'admin', guardar: (c, r) => { c.ids.deCompletada = r.cuerpo?.pagos?.[0]?._id; } },
  { nombre: 'estado de cuenta cancelada', ruta: cuenta('cancelada'), como: 'admin' },
  { nombre: 'estado de cuenta de otra agencia → 403', ruta: cuenta('sofia'), como: 'adminBajio' },
  { nombre: 'estado de cuenta mal formado → 400', ruta: `${API}/reservacion/abc`, como: 'admin' },
  { nombre: 'estado de cuenta que no existe → 404', ruta: (c) => `${API}/reservacion/${c.id('0000000000000000000000ff')}`, como: 'admin' },

  // Listado.
  { nombre: 'pagos de la empresa', ruta: `${API}?porPagina=10`, como: 'admin' },
  { nombre: 'pagos que capturé (paginado)', ruta: `${API}?mios=1&porPagina=5&pagina=2`, como: 'admin' },
  { nombre: 'pagos de un proveedor', ruta: (c) => `${API}?idProveedor=${c.ids.prov}&porPagina=100`, como: 'laura' },
  { nombre: 'pagos de una reservación', ruta: (c) => `${API}?idReservacion=${res('sofia')(c)}`, como: 'admin' },
  { nombre: 'pagos con proveedor mal formado → 400', ruta: `${API}?idProveedor=abc`, como: 'admin' },
  { nombre: 'pagos con reservación mal formada → 400', ruta: `${API}?idReservacion=abc`, como: 'admin' },
  { nombre: 'pagos con agente mal formado → 400', ruta: `${API}?agente=abc`, como: 'admin' },
  { nombre: 'pagos de otra agencia (vacío)', ruta: (c) => `${API}?idReservacion=${res('sofia')(c)}`, como: 'adminBajio' },
  { nombre: 'pagos siendo superAdmin → 403', ruta: API, como: 'superadmin' },

  // Pendientes de pago.
  { nombre: 'por pagar', ruta: pendientes(), como: 'admin' },
  { nombre: 'por pagar: viajes iniciados', ruta: pendientes('&urgencia=iniciado'), como: 'admin' },
  { nombre: 'por pagar: próximos 7 días', ruta: pendientes('&urgencia=7'), como: 'admin' },
  { nombre: 'por pagar: próximos 30 días', ruta: pendientes('&urgencia=30'), como: 'admin' },
  { nombre: 'por pagar: más adelante', ruta: pendientes('&urgencia=mas'), como: 'admin' },
  { nombre: 'por pagar con búsqueda (destino o cliente)', ruta: pendientes('&q=cancun'), como: 'admin' },
  { nombre: 'por pagar con búsqueda (proveedor)', ruta: pendientes('&q=hotel'), como: 'admin' },
  { nombre: 'por pagar (página 2)', ruta: `${API}/pendientes?porPagina=5&pagina=2`, como: 'admin' },
  { nombre: 'por pagar del agente (su cartera)', ruta: pendientes(), como: 'laura' },
  { nombre: 'por pagar: solo lo que vendí', ruta: pendientes('&mios=1'), como: 'sofia' },
  { nombre: 'por pagar de otra agencia', ruta: pendientes(), como: 'adminBajio' },

  // Pagos de agentes: quedan por autorizar.
  { nombre: 'pago de agente (por autorizar)', status: 201, metodo: 'POST', ruta: API, como: 'laura',
    cuerpo: pago('sofia', 'servSofia', { monto: 1000, formaPago: 'Transferencia', referencia: ' SPEI-9 ' }),
    guardar: (c, r) => { c.ids.pendLaura = r.cuerpo?._id; } },
  { nombre: 'pago de agente con fecha anterior', status: 201, metodo: 'POST', ruta: API, como: 'sofia',
    cuerpo: pago('sofia', 'servSofia', { monto: 500, formaPago: 'Depósito', fecha: '2026-12-02' }),
    guardar: (c, r) => { c.ids.pendSofia = r.cuerpo?._id; } },
  { nombre: 'estado de cuenta con pagos por autorizar', ruta: cuenta('sofia'), como: 'sofia' },
  { nombre: 'pago que rebasa (contando los por autorizar) → 400', metodo: 'POST', ruta: API, como: 'admin',
    cuerpo: pago('sofia', 'servSofia', { monto: 15658.51, formaPago: 'Efectivo' }) },

  // Pagos del Administrador: se aplican directo.
  { nombre: 'pago del Administrador', status: 201, metodo: 'POST', ruta: API, como: 'admin',
    cuerpo: pago('sofia', 'servSofia', { monto: 2000.499, formaPago: 'Transferencia', referencia: 'REF 1' }),
    guardar: (c, r) => { c.ids.aplicado = r.cuerpo?._id; } },
  { nombre: 'pago en USD', status: 201, metodo: 'POST', ruta: API, como: 'admin', cuerpo: pago('usd', 'servUsd', { monto: 100, formaPago: 'Tarjeta de Crédito' }) },
  { nombre: 'pago en cero → 400', metodo: 'POST', ruta: API, como: 'admin', cuerpo: pago('sofia', 'servSofia', { monto: 0, formaPago: 'Efectivo' }) },
  { nombre: 'pago con fecha futura → 400', metodo: 'POST', ruta: API, como: 'admin', cuerpo: pago('sofia', 'servSofia', { monto: 1, formaPago: 'Efectivo', fecha: '2099-01-01' }) },
  { nombre: 'pago a un servicio de otra reservación → 400', metodo: 'POST', ruta: API, como: 'admin', cuerpo: pago('sofia', 'servUsd', { monto: 1, formaPago: 'Efectivo' }) },
  { nombre: 'pago con servicio mal formado → 400', metodo: 'POST', ruta: API, como: 'admin', cuerpo: (c) => ({ idReservacion: res('sofia')(c), idDetalle: 'abc', monto: 1, formaPago: 'Efectivo' }) },
  { nombre: 'pago sin servicio → 400', metodo: 'POST', ruta: API, como: 'admin', cuerpo: (c) => ({ idReservacion: res('sofia')(c), monto: 1, formaPago: 'Efectivo' }) },
  { nombre: 'pago sin reservación → 400', metodo: 'POST', ruta: API, como: 'admin', cuerpo: { monto: 1, formaPago: 'Efectivo' } },
  { nombre: 'pago de reservación que no existe → 404', metodo: 'POST', ruta: API, como: 'admin', cuerpo: (c) => ({ idReservacion: c.id('0000000000000000000000ff'), monto: 1, formaPago: 'Efectivo' }) },
  { nombre: 'pago de reservación cancelada → 400', metodo: 'POST', ruta: API, como: 'admin', cuerpo: (c) => ({ idReservacion: res('cancelada')(c), monto: 1, formaPago: 'Efectivo' }) },
  { nombre: 'pago con forma de pago inválida → 400', metodo: 'POST', ruta: API, como: 'admin', cuerpo: pago('sofia', 'servSofia', { monto: 1, formaPago: 'Cheque' }), diferenciaEsperada: VALIDACION },
  { nombre: 'pago sin forma de pago → 400', metodo: 'POST', ruta: API, como: 'laura', cuerpo: pago('sofia', 'servSofia', { monto: 1 }), diferenciaEsperada: VALIDACION },
  { nombre: 'pago de otra agencia → 403', metodo: 'POST', ruta: API, como: 'adminBajio', cuerpo: pago('sofia', 'servSofia', { monto: 1, formaPago: 'Efectivo' }) },
  { nombre: 'pago siendo superAdmin → 403', metodo: 'POST', ruta: API, como: 'superadmin', cuerpo: pago('sofia', 'servSofia', { monto: 1, formaPago: 'Efectivo' }) },

  // Cancelación.
  { nombre: 'cancelar siendo agente → 403', metodo: 'PATCH', ruta: cancelar('aplicado'), como: 'laura', cuerpo: { motivo: 'x' } },
  { nombre: 'cancelar sin motivo → 400', metodo: 'PATCH', ruta: cancelar('aplicado'), como: 'admin', cuerpo: {} },
  { nombre: 'cancelar uno por autorizar (= rechazarlo)', status: 200, metodo: 'PATCH', ruta: cancelar('pendLaura'), como: 'admin', cuerpo: { motivo: ' Monto equivocado ' } },
  { nombre: 'cancelar otra vez → 400', metodo: 'PATCH', ruta: cancelar('pendLaura'), como: 'admin', cuerpo: { motivo: 'otra vez' } },
  { nombre: 'cancelar un pago aplicado', status: 200, metodo: 'PATCH', ruta: cancelar('aplicado'), como: 'admin', cuerpo: { motivo: 'Duplicado' } },
  { nombre: 'cancelar de otra agencia → 403', metodo: 'PATCH', ruta: cancelar('pendSofia'), como: 'adminBajio', cuerpo: { motivo: 'x' } },
  { nombre: 'cancelar mal formado → 400', metodo: 'PATCH', ruta: `${API}/abc/cancelar`, como: 'admin', cuerpo: { motivo: 'x' } },
  { nombre: 'cancelar uno que no existe → 404', metodo: 'PATCH', ruta: (c) => `${API}/${c.id('0000000000000000000000ff')}/cancelar`, como: 'admin', cuerpo: { motivo: 'x' } },
  { nombre: 'cancelar un pago de una completada (la reactiva)', status: 200, metodo: 'PATCH', ruta: cancelar('deCompletada'), como: 'admin', cuerpo: { motivo: 'Lo devolvió el banco' } },
  { nombre: 'estado de cuenta de la reactivada', ruta: cuenta('completada'), como: 'admin' },

  // Sin autorización: el pago del agente se aplica directo.
  { nombre: 'la empresa deja de pedir autorización', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia/configuracion', como: 'admin', cuerpo: { autorizarPagosProveedores: false } },
  { nombre: 'pago de agente (directo, liquida)', status: 201, metodo: 'POST', ruta: API, como: 'laura', cuerpo: pago('laura', 'servLaura', { monto: 7306.2, formaPago: 'Efectivo' }) },
  { nombre: 'pago que rebasa por centavos → 400', metodo: 'POST', ruta: API, como: 'laura', cuerpo: pago('laura', 'servLaura', { monto: 0.01, formaPago: 'Efectivo' }) },

  // Comprobantes: el archivo pasa a Storage en la fase 5.
  { nombre: 'comprobante (Mongo: no tiene → 404)', ruta: (c) => `${API}/${c.ids.pendSofia}/comprobante`, como: 'admin', diferenciaEsperada: 'comprobantes: 501 hasta la fase 5 (Storage)' },

  // Estado final.
  { nombre: 'estado de cuenta final', ruta: cuenta('sofia'), como: 'admin' },
  { nombre: 'estado de cuenta liquidada', ruta: cuenta('laura'), como: 'admin' },
  { nombre: 'pagos finales de la reservación', ruta: (c) => `${API}?idReservacion=${res('sofia')(c)}`, como: 'admin' },
  { nombre: 'por pagar final', ruta: pendientes(), como: 'admin' },
  { nombre: 'reservación con lo pagado por servicio', ruta: (c) => `/api/reservaciones/${res('sofia')(c)}`, como: 'admin' },
  { nombre: 'reservación reactivada', ruta: (c) => `/api/reservaciones/${res('completada')(c)}`, como: 'admin' },
];

function login(clave, userId, password) {
  return {
    nombre: `login ${userId}`,
    metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId, password }, status: 200,
    guardar: (c, r) => { if (r.cuerpo?.token) c.sesiones[clave] = r.cuerpo.token; },
  };
}
