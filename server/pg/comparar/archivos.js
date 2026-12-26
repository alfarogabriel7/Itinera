// Archivos de prueba para los escenarios de logos y comprobantes. Solo importan
// los primeros bytes (el servidor detecta el tipo por ellos), más un relleno
// para que cada uno tenga un tamaño y una huella distintos.
const con = (cabecera, relleno) => Buffer.concat([Buffer.from(cabecera), Buffer.alloc(relleno, 7)]);

export const PNG = con([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 2048);
export const JPG = con([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1], 3000);
export const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 1, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(1500, 3)]);
export const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n%prueba de comprobante\n'), Buffer.alloc(4096, 32)]);
export const TEXTO = Buffer.from('esto no es una imagen ni un PDF, solo texto plano');
export const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
export const grande = (megas) => con([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], Math.ceil(megas * 1024 * 1024));

// Pasos de comprobante para un módulo de pagos.
//   api: '/api/pagos' o '/api/pagos-proveedor'
//   ids: claves guardadas en c.ids → { pendiente (sin comprobante, de Sofía), cancelado, sinComprobante }
export function pasosComprobante(api, { pendiente, cancelado, sinComprobante }) {
  const de = (clave) => (c) => `${api}/${c.ids[clave]}/comprobante`;
  const nombre = (texto) => ({ 'X-Nombre-Archivo': encodeURIComponent(texto) });
  return [
    { nombre: 'comprobante: el pago no tiene → 404', ruta: de(pendiente), como: 'admin' },
    { nombre: 'adjuntar comprobante (agente, PDF)', status: 200, metodo: 'PUT', ruta: de(pendiente), como: 'sofia', cuerpo: PDF, cabeceras: nombre('transferencia diciembre.pdf') },
    { nombre: 'ver el comprobante (agente)', ruta: de(pendiente), como: 'sofia' },
    { nombre: 'ver el comprobante (otro agente de la empresa)', ruta: de(pendiente), como: 'laura' },
    { nombre: 'reemplazar siendo agente → 403', metodo: 'PUT', ruta: de(pendiente), como: 'sofia', cuerpo: PNG, cabeceras: nombre('otra.png') },
    { nombre: 'reemplazar (Administrador, PNG, nombre con / y :)', status: 200, metodo: 'PUT', ruta: de(pendiente), como: 'admin', cuerpo: PNG, cabeceras: nombre('fotos/recibo: 12.png') },
    { nombre: 'ver el comprobante reemplazado', ruta: de(pendiente), como: 'admin' },
    { nombre: 'reemplazar sin nombre (JPG)', status: 200, metodo: 'PUT', ruta: de(pendiente), como: 'admin', cuerpo: JPG },
    { nombre: 'ver el JPG', ruta: de(pendiente), como: 'admin' },
    { nombre: 'comprobante de texto → 400', metodo: 'PUT', ruta: de(pendiente), como: 'admin', cuerpo: TEXTO },
    { nombre: 'comprobante de más de 4 MB → 413', metodo: 'PUT', ruta: de(pendiente), como: 'admin', cuerpo: grande(4.1) },
    { nombre: 'comprobante a un pago cancelado → 400', metodo: 'PUT', ruta: de(cancelado), como: 'admin', cuerpo: PDF },
    { nombre: 'comprobante de un pago cancelado sin archivo → 404', ruta: de(sinComprobante), como: 'admin' },
    { nombre: 'adjuntar desde otra agencia → 403', metodo: 'PUT', ruta: de(pendiente), como: 'adminBajio', cuerpo: PDF },
    { nombre: 'ver desde otra agencia → 403', ruta: de(pendiente), como: 'adminBajio' },
    { nombre: 'comprobante de pago mal formado → 400', metodo: 'PUT', ruta: `${api}/abc/comprobante`, como: 'admin', cuerpo: PDF },
    { nombre: 'comprobante de pago que no existe → 404', ruta: (c) => `${api}/${c.id('0000000000000000000000ff')}/comprobante`, como: 'admin' },
  ];
}
