// Escenarios de /api/empresas (solo superAdmin). Usa las sesiones de 01-auth.js.
import { PNG, WEBP, SVG, grande } from '../archivos.js';

const guardarIds = (c, r) => (r.cuerpo?.datos || []).forEach((e) => { c.ids[`empresa:${e.nombreEmpresa}`] = e._id; });
const empresa = (nombre) => (c) => `/api/empresas/${c.ids[`empresa:${nombre}`]}`;
const nueva = (c) => `/api/empresas/${c.ids.empresaNueva}`;
const logoNueva = (c) => `/api/empresas/${c.ids.empresaNueva}/logo`;
const base = {
  nombreEmpresa: 'Viajes Comparación', correo: 'Contacto@Comparacion.MX', nombreTitular: 'Titular Prueba',
  codigoPostal: '06700', direccion: 'Av. Prueba 123', colonia: 'Roma Norte', telefonoPrincipal: '5512345678',
  rfc: 'vco260101ab1', ciudad: 'CDMX', estado: 'Ciudad de México', tema: 'itinera',
};

export default [
  { nombre: 'lista', ruta: '/api/empresas', como: 'superadmin', guardar: guardarIds },
  { nombre: 'lista ordenada por nombre', ruta: '/api/empresas?orden=nombre', como: 'superadmin' },
  { nombre: 'búsqueda por nombre sin acento', ruta: '/api/empresas?q=feliz', como: 'superadmin' },
  { nombre: 'filtro estatus Activo', ruta: '/api/empresas?estatus=Activo', como: 'superadmin' },
  { nombre: 'paginación', ruta: '/api/empresas?pagina=2&porPagina=1', como: 'superadmin' },
  { nombre: 'lista siendo Administrador → 403', ruta: '/api/empresas', como: 'admin' },
  { nombre: 'detalle siendo Agente → 403', ruta: '/api/empresas/x', como: 'laura' },
  { nombre: 'id mal formado → 400', ruta: '/api/empresas/no-es-id', como: 'superadmin' },
  { nombre: 'id que no existe → 404', ruta: (c) => `/api/empresas/${c.id('0000000000000000000000ee')}`, como: 'superadmin' },

  { nombre: 'alta (tema antiguo "itinera" → predeterminado)', status: 201, metodo: 'POST', ruta: '/api/empresas', como: 'superadmin', cuerpo: base, guardar: (c, r) => { c.ids.empresaNueva = r.cuerpo?._id; } },
  { nombre: 'detalle de la nueva', ruta: nueva, como: 'superadmin' },
  { nombre: 'búsqueda por RFC (minúsculas)', ruta: '/api/empresas?q=vco26', como: 'superadmin' },
  { nombre: 'búsqueda por correo', ruta: '/api/empresas?q=comparacion.mx', como: 'superadmin' },
  { nombre: 'alta sin nombre → 400', metodo: 'POST', ruta: '/api/empresas', como: 'superadmin', cuerpo: { ...base, nombreEmpresa: '  ' } },
  { nombre: 'alta con correo inválido → 400', metodo: 'POST', ruta: '/api/empresas', como: 'superadmin', cuerpo: { ...base, correo: 'no-es-correo' } },
  { nombre: 'alta con código postal inválido → 400', metodo: 'POST', ruta: '/api/empresas', como: 'superadmin', cuerpo: { ...base, codigoPostal: '123' } },
  { nombre: 'alta con estado inválido → 400', metodo: 'POST', ruta: '/api/empresas', como: 'superadmin', cuerpo: { ...base, estado: 'Narnia' } },
  { nombre: 'alta con varios errores → 400', metodo: 'POST', ruta: '/api/empresas', como: 'superadmin', cuerpo: { ...base, nombreEmpresa: '', codigoPostal: 'abc', estado: 'Narnia' } },
  { nombre: 'alta sin RFC → 400', metodo: 'POST', ruta: '/api/empresas', como: 'superadmin', cuerpo: { ...base, rfc: '' },
    diferenciaEsperada: 'mensaje en español ("El RFC es obligatorio.") en vez del genérico en inglés de Mongoose' },
  { nombre: 'alta ignora campos no permitidos (_id, logo)', status: 201, metodo: 'POST', ruta: '/api/empresas', como: 'superadmin',
    cuerpo: { ...base, nombreEmpresa: 'Viajes Extra', rfc: 'VEX260101AB1', _id: 'xyz', logo: { tipo: 'image/png' }, createdAt: '2000-01-01' },
    guardar: (c, r) => { c.ids.empresaExtra = r.cuerpo?._id; } },

  { nombre: 'editar nombre, ciudad y quitar correo', status: 200, metodo: 'PUT', ruta: nueva, como: 'superadmin', cuerpo: { nombreEmpresa: 'Viajes Comparación Editada', ciudad: 'Puebla', correo: '' } },
  { nombre: 'editar con código postal inválido → 400', metodo: 'PUT', ruta: nueva, como: 'superadmin', cuerpo: { codigoPostal: '1' } },
  { nombre: 'editar RFC a minúsculas (se guarda en mayúsculas)', status: 200, metodo: 'PUT', ruta: nueva, como: 'superadmin', cuerpo: { rfc: ' vco991231zz9 ' } },
  { nombre: 'dar de baja (sin agentes)', status: 200, metodo: 'PUT', ruta: nueva, como: 'superadmin', cuerpo: { estatus: 'Baja' } },
  { nombre: 'dar de baja con agentes activos → 409', metodo: 'PUT', ruta: empresa('Feliz Viaje Villa Insurgentes'), como: 'superadmin', cuerpo: { estatus: 'Baja' } },
  { nombre: 'editar empresa que no existe → 404', metodo: 'PUT', ruta: (c) => `/api/empresas/${c.id('0000000000000000000000ee')}`, como: 'superadmin', cuerpo: { ciudad: 'X' } },

  // Logo (en Postgres, el archivo vive en Storage).
  { nombre: 'logo: la nueva no tiene → 404', ruta: logoNueva, como: 'superadmin' },
  { nombre: 'subir logo PNG', status: 200, metodo: 'PUT', ruta: logoNueva, como: 'superadmin', cuerpo: PNG },
  { nombre: 'ver el logo de la nueva', ruta: logoNueva, como: 'superadmin' },
  { nombre: 'detalle con los datos del logo', ruta: nueva, como: 'superadmin' },
  { nombre: 'subir logo siendo Administrador → 403', metodo: 'PUT', ruta: logoNueva, como: 'admin', cuerpo: PNG },
  { nombre: 'logo SVG → 400', metodo: 'PUT', ruta: logoNueva, como: 'superadmin', cuerpo: SVG },
  { nombre: 'logo de más de 1 MB → 413', metodo: 'PUT', ruta: logoNueva, como: 'superadmin', cuerpo: grande(1.1) },
  { nombre: 'logo de empresa que no existe → 404', metodo: 'PUT', ruta: (c) => `/api/empresas/${c.id('0000000000000000000000ee')}/logo`, como: 'superadmin', cuerpo: PNG },
  { nombre: 'logo con id mal formado → 400', metodo: 'PUT', ruta: '/api/empresas/abc/logo', como: 'superadmin', cuerpo: PNG },
  { nombre: 'ver el logo copiado de Mongo (Agente de la empresa)', ruta: (c) => `/api/empresas/${c.id('6ad1ae1676de311e591c6e41')}/logo`, como: 'laura' },
  { nombre: 'ver el logo de otra empresa → 403', ruta: logoNueva, como: 'admin' },
  { nombre: 'ver logo con id mal formado (superAdmin) → 400', ruta: '/api/empresas/abc/logo', como: 'superadmin' },
  { nombre: 'quitar el logo', status: 204, metodo: 'DELETE', ruta: logoNueva, como: 'superadmin' },
  { nombre: 'logo quitado → 404', ruta: logoNueva, como: 'superadmin' },
  { nombre: 'quitar otra vez (sin cambios)', status: 204, metodo: 'DELETE', ruta: logoNueva, como: 'superadmin' },
  { nombre: 'quitar logo de empresa que no existe → 404', metodo: 'DELETE', ruta: (c) => `/api/empresas/${c.id('0000000000000000000000ee')}/logo`, como: 'superadmin' },
  { nombre: 'subir otro logo (WEBP), se borra con la empresa', status: 200, metodo: 'PUT', ruta: logoNueva, como: 'superadmin', cuerpo: WEBP },

  { nombre: 'borrar empresa con datos → 409', metodo: 'DELETE', ruta: empresa('Feliz Viaje Villa Insurgentes'), como: 'superadmin' },
  { nombre: 'borrar la nueva (vacía)', status: 204, metodo: 'DELETE', ruta: nueva, como: 'superadmin' },
  { nombre: 'borrarla otra vez → 404', metodo: 'DELETE', ruta: nueva, como: 'superadmin' },
  { nombre: 'borrar siendo Administrador → 403', metodo: 'DELETE', ruta: (c) => `/api/empresas/${c.ids.empresaExtra}`, como: 'admin' },
  { nombre: 'lista final', ruta: '/api/empresas', como: 'superadmin' },
];
