// Escenarios de la ficha de reservación (requiere las sesiones de 01-auth.js).
const R = {
  conExtras: '6b0114bc392266c3a011f1aa', // de laura, con documentos
  sinDocumentos: '6ad1ae1976de311e591c6f9b', // de laura, nunca se abrió la ficha
  conPeticiones: '6ad1ae1976de311e591c6f97', // de laura
  usd: '6b0372526df1aeacf3fcab75', // del admin, con 1 petición
  cancelada: '6ad1ae1976de311e591c6e55',
  completada: '6ad1ae1976de311e591c6e57',
};
// El _id de la bitácora es un ObjectId en Mongo y un número consecutivo en Postgres.
const IGNORAR = ['bitacora.*._id'];
const VALIDACION = 'mensaje de validación (Mongoose en inglés / texto propio)';
const ficha = (clave) => (c) => `/api/reservaciones/${c.id(R[clave])}/ficha`;
const base = (clave) => (c) => `/api/reservaciones/${c.id(R[clave])}`;
const peticion = (clave) => (c) => `${base('sinDocumentos')(c)}/peticiones/${c.ids[clave]}`;

export default [
  login('sofia', 'sofia.mendez', 'Sofia#2025'),

  // Consulta.
  { nombre: 'ficha (quien la vendió)', ruta: ficha('conExtras'), como: 'laura', ignorar: IGNORAR },
  { nombre: 'ficha (otro agente: solo consulta)', ruta: ficha('conExtras'), como: 'sofia', ignorar: IGNORAR },
  { nombre: 'ficha con peticiones (Administrador)', ruta: ficha('conPeticiones'), como: 'admin', ignorar: IGNORAR },
  { nombre: 'ficha en USD', ruta: ficha('usd'), como: 'admin', ignorar: IGNORAR },
  { nombre: 'ficha cancelada', ruta: ficha('cancelada'), como: 'admin', ignorar: IGNORAR },
  { nombre: 'ficha completada', ruta: ficha('completada'), como: 'laura', ignorar: IGNORAR },
  { nombre: 'ficha de otra agencia → 403', ruta: ficha('conExtras'), como: 'adminBajio' },
  { nombre: 'ficha siendo superAdmin → 403', ruta: ficha('conExtras'), como: 'superadmin' },
  { nombre: 'ficha con id mal formado → 400', ruta: '/api/reservaciones/abc/ficha', como: 'admin' },
  { nombre: 'ficha que no existe → 404', ruta: (c) => `/api/reservaciones/${c.id('0000000000000000000000ff')}/ficha`, como: 'admin' },
  { nombre: 'primera apertura (crea el checklist)', ruta: ficha('sinDocumentos'), como: 'laura', ignorar: IGNORAR,
    guardar: (c, r) => { c.ids.documentos = r.cuerpo?.documentos; } },
  { nombre: 'segunda apertura (no lo duplica)', ruta: ficha('sinDocumentos'), como: 'laura', ignorar: IGNORAR },

  // Peticiones.
  { nombre: 'nueva petición', status: 201, metodo: 'POST', ruta: (c) => `${base('sinDocumentos')(c)}/peticiones`, como: 'laura',
    cuerpo: { descripcion: '  Cuna en la habitación ', canal: ' WhatsApp ' }, guardar: (c, r) => { c.ids.pet = r.cuerpo?._id; } },
  { nombre: 'petición sin canal (Administrador)', status: 201, metodo: 'POST', ruta: (c) => `${base('sinDocumentos')(c)}/peticiones`, como: 'admin',
    cuerpo: { descripcion: 'Vista al mar' }, guardar: (c, r) => { c.ids.pet2 = r.cuerpo?._id; } },
  { nombre: 'petición sin descripción → 400', metodo: 'POST', ruta: (c) => `${base('sinDocumentos')(c)}/peticiones`, como: 'laura', cuerpo: { descripcion: '  ' } },
  { nombre: 'petición siendo otro agente → 403', metodo: 'POST', ruta: (c) => `${base('sinDocumentos')(c)}/peticiones`, como: 'sofia', cuerpo: { descripcion: 'X' } },
  { nombre: 'petición muy larga → 400', metodo: 'POST', ruta: (c) => `${base('sinDocumentos')(c)}/peticiones`, como: 'laura', cuerpo: { descripcion: 'x'.repeat(301) }, diferenciaEsperada: VALIDACION },
  // Error de Mongo: crea el pendiente "Enviar al proveedor" antes de validar y,
  // aunque responde 400, el pendiente se queda huérfano. Postgres valida antes y
  // no crea nada. Se quita del clon para que no aparezca en "Mi día" (13-pendientes).
  { nombre: 'quitar el pendiente huérfano que deja Mongo',
    ajusteMongo: async (db) => {
      const r = await db.collection('pendientes').deleteOne({ tipo: 'peticion', titulo: /^Enviar al proveedor: x+$/ });
      if (r.deletedCount !== 1) throw new Error('No apareció el pendiente huérfano de Mongo (¿ya se corrigió ese error?).');
    } },
  { nombre: 'marcar enviada', status: 200, metodo: 'PATCH', ruta: peticion('pet'), como: 'laura', cuerpo: { estatus: 'Enviada' } },
  { nombre: 'marcar enviada otra vez (sin cambios)', status: 200, metodo: 'PATCH', ruta: peticion('pet'), como: 'laura', cuerpo: { estatus: 'Enviada' } },
  { nombre: 'rechazar sin motivo → 400', metodo: 'PATCH', ruta: peticion('pet'), como: 'laura', cuerpo: { estatus: 'Rechazada' } },
  { nombre: 'rechazar con motivo', status: 200, metodo: 'PATCH', ruta: peticion('pet'), como: 'laura', cuerpo: { estatus: 'Rechazada', motivo: ' Hotel lleno ' } },
  { nombre: 'regresar a solicitada', status: 200, metodo: 'PATCH', ruta: peticion('pet'), como: 'admin', cuerpo: { estatus: 'Solicitada' } },
  { nombre: 'confirmar', status: 200, metodo: 'PATCH', ruta: peticion('pet'), como: 'laura', cuerpo: { estatus: 'Confirmada', motivo: 'se ignora' } },
  { nombre: 'estatus inválido → 400', metodo: 'PATCH', ruta: peticion('pet'), como: 'laura', cuerpo: { estatus: 'Lista' } },
  { nombre: 'petición que no existe → 404', metodo: 'PATCH', ruta: (c) => `${base('sinDocumentos')(c)}/peticiones/${c.id('0000000000000000000000ff')}`, como: 'laura', cuerpo: { estatus: 'Enviada' } },
  { nombre: 'petición mal formada → 404', metodo: 'PATCH', ruta: (c) => `${base('sinDocumentos')(c)}/peticiones/zzz`, como: 'laura', cuerpo: { estatus: 'Enviada' } },
  { nombre: 'petición de otra reservación → 404', metodo: 'PATCH', ruta: (c) => `${base('conExtras')(c)}/peticiones/${c.ids.pet}`, como: 'laura', cuerpo: { estatus: 'Enviada' } },
  { nombre: 'borrar petición', status: 204, metodo: 'DELETE', ruta: peticion('pet2'), como: 'laura' },
  { nombre: 'borrar otra vez → 404', metodo: 'DELETE', ruta: peticion('pet2'), como: 'laura' },

  // Documentos.
  { nombre: 'checklist: cambiar, quitar y agregar', status: 200, metodo: 'PUT', ruta: (c) => `${base('sinDocumentos')(c)}/documentos`, como: 'laura',
    cuerpo: (c) => {
      const [ident, , cupon, seguro] = c.ids.documentos;
      return { documentos: [{ ...ident, estatus: 'Listo' }, cupon, { ...seguro, estatus: 'No aplica' }, { nombre: ' Visa ' }] };
    },
    guardar: (c, r) => { c.ids.documentos = r.cuerpo; } },
  { nombre: 'checklist sin cambios', status: 200, metodo: 'PUT', ruta: (c) => `${base('sinDocumentos')(c)}/documentos`, como: 'laura', cuerpo: (c) => ({ documentos: c.ids.documentos }) },
  { nombre: 'checklist con estatus inválido → 400', metodo: 'PUT', ruta: (c) => `${base('sinDocumentos')(c)}/documentos`, como: 'laura', cuerpo: { documentos: [{ nombre: 'A', estatus: 'Hecho' }] } },
  { nombre: 'checklist con nombre vacío → 400', metodo: 'PUT', ruta: (c) => `${base('sinDocumentos')(c)}/documentos`, como: 'laura', cuerpo: { documentos: [{ nombre: ' ' }] } },
  { nombre: 'checklist de más de 30 → 400', metodo: 'PUT', ruta: (c) => `${base('sinDocumentos')(c)}/documentos`, como: 'laura', cuerpo: { documentos: Array.from({ length: 31 }, (_, i) => ({ nombre: `D${i}` })) } },
  { nombre: 'checklist que no es lista → 400', metodo: 'PUT', ruta: (c) => `${base('sinDocumentos')(c)}/documentos`, como: 'laura', cuerpo: { documentos: 'x' } },
  { nombre: 'checklist siendo otro agente → 403', metodo: 'PUT', ruta: (c) => `${base('sinDocumentos')(c)}/documentos`, como: 'sofia', cuerpo: { documentos: [] } },
  { nombre: 'checklist en una reservación sin abrir', status: 200, metodo: 'PUT', ruta: (c) => `${base('usd')(c)}/documentos`, como: 'admin', cuerpo: { documentos: [{ nombre: 'Pasaporte', estatus: 'Listo' }] } },

  // Notas.
  { nombre: 'nota en la bitácora', status: 201, metodo: 'POST', ruta: (c) => `${base('sinDocumentos')(c)}/notas`, como: 'laura', cuerpo: { texto: ' El cliente pidió factura ' } },
  { nombre: 'nota vacía → 400', metodo: 'POST', ruta: (c) => `${base('sinDocumentos')(c)}/notas`, como: 'laura', cuerpo: { texto: '' } },
  { nombre: 'nota siendo otro agente → 403', metodo: 'POST', ruta: (c) => `${base('sinDocumentos')(c)}/notas`, como: 'sofia', cuerpo: { texto: 'x' } },

  { nombre: 'ficha final', ruta: ficha('sinDocumentos'), como: 'laura', ignorar: IGNORAR },
  { nombre: 'ficha final en USD', ruta: ficha('usd'), como: 'admin', ignorar: IGNORAR },
  { nombre: 'detalle de la reservación con todo', ruta: base('sinDocumentos'), como: 'admin' },
];

function login(clave, userId, password) {
  return {
    nombre: `login ${userId}`,
    metodo: 'POST', ruta: '/api/auth/login', cuerpo: { userId, password }, status: 200,
    guardar: (c, r) => { if (r.cuerpo?.token) c.sesiones[clave] = r.cuerpo.token; },
  };
}
