// Logo de la empresa en Postgres + Storage (lo usan Empresas y Mi agencia).
// El archivo va al almacenamiento con un nombre nuevo cada vez; la fila de la
// empresa solo guarda su ruta y datos. Orden: subir el nuevo → transacción
// (fila + bitácora) → borrar el anterior. Si la transacción falla, se borra el
// nuevo; si borrar el anterior falla, solo queda un archivo sin uso.
import { eq } from 'drizzle-orm';
import { transaccion } from '../../database/pg/conexion.js';
import { empresas } from '../../database/pg/esquema.js';
import { registrarCambios } from '../../database/pg/bitacora.js';
import { rutaLogo, subirArchivo, descargarArchivo, borrarSinFallar, sinSubir } from '../../database/pg/almacen.js';
import { detectarTipo, enviarArchivo, JPEG, PNG, WEBP } from '../utils/archivos.js';
import { errorHttp, usuarioDeLaSesion } from './tenant.js';

// 1 MB es de sobra para un logo y mantiene ligero el recibo.
export const LIMITE_LOGO = 1024 * 1024;
export const MSG_LIMITE_LOGO = 'El logo no puede pesar más de 1 MB.';

// PNG, JPG o WEBP. SVG no se acepta: puede llevar scripts incrustados.
export function tipoDeLogo(datos) {
  const tipo = detectarTipo(datos);
  if (![PNG, JPEG, WEBP].includes(tipo)) throw errorHttp(400, 'El logo debe ser una imagen PNG, JPG o WEBP.');
  return tipo;
}

const bloquear = async (tx, id) => (await tx.select().from(empresas).where(eq(empresas.id, id)).for('update'))[0];

export async function guardarLogo(req, empresa, datos, tipo) {
  const ruta = rutaLogo(empresa.id, tipo);
  await subirArchivo(ruta, datos, tipo);
  let anterior;
  let actualizado;
  try {
    await transaccion(async (tx) => {
      const actual = await bloquear(tx, empresa.id);
      if (!actual) throw errorHttp(404, 'Empresa no encontrada');
      anterior = actual.logoRuta;
      actualizado = new Date();
      await tx.update(empresas).set({ logoRuta: ruta, logoTipo: tipo, logoTamano: datos.length, logoActualizado: actualizado, updatedAt: actualizado })
        .where(eq(empresas.id, empresa.id));
      await registrarCambios({
        entidad: 'Empresa', entidadId: empresa.id, empresa: empresa.id,
        anterior: { logo: actual.logoTipo ? 'logo anterior' : null },
        nuevo: { logo: `logo ${tipo} (${Math.round(datos.length / 1024)} KB)` },
        usuario: usuarioDeLaSesion(req),
      }, tx);
    });
  } catch (err) {
    await borrarSinFallar(ruta);
    throw err;
  }
  if (anterior && anterior !== ruta) await borrarSinFallar(anterior);
  return { logo: { tipo, tamano: datos.length, actualizado } };
}

export async function quitarLogo(req, empresa) {
  if (!empresa.logoTipo) return;
  let anterior;
  await transaccion(async (tx) => {
    const actual = await bloquear(tx, empresa.id);
    if (!actual?.logoTipo) return;
    anterior = actual.logoRuta;
    await tx.update(empresas).set({ logoRuta: null, logoTipo: null, logoTamano: null, logoActualizado: null, updatedAt: new Date() })
      .where(eq(empresas.id, empresa.id));
    await registrarCambios({
      entidad: 'Empresa', entidadId: empresa.id, empresa: empresa.id,
      anterior: { logo: 'logo anterior' }, nuevo: { logo: null }, usuario: usuarioDeLaSesion(req),
    }, tx);
  });
  if (anterior) await borrarSinFallar(anterior);
}

export async function enviarLogo(res, empresa) {
  const datos = empresa?.logoTipo && !sinSubir(empresa.logoRuta) ? await descargarArchivo(empresa.logoRuta) : null;
  if (!datos?.length) return res.status(404).json({ error: 'La empresa no tiene logo.' });
  enviarArchivo(res, { tipo: empresa.logoTipo, nombreArchivo: `logo-${empresa.id}`, datos });
}
