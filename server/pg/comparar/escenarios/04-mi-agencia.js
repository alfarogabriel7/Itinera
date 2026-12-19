// Escenarios de /api/mi-agencia (solo el Administrador de la empresa).
// Las rutas del logo no se comparan: se migran en la fase 5.
export default [
  { nombre: 'datos de mi agencia', ruta: '/api/mi-agencia', como: 'admin' },
  { nombre: 'datos de la otra agencia', ruta: '/api/mi-agencia', como: 'adminBajio' },
  { nombre: 'siendo Agente → 403', ruta: '/api/mi-agencia', como: 'laura' },
  { nombre: 'siendo superAdmin → 403', ruta: '/api/mi-agencia', como: 'superadmin' },

  { nombre: 'editar ciudad, colonia y estado', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia', como: 'admin', cuerpo: { ciudad: '  Querétaro ', colonia: 'Centro', estado: 'Querétaro' } },
  { nombre: 'quitar el teléfono secundario', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia', como: 'admin', cuerpo: { telefonoSecundario: '' } },
  { nombre: 'no puede cambiar RFC, estatus ni tema (se ignoran)', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia', como: 'admin', cuerpo: { rfc: 'ZZZ010101ZZZ', estatus: 'Baja', tema: 'rutana', ciudad: 'León' } },
  { nombre: 'nombre en blanco → 400', metodo: 'PUT', ruta: '/api/mi-agencia', como: 'admin', cuerpo: { nombreEmpresa: ' ' } },
  { nombre: 'código postal inválido → 400', metodo: 'PUT', ruta: '/api/mi-agencia', como: 'admin', cuerpo: { codigoPostal: '12' } },
  { nombre: 'correo inválido → 400', metodo: 'PUT', ruta: '/api/mi-agencia', como: 'admin', cuerpo: { correo: 'sin-arroba' } },
  { nombre: 'editar siendo Agente → 403', metodo: 'PUT', ruta: '/api/mi-agencia', como: 'laura', cuerpo: { ciudad: 'X' } },

  { nombre: 'activar autorización de pagos de clientes', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia/configuracion', como: 'admin', cuerpo: { autorizarPagosClientes: true } },
  { nombre: 'valores no booleanos se ignoran', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia/configuracion', como: 'admin', cuerpo: { autorizarPagosProveedores: 'si', autorizarPagosClientes: 1 } },
  { nombre: 'desactivar las dos', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia/configuracion', como: 'admin', cuerpo: { autorizarPagosClientes: false, autorizarPagosProveedores: false } },
  { nombre: 'configuración siendo Agente → 403', metodo: 'PUT', ruta: '/api/mi-agencia/configuracion', como: 'laura', cuerpo: { autorizarPagosClientes: true } },
  { nombre: 'datos finales', ruta: '/api/mi-agencia', como: 'admin' },
];
