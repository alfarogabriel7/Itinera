// Escenarios del pago de comisiones (requiere las sesiones de 01-auth.js).
// Laura tiene 5 %, Sofía 0 % (solo pagos especiales), Ricardo está de Baja.
const API = '/api/comisiones';
const ids = {
  admin: '6ad1ae1676de311e591c6e44',
  laura: '6ad1ae1676de311e591c6e45',
  ricardo: '6ad1ae1676de311e591c6e46',
  sofia: '6ad1ae1676de311e591c6e47',
  adminBajio: '6ad1ae1676de311e591c6e48',
  // Reservaciones de Laura
  liquidadaA: '6ad1ae1976de311e591c6eff', // CDMX 43000, liquidada, sin pagar
  liquidadaB: '6ad1ae1976de311e591c6f0f', // CDMX 11500
  liquidadaC: '6ad1ae1976de311e591c6f1d', // Ixtapa 16100
  pagada: '6ad1ae1976de311e591c6ef1', // ya pagada (5 %)
  cancelada: '6ad1ae1976de311e591c6f4b',
  conSaldo: '6ad1ae1976de311e591c6f9d', // Activa, apenas con abonos
  // De Sofía
  deSofia: '6ad1ae1976de311e591c6f03', // Puerto Vallarta 11300, liquidada
  deSofia2: '6ad1ae1976de311e591c6f13', // Madrid 29100
};
const lista = (agente, desde, hasta, pagadas) => (c) =>
  `${API}?agente=${c.id(ids[agente])}&desde=${desde}&hasta=${hasta}${pagadas ? '&pagadas=1' : ''}`;
const pagar = (agente, reservaciones) => (c) => ({
  agente: c.id(ids[agente]),
  reservaciones: reservaciones.map(([clave, extra]) => ({ id: c.id(ids[clave]), ...extra })),
});
const revertir = (clave) => (c) => `${API}/${c.id(ids[clave])}/revertir`;

