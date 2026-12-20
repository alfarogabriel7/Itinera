// Escenarios de /api/reservaciones (requiere las sesiones de 01-auth.js).
const R = {
  conExtras: '6b0114bc392266c3a011f1aa', // de laura, servicio con 3 extras y $500 pagados al proveedor, abonado $200
  conPeticiones: '6ad1ae1976de311e591c6f97', // de laura, 2 peticiones
  usd: '6b0372526df1aeacf3fcab75', // del admin, USD, 1 petición
  cancelada: '6ad1ae1976de311e591c6e55',
  completada: '6ad1ae1976de311e591c6e57',
  conComision: '6ad1ae1976de311e591c6ef1', // con pago de comisión
  deSofia: '6ad1ae1976de311e591c6f6f',
};
const CLIENTE = { maria: '6ad1ae1976de311e591c6e49', juan: '6ad1ae1976de311e591c6e4a', gabriel: '6afa4c27da517ced64e76c43', bajio: '6ad1ae1976de311e591c6e4b' };
const PROV = { aeromexico: '6ad1ae1976de311e591c6e52', hilton: '6ad1ae1976de311e591c6e53', viva: '6afa4c57da517ced64e76c47', bajio: '6ad1ae1976de311e591c6e54' };

const VALIDACION = 'mensaje de validación (Mongoose en inglés / texto propio)';
const res = (clave) => (c) => `/api/reservaciones/${R[clave] ? c.id(R[clave]) : c.ids[clave]}`;
const guardar = (clave) => (c, r) => {
  if (r.cuerpo?._id) c.ids[clave] = r.cuerpo._id;
  if (r.cuerpo?.detalleReservacion) c.ids[`detalle:${clave}`] = r.cuerpo.detalleReservacion;
};
// Servicio tal como lo reenvía la pantalla (proveedor como id).
const comoPantalla = (d) => ({ ...d, idProveedor: d.idProveedor?._id ?? d.idProveedor });

const nueva = (c) => ({
  idCliente: c.id(CLIENTE.maria), fechaEntrada: '2027-03-01', fechaSalida: '2027-03-08', destino: ' Cancún ',
  descripcion: 'Hotel todo incluido', montoTotal: 25000, moneda: 'MXN', notas: '', estatus: 'Cancelada',
  detalleReservacion: [
    { idProveedor: c.id(PROV.hilton), claveReservacion: ' HIL-1 ', montoReservacion: 18000, porcentajeReservacion: 20, montoComisionable: 3600 },
    {
      idProveedor: c.id(PROV.aeromexico), claveReservacion: 'AM-77', montoReservacion: 5000, porcentajeReservacion: 0, montoComisionable: 0, totalReservacion: 5000,
      extras: [
        { descripcion: 'Maleta extra', monto: 800, comisionable: false, porcentaje: 15, montoComisionable: 20 },
        { descripcion: 'Asiento preferente', monto: 300.5, comisionable: true, porcentaje: 10 },
        { descripcion: 'Seguro', monto: '200', comisionable: true, porcentaje: 0, montoComisionable: 50 },
      ],
    },
  ],
});
const minima = (c, extra = {}) => ({
  idCliente: c.id(CLIENTE.juan), fechaEntrada: '2027-02-01', fechaSalida: '2027-02-03', destino: 'Puebla', montoTotal: 1000, ...extra,
});

