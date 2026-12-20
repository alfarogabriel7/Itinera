// Comprobantes (PDF o imagen) de cobros a clientes y de pagos a proveedores, en
// Postgres + Storage. Mismas reglas que server/utils/comprobantes.js:
//   - cualquier usuario de la empresa del pago puede adjuntar y ver;
//   - un pago cancelado no admite comprobante nuevo;
//   - reemplazar uno existente solo lo hace el Administrador;
//   - todo cambio queda en la bitácora.
// Orden: subir el archivo → transacción (comprobante + pago + bitácora) →
// borrar el archivo anterior. Si la transacción falla, se borra el nuevo.
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db, transaccion } from '../../database/pg/conexion.js';
import { comprobantes } from '../../database/pg/esquema.js';
import { registrarCambios } from '../../database/pg/bitacora.js';
import { aApi } from '../../database/pg/modelos/pagos.js';
import { rutaComprobante, subirArchivo, descargarArchivo, borrarSinFallar, sinSubir } from '../../database/pg/almacen.js';
import { detectarTipo, nombreSeguro, leerArchivo, enviarArchivo } from '../utils/archivos.js';
import { perteneceAlAlcance, usuarioDeLaSesion, idValido } from './tenant.js';

// 4 MB: Vercel rechaza peticiones de más de 4.5 MB a una función.
const LIMITE_COMPROBANTE = 4 * 1024 * 1024;

// tabla: pagos o pagosProveedores (Drizzle); entidad: 'Pago' o 'PagoProveedor'.
export function rutasComprobante(router, { tabla, entidad }) {
  const buscarPago = async (id) => (await db().select().from(tabla).where(eq(tabla.id, idValido(id))))[0];

  // PUT /:id/comprobante — el cuerpo es el archivo tal cual (no JSON) y el
  // nombre original viaja en la cabecera X-Nombre-Archivo.
  router.put(
    '/:id/comprobante',
    leerArchivo(LIMITE_COMPROBANTE, 'El comprobante no puede pesar más de 4 MB.'),
    async (req, res, next) => {
      try {
        const pago = await buscarPago(req.params.id);
        if (!pago) return res.status(404).json({ error: 'Pago no encontrado' });
        if (!perteneceAlAlcance(pago, req)) {
          return res.status(403).json({ error: 'No tienes permiso para adjuntar comprobantes a este pago.' });
        }
        if (pago.estatus === 'Cancelado') {
          return res.status(400).json({ error: 'No se puede adjuntar un comprobante a un pago cancelado.' });
        }
        if (pago.comprobanteId && req.agente.rol !== 'Administrador') {
          return res.status(403).json({ error: 'Este pago ya tiene comprobante; solo el Administrador puede reemplazarlo.' });
        }

        const datos = req.body;
        const tipo = detectarTipo(datos);
        if (!tipo) {
          return res.status(400).json({ error: 'El comprobante debe ser un PDF o una imagen (JPG, PNG o WEBP).' });
        }

        const usuario = usuarioDeLaSesion(req);
        const nombreArchivo = nombreSeguro(req.get('X-Nombre-Archivo'), 'comprobante');
        const id = randomUUID();
        const ruta = rutaComprobante(pago.empresaId, id, tipo);
        await subirArchivo(ruta, datos, tipo);

        let anterior = null;
        let resultado;
        try {
          resultado = await transaccion(async (tx) => {
            // Bloquea el pago: dos reemplazos simultáneos no dejan comprobantes huérfanos.
            const [actual] = await tx.select().from(tabla).where(eq(tabla.id, pago.id)).for('update');
            if (actual.comprobanteId) {
              [anterior] = await tx.select().from(comprobantes)
                .where(and(eq(comprobantes.id, actual.comprobanteId), eq(comprobantes.empresaId, actual.empresaId)));
            }
            const [nuevo] = await tx.insert(comprobantes).values({
              id, empresaId: actual.empresaId, ruta, nombreArchivo, tipo, tamano: datos.length, subidoPor: usuario,
            }).returning();
            const [fila] = await tx.update(tabla).set({ comprobanteId: id, updatedAt: new Date() }).where(eq(tabla.id, actual.id)).returning();
            if (anterior) await tx.delete(comprobantes).where(eq(comprobantes.id, anterior.id));
            await registrarCambios({
              entidad, entidadId: actual.id, empresa: actual.empresaId,
              anterior: { comprobante: anterior?.nombreArchivo || null }, nuevo: { comprobante: nombreArchivo }, usuario,
            }, tx);
            return aApi(fila, { comprobante: nuevo });
          });
        } catch (err) {
          await borrarSinFallar(ruta);
          throw err;
        }
        if (anterior) await borrarSinFallar(anterior.ruta);
        res.json(resultado);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/:id/comprobante', async (req, res, next) => {
    try {
      const pago = await buscarPago(req.params.id);
      if (!pago) return res.status(404).json({ error: 'Pago no encontrado' });
      if (!perteneceAlAlcance(pago, req)) {
        return res.status(403).json({ error: 'No tienes permiso para ver este comprobante.' });
      }
      // Se busca también por empresa: un comprobante nunca se sirve fuera de su empresa.
      const [comprobante] = pago.comprobanteId
        ? await db().select().from(comprobantes).where(and(eq(comprobantes.id, pago.comprobanteId), eq(comprobantes.empresaId, pago.empresaId)))
        : [];
      const datos = comprobante && !sinSubir(comprobante.ruta) ? await descargarArchivo(comprobante.ruta) : null;
      if (!datos) return res.status(404).json({ error: 'Este pago no tiene comprobante.' });
      enviarArchivo(res, { tipo: comprobante.tipo, nombreArchivo: comprobante.nombreArchivo, datos });
    } catch (err) {
      next(err);
    }
  });
}
