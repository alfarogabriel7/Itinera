// Escenarios de /api/mi-agencia (solo el Administrador de la empresa).
import { PNG, JPG, TEXTO, grande } from '../archivos.js';

const LOGO = (c) => `/api/empresas/${c.id('6ad1ae1676de311e591c6e41')}/logo`;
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

  // Logo (en Postgres, el archivo vive en Storage).
  { nombre: 'ver el logo copiado de Mongo', ruta: LOGO, como: 'admin' },
  { nombre: 'logo de texto → 400', metodo: 'PUT', ruta: '/api/mi-agencia/logo', como: 'admin', cuerpo: TEXTO },
  { nombre: 'logo de más de 1 MB → 413', metodo: 'PUT', ruta: '/api/mi-agencia/logo', como: 'admin', cuerpo: grande(1.5) },
  { nombre: 'logo siendo Agente → 403', metodo: 'PUT', ruta: '/api/mi-agencia/logo', como: 'laura', cuerpo: JPG },
  { nombre: 'cambiar el logo (JPG)', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia/logo', como: 'admin', cuerpo: JPG },
  { nombre: 'ver el logo nuevo', ruta: LOGO, como: 'laura' },
  { nombre: 'mi agencia con el logo nuevo', ruta: '/api/mi-agencia', como: 'admin' },
  { nombre: 'quitar el logo siendo Agente → 403', metodo: 'DELETE', ruta: '/api/mi-agencia/logo', como: 'laura' },
  { nombre: 'quitar el logo', status: 204, metodo: 'DELETE', ruta: '/api/mi-agencia/logo', como: 'admin' },
  { nombre: 'logo quitado → 404', ruta: LOGO, como: 'admin' },
  { nombre: 'quitar otra vez (sin cambios)', status: 204, metodo: 'DELETE', ruta: '/api/mi-agencia/logo', como: 'admin' },
  { nombre: 'mi agencia sin logo', ruta: '/api/mi-agencia', como: 'admin' },
  { nombre: 'poner logo otra vez (PNG)', status: 200, metodo: 'PUT', ruta: '/api/mi-agencia/logo', como: 'admin', cuerpo: PNG },
  { nombre: 'ver el logo final', ruta: LOGO, como: 'admin' },];
