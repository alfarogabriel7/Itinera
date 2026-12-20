// Escenarios del dashboard (requiere las sesiones de 01-auth.js).
// Corre al final: los datos ya traen los cobros, pagos y comisiones de los escenarios anteriores.
const API = '/api/dashboard';

const pasos = [];
for (const moneda of ['MXN', 'USD']) {
  for (const periodo of ['mes', '12m', 'anio', '24m']) {
    pasos.push({ nombre: `tablero ${periodo} ${moneda}`, ruta: `${API}/admin?periodo=${periodo}&moneda=${moneda}`, como: 'admin' });
    pasos.push({ nombre: `clientes ${periodo} ${moneda}`, ruta: `${API}/clientes?periodo=${periodo}&moneda=${moneda}`, como: 'admin' });
  }
}

export default [
  // La sesión de Sofía de 01-auth se cierra en la prueba de logout: una nueva.
  {
    nombre: 'login de Sofía', status: 200, metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId: 'sofia.mendez', password: 'Sofia#2025' },
    guardar: (c, r) => { if (r.cuerpo?.token) c.sesiones.sofia = r.cuerpo.token; },
  },
  ...pasos,
  { nombre: 'tablero sin parámetros', ruta: `${API}/admin`, como: 'admin' },
  { nombre: 'tablero con periodo y moneda inválidos', ruta: `${API}/admin?periodo=x&moneda=EUR`, como: 'admin' },
  { nombre: 'clientes sin parámetros', ruta: `${API}/clientes`, como: 'admin' },
  { nombre: 'tablero de otra agencia', ruta: `${API}/admin?periodo=24m`, como: 'adminBajio' },
  { nombre: 'clientes de otra agencia', ruta: `${API}/clientes?periodo=24m`, como: 'adminBajio' },
  { nombre: 'tablero siendo agente → 403', ruta: `${API}/admin`, como: 'laura' },
  { nombre: 'tablero siendo superAdmin → 403', ruta: `${API}/admin`, como: 'superadmin' },
  { nombre: 'clientes siendo agente → 403', ruta: `${API}/clientes`, como: 'laura' },

  // Proveedores
  { nombre: 'proveedores 2024-2026', ruta: `${API}/proveedores?desde=2024-01-01&hasta=2026-12-31`, como: 'admin' },
  { nombre: 'proveedores 2026', ruta: `${API}/proveedores?desde=2026-01-01&hasta=2026-12-31`, como: 'admin' },
  { nombre: 'proveedores un mes', ruta: `${API}/proveedores?desde=2026-09-01&hasta=2026-09-30`, como: 'admin' },
  { nombre: 'proveedores un día', ruta: `${API}/proveedores?desde=2026-10-15&hasta=2026-10-15`, como: 'admin' },
  { nombre: 'proveedores en USD', ruta: `${API}/proveedores?desde=2024-01-01&hasta=2027-12-31&moneda=USD`, como: 'admin' },
  { nombre: 'proveedores sin ventas (vacío)', ruta: `${API}/proveedores?desde=2020-01-01&hasta=2020-12-31`, como: 'admin' },
  { nombre: 'proveedores de otra agencia', ruta: `${API}/proveedores?desde=2024-01-01&hasta=2027-12-31`, como: 'adminBajio' },
  { nombre: 'proveedores sin rango → 400', ruta: `${API}/proveedores`, como: 'admin' },
  { nombre: 'proveedores rango al revés → 400', ruta: `${API}/proveedores?desde=2026-12-31&hasta=2026-01-01`, como: 'admin' },
  { nombre: 'proveedores fecha imposible → 400', ruta: `${API}/proveedores?desde=2026-02-31&hasta=2026-03-01`, como: 'admin' },
  { nombre: 'proveedores siendo agente → 403', ruta: `${API}/proveedores?desde=2026-01-01&hasta=2026-12-31`, como: 'laura' },

  // Resumen del panel lateral
  { nombre: 'resumen del Administrador', ruta: `${API}/resumen`, como: 'admin' },
  { nombre: 'resumen de Laura (cartera)', ruta: `${API}/resumen`, como: 'laura' },
  { nombre: 'resumen de Sofía (cartera)', ruta: `${API}/resumen`, como: 'sofia' },
  { nombre: 'resumen de otra agencia', ruta: `${API}/resumen`, como: 'adminBajio' },
  { nombre: 'resumen siendo superAdmin → 403', ruta: `${API}/resumen`, como: 'superadmin' },

  // Panel del agente
  { nombre: 'panel de Laura', ruta: `${API}/agente`, como: 'laura' },
  { nombre: 'panel de Sofía', ruta: `${API}/agente`, como: 'sofia' },
  { nombre: 'panel del Administrador', ruta: `${API}/agente`, como: 'admin' },
  { nombre: 'panel de otra agencia', ruta: `${API}/agente`, como: 'adminBajio' },
  { nombre: 'panel siendo superAdmin → 403', ruta: `${API}/agente`, como: 'superadmin' },
];
