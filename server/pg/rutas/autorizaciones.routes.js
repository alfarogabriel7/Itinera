// /api/autorizaciones en Postgres. Mismo comportamiento que server/routes/autorizaciones.routes.js.
//
// Bandeja de Autorizaciones (solo el Administrador de la empresa): pagos de
// clientes y a proveedores que registraron los agentes y esperan autorización.
// La lógica de autorizar y rechazar está en server/pg/autorizaciones.js.
import { Router } from 'express';
import { and, asc, eq, inArray, count } from 'drizzle-orm';
import { db } from '../../../database/pg/conexion.js';
import { pagos, pagosProveedores, reservaciones, detalleReservacion, clientes, agentes, proveedores } from '../../../database/pg/esquema.js';
import { cargarComprobantes } from '../../../database/pg/modelos/pagos.js';
import { errorHttp } from '../tenant.js';
import { autorizarPago, rechazarPago } from '../autorizaciones.js';

const router = Router();

router.use((req, res, next) => {
  if (req.agente?.rol !== 'Administrador') {
    return res.status(403).json({ error: 'Solo el Administrador de la empresa puede autorizar pagos.' });
  }
  next();
});

const aCentavos = (n) => Math.round(Number(n || 0) * 100) / 100;
const LIMITE = 300;
const pendientesDe = (tabla, req) => and(eq(tabla.empresaId, req.agente.empresa), eq(tabla.estatus, 'Pendiente'));

// GET /api/autorizaciones/resumen — cuántos pagos esperan autorización (contador del menú).
router.get('/resumen', async (req, res, next) => {
  try {
    const [[{ clientes: c }], [{ proveedores: p }]] = await Promise.all([
      db().select({ clientes: count() }).from(pagos).where(pendientesDe(pagos, req)),
      db().select({ proveedores: count() }).from(pagosProveedores).where(pendientesDe(pagosProveedores, req)),
    ]);
    res.json({ clientes: Number(c), proveedores: Number(p), total: Number(c) + Number(p) });
  } catch (err) {
    next(err);
  }
});

// GET /api/autorizaciones — todos los pagos pendientes de autorizar, del más antiguo al más reciente.
router.get('/', async (req, res, next) => {
  try {
    const consulta = (tabla) => db().select({ p: tabla, capturista: agentes.nombre }).from(tabla)
      .leftJoin(agentes, eq(agentes.id, tabla.agenteId))
      .where(pendientesDe(tabla, req)).orderBy(asc(tabla.createdAt), asc(tabla.id)).limit(LIMITE);
    const [cobros, pagosProv] = await Promise.all([consulta(pagos), consulta(pagosProveedores)]);

    const todos = [...cobros, ...pagosProv].map((f) => f.p);
    const idsReservacion = [...new Set(todos.map((p) => p.reservacionId))];
    const idsDetalle = [...new Set(pagosProv.map((f) => f.p.detalleId))];
    const idsProveedor = [...new Set(pagosProv.map((f) => f.p.proveedorId))];
    const [filasReservacion, servicios, nombres, comprobantes] = await Promise.all([
      idsReservacion.length
        ? db().select({ r: reservaciones, cliente: clientes.nombreCompleto }).from(reservaciones)
          .leftJoin(clientes, eq(clientes.id, reservaciones.clienteId))
          .where(and(inArray(reservaciones.id, idsReservacion), eq(reservaciones.empresaId, req.agente.empresa)))
        : [],
      idsDetalle.length ? db().select().from(detalleReservacion).where(inArray(detalleReservacion.id, idsDetalle)) : [],
      idsProveedor.length
        ? db().select({ id: proveedores.id, nombre: proveedores.nombreProveedor }).from(proveedores).where(inArray(proveedores.id, idsProveedor))
        : [],
      cargarComprobantes(db(), todos.map((p) => p.comprobanteId)),
    ]);
    const porId = new Map(filasReservacion.map((f) => [f.r.id, f]));
    const servicioPorId = new Map(servicios.map((d) => [d.id, d]));
    const nombreProveedor = new Map(nombres.map((p) => [p.id, p.nombre]));

    const base = ({ p, capturista }, tipo) => {
      const f = porId.get(p.reservacionId);
      const comprobante = comprobantes.get(p.comprobanteId);
      return {
        fila: {
          tipo,
          id: p.id,
          monto: aCentavos(p.monto),
          moneda: p.moneda || 'MXN',
          formaPago: p.formaPago,
          referencia: p.referencia || '',
          fecha: p.fecha,
          registrado: p.createdAt,
          capturista: capturista || '—',
          comprobante: comprobante ? { nombreArchivo: comprobante.nombreArchivo } : null,
          reservacion: f ? {
            id: f.r.id,
            destino: f.r.destino,
            cliente: f.cliente || '—',
            fechaEntrada: f.r.fechaEntrada,
            fechaSalida: f.r.fechaSalida,
            estatus: f.r.estatus,
          } : null,
        },
        r: f?.r,
      };
    };

    const datos = [
      ...cobros.map((x) => {
        const { fila, r } = base(x, 'cliente');
        // Saldo del cliente antes de aplicar este pago.
        return { ...fila, saldoActual: r ? aCentavos(r.montoTotal - (r.abonado || 0)) : null };
      }),
      ...pagosProv.map((x) => {
        const { fila, r } = base(x, 'proveedor');
        const d = r && servicioPorId.get(x.p.detalleId);
        return {
          ...fila,
          proveedor: nombreProveedor.get(x.p.proveedorId) || 'Proveedor',
          servicio: d?.claveReservacion || '',
          saldoActual: d ? aCentavos(d.totalReservacion - (d.pagado || 0)) : null,
        };
      }),
    ].sort((a, b) => new Date(a.registrado) - new Date(b.registrado));

    res.json({ datos, totales: { clientes: cobros.length, proveedores: pagosProv.length } });
  } catch (err) {
    next(err);
  }
});

const TIPOS = new Set(['cliente', 'proveedor']);
const tipoDe = (req) => {
  if (!TIPOS.has(req.params.tipo)) throw errorHttp(400, 'Tipo de pago inválido.');
  return req.params.tipo;
};

// POST /api/autorizaciones/:tipo/:id/autorizar — aplica el pago a la reservación.
router.post('/:tipo/:id/autorizar', async (req, res, next) => {
  try {
    const pago = await autorizarPago(req, tipoDe(req), req.params.id);
    res.json({ id: pago.id, estatus: pago.estatus });
  } catch (err) {
    next(err);
  }
});

// POST /api/autorizaciones/:tipo/:id/rechazar { motivo } — el pago queda Cancelado.
router.post('/:tipo/:id/rechazar', async (req, res, next) => {
  try {
    const pago = await rechazarPago(req, tipoDe(req), req.params.id, req.body?.motivo);
    res.json({ id: pago.id, estatus: pago.estatus });
  } catch (err) {
    next(err);
  }
});

export default router;