export default [
  login('sofia', 'sofia.mendez', 'Sofia#2025'),

  // Listados.
  { nombre: 'lista (Administrador)', ruta: '/api/reservaciones', como: 'admin' },
  { nombre: 'lista (Agente: ve todas las de la empresa)', ruta: '/api/reservaciones?pagina=3', como: 'laura' },
  { nombre: 'lista (otra agencia)', ruta: '/api/reservaciones', como: 'adminBajio' },
  { nombre: 'lista siendo superAdmin → 403', ruta: '/api/reservaciones', como: 'superadmin' },
  { nombre: 'mis reservaciones (laura)', ruta: '/api/reservaciones?mios=1&porPagina=100', como: 'laura' },
  { nombre: 'filtro Activa', ruta: '/api/reservaciones?estatus=Activa&porPagina=100', como: 'admin' },
  { nombre: 'filtro Cancelada', ruta: '/api/reservaciones?estatus=Cancelada&porPagina=100', como: 'admin' },
  { nombre: 'por cliente', ruta: (c) => `/api/reservaciones?idCliente=${c.id(CLIENTE.gabriel)}`, como: 'admin' },
  { nombre: 'cliente mal formado → 400', ruta: '/api/reservaciones?idCliente=xyz', como: 'admin' },
  { nombre: 'búsqueda por destino sin acento', ruta: '/api/reservaciones?q=mexico', como: 'admin' },
  { nombre: 'búsqueda por nombre del cliente', ruta: '/api/reservaciones?q=gonzalez&porPagina=100', como: 'admin' },
  { nombre: 'búsqueda por teléfono del cliente', ruta: '/api/reservaciones?q=4771234568', como: 'admin' },
  { nombre: 'paginación', ruta: '/api/reservaciones?pagina=4&porPagina=10', como: 'admin' },

  // Próximos viajes.
  { nombre: 'próximas (30 días)', ruta: '/api/reservaciones/proximas', como: 'admin' },
  { nombre: 'próximas (90 días, mías)', ruta: '/api/reservaciones/proximas?dias=90&mios=1', como: 'laura' },
  { nombre: 'próximas (días fuera de rango)', ruta: '/api/reservaciones/proximas?dias=500', como: 'admin' },

  // Detalle.
  { nombre: 'detalle con extras y documentos', ruta: res('conExtras'), como: 'sofia', guardar: guardar('conExtras') },
  { nombre: 'detalle con peticiones', ruta: res('conPeticiones'), como: 'admin' },
  { nombre: 'detalle en USD', ruta: res('usd'), como: 'admin' },
  { nombre: 'detalle cancelada', ruta: res('cancelada'), como: 'admin' },
  { nombre: 'detalle con pago de comisión', ruta: res('conComision'), como: 'admin' },
  { nombre: 'detalle de otra agencia → 403', ruta: res('conExtras'), como: 'adminBajio' },
  { nombre: 'id mal formado → 400', ruta: '/api/reservaciones/123', como: 'admin' },
  { nombre: 'id que no existe → 404', ruta: (c) => `/api/reservaciones/${c.id('0000000000000000000000ff')}`, como: 'admin' },

  // Alta.
  { nombre: 'alta con servicios y extras (estatus se ignora)', status: 201, metodo: 'POST', ruta: '/api/reservaciones', como: 'laura', cuerpo: nueva, guardar: guardar('nueva') },
  { nombre: 'alta mínima sin servicios', status: 201, metodo: 'POST', ruta: '/api/reservaciones', como: 'sofia', cuerpo: (c) => minima(c), guardar: guardar('minima') },
  { nombre: 'alta con montos en texto', status: 201, metodo: 'POST', ruta: '/api/reservaciones', como: 'admin',
    cuerpo: (c) => minima(c, { montoTotal: '1500.5', moneda: 'USD', detalleReservacion: [{ idProveedor: c.id(PROV.viva), claveReservacion: 'V1', montoReservacion: '1000', porcentajeReservacion: '10', montoComisionable: '100', totalReservacion: '900' }] }) },
  { nombre: 'alta con cliente de otra agencia → 400', metodo: 'POST', ruta: '/api/reservaciones', como: 'admin', cuerpo: (c) => minima(c, { idCliente: c.id(CLIENTE.bajio) }) },
  { nombre: 'alta con cliente mal formado → 400', metodo: 'POST', ruta: '/api/reservaciones', como: 'admin', cuerpo: (c) => minima(c, { idCliente: 'abc' }) },
  { nombre: 'alta sin cliente → 400', metodo: 'POST', ruta: '/api/reservaciones', como: 'admin', cuerpo: (c) => minima(c, { idCliente: undefined }), diferenciaEsperada: VALIDACION },
  { nombre: 'alta con proveedor de otra agencia → 400', metodo: 'POST', ruta: '/api/reservaciones', como: 'admin',
    cuerpo: (c) => minima(c, { detalleReservacion: [{ idProveedor: c.id(PROV.bajio), claveReservacion: 'X', montoReservacion: 1, montoComisionable: 0 }] }) },
  { nombre: 'alta sin destino → 400', metodo: 'POST', ruta: '/api/reservaciones', como: 'admin', cuerpo: (c) => minima(c, { destino: ' ' }), diferenciaEsperada: VALIDACION },
  { nombre: 'alta sin fechas → 400', metodo: 'POST', ruta: '/api/reservaciones', como: 'admin', cuerpo: (c) => minima(c, { fechaEntrada: undefined, fechaSalida: undefined }), diferenciaEsperada: VALIDACION },
  { nombre: 'alta con monto negativo → 400', metodo: 'POST', ruta: '/api/reservaciones', como: 'admin', cuerpo: (c) => minima(c, { montoTotal: -5 }), diferenciaEsperada: VALIDACION },
  { nombre: 'alta con moneda inválida → 400', metodo: 'POST', ruta: '/api/reservaciones', como: 'admin', cuerpo: (c) => minima(c, { moneda: 'EUR' }), diferenciaEsperada: VALIDACION },
  { nombre: 'alta con servicio sin clave → 400', metodo: 'POST', ruta: '/api/reservaciones', como: 'admin',
    cuerpo: (c) => minima(c, { detalleReservacion: [{ idProveedor: c.id(PROV.viva), montoReservacion: 10, montoComisionable: 1 }] }), diferenciaEsperada: VALIDACION },
  { nombre: 'alta con 4 extras → 400', metodo: 'POST', ruta: '/api/reservaciones', como: 'admin',
    cuerpo: (c) => minima(c, { detalleReservacion: [{ idProveedor: c.id(PROV.viva), claveReservacion: 'X', montoReservacion: 10, montoComisionable: 1, extras: [1, 2, 3, 4].map((i) => ({ descripcion: `E${i}`, monto: 1 })) }] }), diferenciaEsperada: VALIDACION },
  { nombre: 'alta con extra de comisión mayor al monto → 400', metodo: 'POST', ruta: '/api/reservaciones', como: 'admin',
    cuerpo: (c) => minima(c, { detalleReservacion: [{ idProveedor: c.id(PROV.viva), claveReservacion: 'X', montoReservacion: 10, montoComisionable: 1, extras: [{ descripcion: 'Caro', monto: 10, comisionable: true, montoComisionable: 20 }] }] }), diferenciaEsperada: VALIDACION },
  { nombre: 'alta con extra en cero → 400', metodo: 'POST', ruta: '/api/reservaciones', como: 'admin',
    cuerpo: (c) => minima(c, { detalleReservacion: [{ idProveedor: c.id(PROV.viva), claveReservacion: 'X', montoReservacion: 10, montoComisionable: 1, extras: [{ descripcion: 'Nada', monto: 0 }] }] }), diferenciaEsperada: VALIDACION },
  { nombre: 'alta siendo superAdmin → 403', metodo: 'POST', ruta: '/api/reservaciones', como: 'superadmin', cuerpo: (c) => minima(c) },
  { nombre: 'detalle de la nueva', ruta: res('nueva'), como: 'admin' },

  // Edición.
  { nombre: 'editar descripción y notas (quien la vendió)', status: 200, metodo: 'PUT', ruta: res('nueva'), como: 'laura', cuerpo: { descripcion: 'Plan europeo', notas: ' Llamar antes ' } },
  { nombre: 'editar sin cambios', status: 200, metodo: 'PUT', ruta: res('nueva'), como: 'laura', cuerpo: { destino: 'Cancún', montoTotal: 25000 } },
  { nombre: 'cambiar fechas, monto y cliente', status: 200, metodo: 'PUT', ruta: res('nueva'), como: 'laura',
    cuerpo: (c) => ({ fechaEntrada: '2027-03-02', fechaSalida: '2027-03-09', montoTotal: 26000.75, idCliente: c.id(CLIENTE.gabriel) }) },
  { nombre: 'editar siendo otro agente → 403', metodo: 'PUT', ruta: res('nueva'), como: 'sofia', cuerpo: { notas: 'x' } },
  { nombre: 'editar (Administrador)', status: 200, metodo: 'PUT', ruta: res('nueva'), como: 'admin', cuerpo: { moneda: 'USD' } },
  { nombre: 'cliente de otra agencia al editar → 400', metodo: 'PUT', ruta: res('nueva'), como: 'admin', cuerpo: (c) => ({ idCliente: c.id(CLIENTE.bajio) }) },
  { nombre: 'destino vacío al editar → 400', metodo: 'PUT', ruta: res('nueva'), como: 'admin', cuerpo: { destino: '' }, diferenciaEsperada: VALIDACION },
  { nombre: 'editar servicios (conserva ids, quita extras, agrega otro)', status: 200, metodo: 'PUT', ruta: res('nueva'), como: 'laura',
    cuerpo: (c) => {
      const [hilton, aero] = c.ids['detalle:nueva'];
      return { detalleReservacion: [
        { ...comoPantalla(hilton), montoReservacion: 19000, montoComisionable: 3800, totalReservacion: undefined },
        { ...comoPantalla(aero), extras: [aero.extras[1]] },
        { idProveedor: c.id(PROV.viva), claveReservacion: 'VB-9', montoReservacion: 2500.255, porcentajeReservacion: 0, montoComisionable: 0 },
      ] };
    },
    guardar: guardar('nueva') },
  { nombre: 'quitar un servicio sin pagos', status: 200, metodo: 'PUT', ruta: res('nueva'), como: 'laura',
    cuerpo: (c) => ({ detalleReservacion: c.ids['detalle:nueva'].slice(0, 2).map(comoPantalla) }), guardar: guardar('nueva') },
  { nombre: 'servicio con proveedor de otra agencia → 400', metodo: 'PUT', ruta: res('nueva'), como: 'laura',
    cuerpo: (c) => ({ detalleReservacion: [{ ...comoPantalla(c.ids['detalle:nueva'][0]), idProveedor: c.id(PROV.bajio) }] }) },
  { nombre: 'editar una cancelada → 409', metodo: 'PUT', ruta: res('cancelada'), como: 'admin', cuerpo: { notas: 'x' } },
  { nombre: 'editar una completada → 409', metodo: 'PUT', ruta: res('completada'), como: 'admin', cuerpo: { notas: 'x' } },

  // Con pagos registrados.
  { nombre: 'quitar un servicio con pagos → 409', metodo: 'PUT', ruta: res('conExtras'), como: 'laura', cuerpo: { detalleReservacion: [] } },
  { nombre: 'cambiar proveedor de un servicio con pagos → 409', metodo: 'PUT', ruta: res('conExtras'), como: 'laura',
    cuerpo: (c) => ({ detalleReservacion: c.ids['detalle:conExtras'].map((d) => ({ ...comoPantalla(d), idProveedor: c.id(PROV.hilton) })) }) },
  { nombre: 'total del servicio menor a lo pagado → 400', metodo: 'PUT', ruta: res('conExtras'), como: 'laura',
    cuerpo: (c) => ({ detalleReservacion: c.ids['detalle:conExtras'].map((d) => ({ ...comoPantalla(d), totalReservacion: 400, extras: [] })) }) },
  { nombre: 'monto total menor a lo abonado → 400', metodo: 'PUT', ruta: res('conExtras'), como: 'laura', cuerpo: { montoTotal: 100 } },
  { nombre: 'cambiar moneda con movimientos → 409', metodo: 'PUT', ruta: res('conExtras'), como: 'laura', cuerpo: { moneda: 'USD' } },
  { nombre: 'reenviar servicios con pagos (conserva lo pagado)', status: 200, metodo: 'PUT', ruta: res('conExtras'), como: 'laura',
    cuerpo: (c) => ({ detalleReservacion: c.ids['detalle:conExtras'].map((d) => ({ ...comoPantalla(d), pagado: 99999 })) }) },
  { nombre: 'detalle tras reenviar servicios', ruta: res('conExtras'), como: 'laura' },

  // Cancelación.
  { nombre: 'cancelar siendo Agente → 403', metodo: 'PATCH', ruta: (c) => `${res('nueva')(c)}/cancelar`, como: 'laura', cuerpo: {} },
  { nombre: 'cancelar de otra agencia → 403', metodo: 'PATCH', ruta: (c) => `${res('nueva')(c)}/cancelar`, como: 'adminBajio', cuerpo: {} },
  { nombre: 'cancelar con id mal formado → 400', metodo: 'PATCH', ruta: '/api/reservaciones/xyz/cancelar', como: 'admin', cuerpo: {} },
  { nombre: 'cancelar con motivo', status: 200, metodo: 'PATCH', ruta: (c) => `${res('nueva')(c)}/cancelar`, como: 'admin', cuerpo: { motivo: '  El cliente pospuso el viaje  ' } },
  { nombre: 'cancelar sin motivo', status: 200, metodo: 'PATCH', ruta: (c) => `${res('minima')(c)}/cancelar`, como: 'admin' },
  { nombre: 'cancelar otra vez → 409', metodo: 'PATCH', ruta: (c) => `${res('nueva')(c)}/cancelar`, como: 'admin', cuerpo: {} },
  { nombre: 'editar después de cancelar → 409', metodo: 'PUT', ruta: res('nueva'), como: 'laura', cuerpo: { notas: 'x' } },
  { nombre: 'detalle de la cancelada', ruta: res('nueva'), como: 'laura' },

  { nombre: 'lista final (mías)', ruta: '/api/reservaciones?mios=1&porPagina=100', como: 'laura' },
];

function login(clave, userId, password) {
  return {
    nombre: `login ${userId}`,
    metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId, password }, status: 200,
    guardar: (c, r) => { if (r.cuerpo?.token) c.sesiones[clave] = r.cuerpo.token; },
  };
}