export default [
  // Consultas
  { nombre: 'pendientes de Laura (todo)', ruta: lista('laura', '2024-01-01', '2026-12-31'), como: 'admin' },
  { nombre: 'pagadas de Laura (todo)', ruta: lista('laura', '2024-01-01', '2026-12-31', true), como: 'admin' },
  { nombre: 'pendientes de Sofía (primer trimestre 2026)', ruta: lista('sofia', '2026-01-01', '2026-03-31'), como: 'admin' },
  { nombre: 'pendientes de Sofía (un solo día)', ruta: lista('sofia', '2026-01-26', '2026-01-26'), como: 'admin' },
  { nombre: 'pagadas del Administrador', ruta: lista('admin', '2024-01-01', '2026-12-31', true), como: 'admin' },
  { nombre: 'pendientes de Ricardo (de Baja)', ruta: lista('ricardo', '2025-01-01', '2025-06-30'), como: 'admin' },
  { nombre: 'pagadas fuera de rango (vacía)', ruta: lista('laura', '2025-01-01', '2025-12-31', true), como: 'admin' },
  { nombre: 'pendientes sin ventas en el rango (vacía)', ruta: lista('laura', '2020-01-01', '2020-12-31'), como: 'admin' },

  // Errores de consulta
  { nombre: 'sin agente → 400', ruta: `${API}?desde=2026-01-01&hasta=2026-12-31`, como: 'admin' },
  { nombre: 'agente mal formado → 400', ruta: `${API}?agente=abc&desde=2026-01-01&hasta=2026-12-31`, como: 'admin' },
  { nombre: 'agente de otra empresa → 404', ruta: lista('adminBajio', '2026-01-01', '2026-12-31'), como: 'admin' },
  { nombre: 'otra agencia no ve a Laura → 404', ruta: lista('laura', '2026-01-01', '2026-12-31'), como: 'adminBajio' },
  { nombre: 'rango al revés → 400', ruta: lista('laura', '2026-12-31', '2026-01-01'), como: 'admin' },
  { nombre: 'rango mal escrito → 400', ruta: lista('laura', '2026-1-1', '2026-12-31'), como: 'admin' },
  { nombre: 'sin rango → 400', ruta: (c) => `${API}?agente=${c.id(ids.laura)}`, como: 'admin' },
  { nombre: 'siendo agente → 403', ruta: lista('laura', '2026-01-01', '2026-12-31'), como: 'laura' },
  { nombre: 'siendo superAdmin → 403', ruta: lista('laura', '2026-01-01', '2026-12-31'), como: 'superadmin' },

  // Errores al pagar
  { nombre: 'pagar sin reservaciones → 400', metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('laura', []) },
  { nombre: 'pagar sin agente → 400', metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: { reservaciones: [] } },
  { nombre: 'pagar id mal formado → 400', metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: (c) => ({ agente: c.id(ids.laura), reservaciones: [{ id: 'abc' }] }) },
  { nombre: 'pagar reservación de otro agente → 404', metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('laura', [['liquidadaA'], ['deSofia']]) },
  { nombre: 'pagar una ya pagada → 409', metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('laura', [['liquidadaA'], ['pagada']]) },
  { nombre: 'pagar una cancelada → 400', metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('laura', [['cancelada']]) },
  { nombre: 'pagar una no liquidada → 400', metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('laura', [['conSaldo']]) },
  { nombre: 'especial sin monto → 400', metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('laura', [['liquidadaA', { especial: true }]]) },
  { nombre: 'especial negativo → 400', metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('laura', [['liquidadaA', { especial: true, monto: -5 }]]) },
  { nombre: 'especial mayor a la venta → 400', metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('laura', [['liquidadaA', { especial: true, monto: 43000.01 }]]) },
  { nombre: 'agente sin % y pago normal → 400', metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('sofia', [['deSofia']]) },
  { nombre: 'pagar siendo agente → 403', metodo: 'POST', ruta: `${API}/pagar`, como: 'laura', cuerpo: pagar('laura', [['liquidadaA']]) },
  { nombre: 'pagar desde otra agencia → 404', metodo: 'POST', ruta: `${API}/pagar`, como: 'adminBajio', cuerpo: pagar('laura', [['liquidadaA']]) },
  { nombre: 'nada se pagó con los errores', ruta: lista('laura', '2026-01-01', '2026-03-31'), como: 'admin' },

  // Pagos
  {
    nombre: 'pagar a Laura: normal + especial', status: 200, metodo: 'POST', ruta: `${API}/pagar`, como: 'admin',
    cuerpo: pagar('laura', [['liquidadaA'], ['liquidadaB', { especial: true, monto: '250.456' }]]),
  },
  { nombre: 'la misma reservación dos veces (una se omite)', status: 200, metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('laura', [['liquidadaC'], ['liquidadaC']]) },
  { nombre: 'pagar otra vez → 409', metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('laura', [['liquidadaA']]) },
  { nombre: 'Sofía: especial en cero y otro especial', status: 200, metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('sofia', [['deSofia', { especial: true, monto: 0 }], ['deSofia2', { especial: 1, monto: 1500 }]]) },
  { nombre: 'pendientes de Laura después de pagar', ruta: lista('laura', '2024-01-01', '2026-12-31'), como: 'admin' },
  { nombre: 'pagadas de Laura después de pagar', ruta: lista('laura', '2024-01-01', '2026-12-31', true), como: 'admin' },
  { nombre: 'pagadas de Sofía', ruta: lista('sofia', '2024-01-01', '2026-12-31', true), como: 'admin' },
  { nombre: 'ficha de la reservación pagada', ruta: (c) => `/api/reservaciones/${c.id(ids.liquidadaA)}`, como: 'admin' },

  // Revertir
  { nombre: 'revertir id mal formado → 400', metodo: 'POST', ruta: `${API}/abc/revertir`, como: 'admin' },
  { nombre: 'revertir desde otra agencia → 404', metodo: 'POST', ruta: revertir('liquidadaB'), como: 'adminBajio' },
  { nombre: 'revertir siendo agente → 403', metodo: 'POST', ruta: revertir('liquidadaB'), como: 'laura' },
  { nombre: 'revertir una sin pagar → 404', metodo: 'POST', ruta: revertir('conSaldo'), como: 'admin' },
  { nombre: 'revertir el pago normal', status: 200, metodo: 'POST', ruta: revertir('liquidadaA'), como: 'admin' },
  { nombre: 'revertir el especial', status: 200, metodo: 'POST', ruta: revertir('liquidadaB'), como: 'admin' },
  { nombre: 'revertir otra vez → 404', metodo: 'POST', ruta: revertir('liquidadaA'), como: 'admin' },
  { nombre: 'ficha de la reservación revertida', ruta: (c) => `/api/reservaciones/${c.id(ids.liquidadaA)}`, como: 'admin' },
  { nombre: 'pendientes de Laura después de revertir', ruta: lista('laura', '2024-01-01', '2026-12-31'), como: 'admin' },
  { nombre: 'pagadas de Laura después de revertir', ruta: lista('laura', '2024-01-01', '2026-12-31', true), como: 'admin' },
  { nombre: 'volver a pagar la revertida', status: 200, metodo: 'POST', ruta: `${API}/pagar`, como: 'admin', cuerpo: pagar('laura', [['liquidadaA']]) },
];
