// Escenarios de cobros al cliente (requiere las sesiones de 01-auth.js).
// La empresa de admin/laura/sofia pide autorizar los abonos de los agentes:
// lo de los agentes queda Pendiente y lo del Administrador se aplica directo.
const R = {
  sofia: '6ad1ae1976de311e591c6f79', // activa, 3 abonos, con saldo
  laura: '6ad1ae1976de311e591c6f71', // activa, con saldo
  completada: '6ad1ae1976de311e591c6f89', // liquidada y completada (de laura)
  usd: '6b0372526df1aeacf3fcab75', // del admin
  cancelada: '6ad1ae1976de311e591c6e55',
};
const VALIDACION = 'mensaje de validación (Mongoose en inglés / texto propio)';
const res = (clave) => (c) => c.id(R[clave]);
const resumen = (clave) => (c) => `/api/pagos/resumen/${c.id(R[clave])}`;
const cancelar = (clave) => (c) => `/api/pagos/${c.ids[clave]}/cancelar`;
const abono = (clave, datos) => (c) => ({ idReservacion: c.id(R[clave]), ...datos });
const cobranza = (query = '') => `/api/pagos/cobranza?porPagina=100${query}`;

export default [
  login('sofia', 'sofia.mendez', 'Sofia#2025'),
  { nombre: 'la empresa pide autorizar abonos', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia/configuracion', como: 'admin', cuerpo: { autorizarPagosClientes: true } },

  // Consulta.
  { nombre: 'abonos de una reservación', ruta: (c) => `/api/pagos?idReservacion=${res('sofia')(c)}`, como: 'admin' },
  { nombre: 'abonos que capturé (paginado)', ruta: '/api/pagos?mios=1&porPagina=5&pagina=2', como: 'laura' },
  { nombre: 'abonos de la empresa', ruta: '/api/pagos?porPagina=10', como: 'admin' },
  { nombre: 'abonos con agente mal formado → 400', ruta: '/api/pagos?agente=abc', como: 'admin' },
  { nombre: 'abonos con reservación mal formada → 400', ruta: '/api/pagos?idReservacion=abc', como: 'admin' },
  { nombre: 'abonos de otra agencia (vacío)', ruta: (c) => `/api/pagos?idReservacion=${res('sofia')(c)}`, como: 'adminBajio' },
  { nombre: 'abonos siendo superAdmin → 403', ruta: '/api/pagos', como: 'superadmin' },
  { nombre: 'resumen (agente)', ruta: resumen('sofia'), como: 'laura' },
  { nombre: 'resumen en USD', ruta: resumen('usd'), como: 'admin' },
  { nombre: 'resumen completada', ruta: resumen('completada'), como: 'admin',
    guardar: (c, r) => { c.ids.deCompletada = r.cuerpo?.pagos?.[0]?._id; } },
  { nombre: 'resumen de otra agencia → 403', ruta: resumen('sofia'), como: 'adminBajio' },
  { nombre: 'resumen mal formado → 400', ruta: '/api/pagos/resumen/abc', como: 'admin' },
  { nombre: 'resumen que no existe → 404', ruta: (c) => `/api/pagos/resumen/${c.id('0000000000000000000000ff')}`, como: 'admin' },

  // Cobranza.
  { nombre: 'cobranza', ruta: cobranza(), como: 'admin' },
  { nombre: 'cobranza por saldo', ruta: cobranza('&orden=saldo'), como: 'admin' },
  { nombre: 'cobranza por avance', ruta: cobranza('&orden=avance'), como: 'admin' },
  { nombre: 'cobranza: viajes iniciados', ruta: cobranza('&urgencia=iniciado'), como: 'admin' },
  { nombre: 'cobranza: próximos 7 días', ruta: cobranza('&urgencia=7'), como: 'admin' },
  { nombre: 'cobranza: próximos 30 días', ruta: cobranza('&urgencia=30'), como: 'admin' },
  { nombre: 'cobranza: más adelante', ruta: cobranza('&urgencia=mas'), como: 'admin' },
  { nombre: 'cobranza con búsqueda', ruta: cobranza('&q=cancun'), como: 'admin' },
  { nombre: 'cobranza con liquidadas (página 2)', ruta: '/api/pagos/cobranza?incluirLiquidadas=1&porPagina=10&pagina=2', como: 'admin' },
  { nombre: 'cobranza del agente (su cartera)', ruta: cobranza(), como: 'laura' },
  { nombre: 'cobranza: solo lo que vendí', ruta: cobranza('&mios=1'), como: 'sofia' },
  { nombre: 'cobranza de otra agencia', ruta: cobranza(), como: 'adminBajio' },

  // Abonos de agentes: quedan por autorizar.
  { nombre: 'abono de agente (por autorizar)', status: 201, metodo: 'POST', ruta: '/api/pagos', como: 'laura',
    cuerpo: abono('sofia', { monto: 1000, formaPago: 'Transferencia', referencia: ' SPEI-123 ' }),
    guardar: (c, r) => { c.ids.pendLaura = r.cuerpo?._id; } },
  { nombre: 'abono de agente con fecha anterior', status: 201, metodo: 'POST', ruta: '/api/pagos', como: 'sofia',
    cuerpo: abono('sofia', { monto: 500.004, formaPago: 'Efectivo', fecha: '2026-12-01' }),
    guardar: (c, r) => { c.ids.pendSofia = r.cuerpo?._id; } },
  { nombre: 'resumen con abonos por autorizar', ruta: resumen('sofia'), como: 'sofia' },
  { nombre: 'abono que rebasa (contando los por autorizar) → 400', metodo: 'POST', ruta: '/api/pagos', como: 'admin',
    cuerpo: abono('sofia', { monto: 28344.01, formaPago: 'Efectivo' }) },

  // Abonos del Administrador: se aplican directo.
  { nombre: 'abono del Administrador', status: 201, metodo: 'POST', ruta: '/api/pagos', como: 'admin',
    cuerpo: abono('sofia', { monto: 1200.5, formaPago: 'Tarjeta de Crédito', referencia: 'AUT 998877' }),
    guardar: (c, r) => { c.ids.aplicado = r.cuerpo?._id; } },
  { nombre: 'abono en USD', status: 201, metodo: 'POST', ruta: '/api/pagos', como: 'admin', cuerpo: abono('usd', { monto: 10, formaPago: 'Depósito' }) },
  { nombre: 'abono en cero → 400', metodo: 'POST', ruta: '/api/pagos', como: 'admin', cuerpo: abono('sofia', { monto: 0, formaPago: 'Efectivo' }) },
  { nombre: 'abono no numérico → 400', metodo: 'POST', ruta: '/api/pagos', como: 'admin', cuerpo: abono('sofia', { monto: 'mucho', formaPago: 'Efectivo' }) },
  { nombre: 'abono con fecha futura → 400', metodo: 'POST', ruta: '/api/pagos', como: 'admin', cuerpo: abono('sofia', { monto: 1, formaPago: 'Efectivo', fecha: '2099-01-01' }) },
  { nombre: 'abono con día inexistente → 400', metodo: 'POST', ruta: '/api/pagos', como: 'admin', cuerpo: abono('sofia', { monto: 1, formaPago: 'Efectivo', fecha: '2026-02-31' }) },
  { nombre: 'abono con forma de pago inválida → 400', metodo: 'POST', ruta: '/api/pagos', como: 'admin', cuerpo: abono('sofia', { monto: 1, formaPago: 'Bitcoin' }), diferenciaEsperada: VALIDACION },
  { nombre: 'abono sin forma de pago → 400', metodo: 'POST', ruta: '/api/pagos', como: 'laura', cuerpo: abono('sofia', { monto: 1 }), diferenciaEsperada: VALIDACION },
  { nombre: 'abono con referencia muy larga → 400', metodo: 'POST', ruta: '/api/pagos', como: 'admin', cuerpo: abono('sofia', { monto: 1, formaPago: 'Efectivo', referencia: 'x'.repeat(61) }), diferenciaEsperada: VALIDACION },
  { nombre: 'abono a reservación cancelada → 400', metodo: 'POST', ruta: '/api/pagos', como: 'admin', cuerpo: abono('cancelada', { monto: 1, formaPago: 'Efectivo' }) },
  { nombre: 'abono a reservación completada → 400', metodo: 'POST', ruta: '/api/pagos', como: 'admin', cuerpo: abono('completada', { monto: 1, formaPago: 'Efectivo' }) },
  { nombre: 'abono sin reservación → 404', metodo: 'POST', ruta: '/api/pagos', como: 'admin', cuerpo: { monto: 1, formaPago: 'Efectivo' } },
  { nombre: 'abono a reservación mal formada → 400', metodo: 'POST', ruta: '/api/pagos', como: 'admin', cuerpo: { idReservacion: 'abc', monto: 1, formaPago: 'Efectivo' } },
  { nombre: 'abono de otra agencia → 403', metodo: 'POST', ruta: '/api/pagos', como: 'adminBajio', cuerpo: abono('sofia', { monto: 1, formaPago: 'Efectivo' }) },
  { nombre: 'abono siendo superAdmin → 403', metodo: 'POST', ruta: '/api/pagos', como: 'superadmin', cuerpo: abono('sofia', { monto: 1, formaPago: 'Efectivo' }) },

  // Cancelación.
  { nombre: 'cancelar siendo agente → 403', metodo: 'PATCH', ruta: cancelar('aplicado'), como: 'laura', cuerpo: { motivo: 'x' } },
  { nombre: 'cancelar sin motivo → 400', metodo: 'PATCH', ruta: cancelar('aplicado'), como: 'admin', cuerpo: { motivo: '  ' } },
  { nombre: 'cancelar uno por autorizar (= rechazarlo)', status: 200, metodo: 'PATCH', ruta: cancelar('pendLaura'), como: 'admin', cuerpo: { motivo: ' No llegó la transferencia ' } },
  { nombre: 'cancelar otra vez → 400', metodo: 'PATCH', ruta: cancelar('pendLaura'), como: 'admin', cuerpo: { motivo: 'otra vez' } },
  { nombre: 'cancelar un abono aplicado', status: 200, metodo: 'PATCH', ruta: cancelar('aplicado'), como: 'admin', cuerpo: { motivo: 'Capturado dos veces' } },
  { nombre: 'cancelar de otra agencia → 403', metodo: 'PATCH', ruta: cancelar('pendSofia'), como: 'adminBajio', cuerpo: { motivo: 'x' } },
  { nombre: 'cancelar mal formado → 400', metodo: 'PATCH', ruta: '/api/pagos/abc/cancelar', como: 'admin', cuerpo: { motivo: 'x' } },
  { nombre: 'cancelar uno que no existe → 404', metodo: 'PATCH', ruta: (c) => `/api/pagos/${c.id('0000000000000000000000ff')}/cancelar`, como: 'admin', cuerpo: { motivo: 'x' } },
  { nombre: 'cancelar un abono de una completada (la reactiva)', status: 200, metodo: 'PATCH', ruta: cancelar('deCompletada'), como: 'admin', cuerpo: { motivo: 'Tarjeta rechazada' } },
  { nombre: 'resumen de la reactivada', ruta: resumen('completada'), como: 'admin' },
  { nombre: 'la reactivada vuelve a recibir abonos', status: 201, metodo: 'POST', ruta: '/api/pagos', como: 'admin', cuerpo: abono('completada', { monto: 100, formaPago: 'Efectivo' }) },

  // Sin autorización: el abono del agente se aplica directo.
  { nombre: 'la empresa deja de pedir autorización', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia/configuracion', como: 'admin', cuerpo: { autorizarPagosClientes: false } },
  { nombre: 'abono de agente (directo)', status: 201, metodo: 'POST', ruta: '/api/pagos', como: 'laura', cuerpo: abono('laura', { monto: 3408, formaPago: 'Tarjeta de Débito' }) },
  { nombre: 'abono que rebasa por centavos → 400', metodo: 'POST', ruta: '/api/pagos', como: 'laura', cuerpo: abono('laura', { monto: 0.01, formaPago: 'Efectivo' }) },
  { nombre: 'resumen liquidada', ruta: resumen('laura'), como: 'laura' },

  // Comprobantes: el archivo pasa a Storage en la fase 5.
  { nombre: 'comprobante (Mongo: no tiene → 404)', ruta: (c) => `/api/pagos/${c.ids.pendSofia}/comprobante`, como: 'admin', diferenciaEsperada: 'comprobantes: 501 hasta la fase 5 (Storage)' },

  // Estado final.
  { nombre: 'resumen final', ruta: resumen('sofia'), como: 'admin' },
  { nombre: 'abonos finales de la reservación', ruta: (c) => `/api/pagos?idReservacion=${res('sofia')(c)}`, como: 'admin' },
  { nombre: 'cobranza final', ruta: cobranza(), como: 'admin' },
  { nombre: 'cobranza final con liquidadas', ruta: cobranza('&incluirLiquidadas=1&orden=avance'), como: 'admin' },
  { nombre: 'reservación con su abonado', ruta: (c) => `/api/reservaciones/${res('sofia')(c)}`, como: 'admin' },
  { nombre: 'reservación reactivada', ruta: (c) => `/api/reservaciones/${res('completada')(c)}`, como: 'admin' },
];

function login(clave, userId, password) {
  return {
    nombre: `login ${userId}`,
    metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId, password }, status: 200,
    guardar: (c, r) => { if (r.cuerpo?.token) c.sesiones[clave] = r.cuerpo.token; },
  };
}
