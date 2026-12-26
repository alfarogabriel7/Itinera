// Archivos (logos y comprobantes) fuera de la base. Dos modos:
//   - Supabase Storage (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY): un bucket
//     privado (SUPABASE_BUCKET, por defecto "archivos"). Se usa la API REST de
//     Storage directamente; la llave secreta solo vive en el servidor.
//   - Carpeta local (ALMACEN_LOCAL=<carpeta>): para el comparador y para
//     desarrollar sin credenciales. Si está definida, tiene prioridad.
// Rutas dentro del bucket: <empresa>/logo/<nombre>.<ext> y
// <empresa>/comprobantes/<id>.<ext>. Nunca se sirven directo al navegador: la
// API valida permisos y entrega el archivo.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

const EXTENSION = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
// Límite del bucket: el comprobante más grande que acepta la API (4 MB) con holgura.
const LIMITE_BUCKET = 5 * 1024 * 1024;

const bucket = () => process.env.SUPABASE_BUCKET || 'archivos';
const carpetaLocal = () => process.env.ALMACEN_LOCAL || null;
const supabase = () => {
  // Solo el dominio: tolera que se copie la URL de la API REST (…/rest/v1/).
  const crudo = process.env.SUPABASE_URL?.trim();
  let url = null;
  try { url = crudo ? new URL(crudo).origin : null; } catch { url = null; }
  const llave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && llave ? { url, llave } : null;
};

export const modoAlmacen = () => (carpetaLocal() ? 'local' : supabase() ? 'supabase' : null);

function sinConfigurar() {
  const err = new Error('El almacenamiento de archivos no está configurado en el servidor.');
  err.status = 503;
  return err;
}

const extensionDe = (tipo) => EXTENSION[tipo] || 'bin';
export const rutaLogo = (empresaId, tipo, nombre = randomUUID()) => `${empresaId}/logo/${nombre}.${extensionDe(tipo)}`;
export const rutaComprobante = (empresaId, comprobanteId, tipo) => `${empresaId}/comprobantes/${comprobanteId}.${extensionDe(tipo)}`;
// Archivos de la copia inicial que aún no se suben (ruta "mongo:<id>").
export const sinSubir = (ruta) => !ruta || ruta.startsWith('mongo:');

// Ruta segura dentro de la carpeta local (nunca fuera de ella).
function archivoLocal(ruta) {
  const base = resolve(carpetaLocal());
  const completo = resolve(base, ruta);
  if (!completo.startsWith(base + sep)) throw new Error(`Ruta de archivo inválida: ${ruta}`);
  return completo;
}

async function llamar(metodo, camino, { cuerpo, cabeceras = {} } = {}) {
  const { url, llave } = supabase();
  return fetch(`${url}/storage/v1/${camino}`, {
    method: metodo,
    headers: { apikey: llave, Authorization: `Bearer ${llave}`, ...cabeceras },
    body: cuerpo,
  });
}

async function fallaStorage(r, que) {
  const texto = await r.text().catch(() => '');
  return new Error(`Storage respondió ${r.status} al ${que}: ${texto.slice(0, 200)}`);
}

const objeto = (ruta) => `object/${encodeURIComponent(bucket())}/${ruta.split('/').map(encodeURIComponent).join('/')}`;

// Sube (o reemplaza) un archivo.
export async function subirArchivo(ruta, datos, tipo) {
  const modo = modoAlmacen();
  if (modo === 'local') {
    const archivo = archivoLocal(ruta);
    await mkdir(dirname(archivo), { recursive: true });
    await writeFile(archivo, datos);
    return;
  }
  if (!modo) throw sinConfigurar();
  const r = await llamar('POST', objeto(ruta), { cuerpo: datos, cabeceras: { 'Content-Type': tipo, 'x-upsert': 'true' } });
  if (!r.ok) throw await fallaStorage(r, `subir ${ruta}`);
}

// Contenido del archivo, o null si no existe.
export async function descargarArchivo(ruta) {
  const modo = modoAlmacen();
  if (modo === 'local') {
    try {
      return await readFile(archivoLocal(ruta));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }
  if (!modo) throw sinConfigurar();
  const r = await llamar('GET', objeto(ruta));
  // Storage responde 400 con "not_found" en algunos casos, además de 404.
  if (r.status === 404 || r.status === 400) return null;
  if (!r.ok) throw await fallaStorage(r, `leer ${ruta}`);
  return Buffer.from(await r.arrayBuffer());
}

export async function borrarArchivo(ruta) {
  if (sinSubir(ruta)) return;
  const modo = modoAlmacen();
  if (modo === 'local') {
    await rm(archivoLocal(ruta), { force: true });
    return;
  }
  if (!modo) throw sinConfigurar();
  const r = await llamar('DELETE', `object/${encodeURIComponent(bucket())}`, {
    cuerpo: JSON.stringify({ prefixes: [ruta] }), cabeceras: { 'Content-Type': 'application/json' },
  });
  if (!r.ok) throw await fallaStorage(r, `borrar ${ruta}`);
}

// Borrado que no debe tumbar la operación (el registro ya quedó bien): solo se avisa.
export const borrarSinFallar = (ruta) => borrarArchivo(ruta).catch((err) => console.error('No se pudo borrar el archivo', ruta, '-', err.message));

// Crea el bucket privado si no existe (lo usa el script de copia).
export async function asegurarBucket() {
  const modo = modoAlmacen();
  if (modo === 'local') {
    await mkdir(resolve(carpetaLocal()), { recursive: true });
    return 'carpeta local';
  }
  if (!modo) throw sinConfigurar();
  const r = await llamar('GET', `bucket/${encodeURIComponent(bucket())}`);
  if (r.ok) {
    const b = await r.json();
    if (b.public) throw new Error(`El bucket "${bucket()}" es público; debe ser privado.`);
    return `bucket "${bucket()}" (ya existía)`;
  }
  const crear = await llamar('POST', 'bucket', {
    cuerpo: JSON.stringify({
      id: bucket(), name: bucket(), public: false, file_size_limit: LIMITE_BUCKET,
      allowed_mime_types: Object.keys(EXTENSION),
    }),
    cabeceras: { 'Content-Type': 'application/json' },
  });
  if (!crear.ok) throw await fallaStorage(crear, `crear el bucket "${bucket()}"`);
  return `bucket "${bucket()}" (creado, privado)`;
}
