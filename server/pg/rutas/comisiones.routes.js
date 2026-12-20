// /api/comisiones en Postgres. Mismo comportamiento que server/routes/comisiones.routes.js.
//
// Pago de comisiones a agentes (solo el Administrador de la empresa).
// Una venta entra cuando está LIQUIDADA (el cliente pagó todo); su fecha es la
// del último abono aplicado. La comisión = venta al público × % del agente, o
// un monto especial capturado a mano. Pagar marca la reservación con
// pagadaAlAgente = true y guarda en las columnas comision* cuánto, cuándo y quién pagó.
import { Router } from 'express';
import { and, asc, eq, gt, gte, inArray, lte, ne, notInArray, sql } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import { reservaciones, clientes, agentes, pagos } from '../../../database/pg/esquema.js';
import { registrarEvento } from '../../../database/pg/bitacora.js';
import { esUuid } from '../../../database/pg/ids.js';
import { errorHttp, usuarioDeLaSesion } from '../tenant.js';

const router = Router();

router.use((req, res, next) => {
  if (req.agente.rol !== 'Administrador') {
    return res.status(403).json({ error: 'Solo el Administrador de la empresa puede gestionar el pago de comisiones.' });
  }
  next();
});

const TOLERANCIA = 0.005;
const aCentavos = (n) => Math.round(Number(n || 0) * 100) / 100;
const comisionDe = (venta, porcentaje) => Math.round(Number(venta || 0) * Number(porcentaje || 0)) / 100;
const liquidada = and(gt(reservaciones.montoTotal, 0),
  sql`coalesce(${reservaciones.abonado}, 0) >= ${reservaciones.montoTotal} - ${TOLERANCIA}`);
// Abonos que cuentan para la liquidación (PAGO_CONTABLE de Mongo).
const pagoContable = notInArray(pagos.estatus, ['Cancelado', 'Pendiente']);

// Días de México (UTC-6) 'YYYY-MM-DD' → instantes inicio/fin del rango.
function rangoDe(desde, hasta) {
  const ok = (t) => /^\d{4}-\d{2}-\d{2}$/.test(String(t || ''));
  if (!ok(desde) || !ok(hasta) || desde > hasta) throw errorHttp(400, 'Rango de fechas inválido.');
  const inicio = new Date(`${desde}T00:00:00-06:00`);
  const fin = new Date(`${hasta}T23:59:59.999-06:00`);
  if (Number.isNaN(inicio.getTime()) || Number.isNaN(fin.getTime())) throw errorHttp(400, 'Rango de fechas inválido.');
  return { inicio, fin };
}

async function agenteDeLaEmpresa(req, id) {
  if (!esUuid(String(id ?? ''))) throw errorHttp(400, 'Selecciona un agente.');
  const [agente] = await db().select({
    id: agentes.id, nombre: agentes.nombre, estatus: agentes.estatus, porcentajeComision: agentes.porcentajeComision,
  }).from(agentes).where(and(eq(agentes.id, String(id)), eq(agentes.empresaId, req.agente.empresa)));
  if (!agente) throw errorHttp(404, 'Agente no encontrado en tu empresa.');
  return agente;
}

// El subdocumento pagoComision de Mongo, armado desde las columnas.
function pagoComisionDe(r) {
  const pago = Object.fromEntries(Object.entries({
    monto: r.comisionMonto, porcentaje: r.comisionPorcentaje, especial: r.comisionEspecial, base: r.comisionBase,
    moneda: r.comisionMoneda, fechaLiquidacion: r.comisionFechaLiquidacion, fecha: r.comisionFecha, pagadoPor: r.comisionPagadaPor,
  }).filter(([, v]) => v !== null && v !== undefined));
  return Object.keys(pago).length ? pago : undefined;
}

// Último abono aplicado por reservación.
const ultimosAbonos = () => db().select({
  reservacionId: pagos.reservacionId,
  ultimo: sql`max(${pagos.fecha})`.as('ultimo'),
}).from(pagos).where(pagoContable).groupBy(pagos.reservacionId).as('liq');

// GET /api/comisiones?agente=<id>&desde=YYYY-MM-DD&hasta=YYYY-MM-DD&pagadas=0|1
//  pagadas=0: ventas liquidadas en el rango, pendientes de pagar al agente.
//  pagadas=1: historial de comisiones pagadas en el rango (por fecha de pago).
router.get('/', async (req, res, next) => {
  try {
    const agente = await agenteDeLaEmpresa(req, req.query.agente);
    const { inicio, fin } = rangoDe(req.query.desde, req.query.hasta);
    const verPagadas = req.query.pagadas === '1';
    const base = [eq(reservaciones.empresaId, req.agente.empresa), eq(reservaciones.agenteId, agente.id)];

    let filas;
    if (verPagadas) {
      const fechaLiquidacion = reservaciones.comisionFechaLiquidacion;
      filas = await db().select({ r: reservaciones, cliente: clientes.nombreCompleto, fechaLiquidacion }).from(reservaciones)
        .leftJoin(clientes, eq(clientes.id, reservaciones.clienteId))
        .where(and(...base, eq(reservaciones.pagadaAlAgente, true), gte(reservaciones.comisionFecha, inicio), lte(reservaciones.comisionFecha, fin)))
        // Mongo ordena los nulos primero.
        .orderBy(sql`${fechaLiquidacion} asc nulls first`, asc(reservaciones.id)).limit(500);
    } else {
      const liq = ultimosAbonos();
      filas = await db().select({ r: reservaciones, cliente: clientes.nombreCompleto, fechaLiquidacion: sql`${liq.ultimo}`.mapWith(pagos.fecha) })
        .from(reservaciones)
        .innerJoin(liq, eq(liq.reservacionId, reservaciones.id))
        .leftJoin(clientes, eq(clientes.id, reservaciones.clienteId))
        .where(and(...base, ne(reservaciones.estatus, 'Cancelada'), eq(reservaciones.pagadaAlAgente, false), liquidada,
          sql`${liq.ultimo} >= ${inicio.toISOString()}::timestamptz`, sql`${liq.ultimo} <= ${fin.toISOString()}::timestamptz`))
        .orderBy(sql`${liq.ultimo} asc`, asc(reservaciones.id)).limit(500);
    }

    const porcentaje = agente.porcentajeComision || 0;
    res.json({
      agente: { id: agente.id, nombre: agente.nombre, estatus: agente.estatus, porcentaje },
      filas: filas.map(({ r, cliente, fechaLiquidacion }) => ({
        id: r.id,
        cliente: cliente || '—',
        destino: r.destino,
        fechaEntrada: r.fechaEntrada,
        fechaSalida: r.fechaSalida,
        estatus: r.estatus,
        moneda: r.moneda || 'MXN',
        venta: aCentavos(r.montoTotal),
        fechaLiquidacion: fechaLiquidacion || null,
        comision: comisionDe(r.montoTotal, porcentaje),
        pago: verPagadas ? pagoComisionDe(r) : undefined,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/comisiones/pagar { agente, reservaciones: [{ id, especial, monto }] }
// Todo o nada en la validación; luego cada reservación se marca de forma
// atómica (solo si sigue sin pagar), así dos clics no pagan dos veces.
router.post('/pagar', async (req, res, next) => {
  try {
    const empresa = req.agente.empresa;
    const agente = await agenteDeLaEmpresa(req, req.body.agente);
    const items = Array.isArray(req.body.reservaciones) ? req.body.reservaciones : [];
    if (items.length === 0) throw errorHttp(400, 'Selecciona al menos una reservación para pagar.');
    if (items.length > 500) throw errorHttp(400, 'Paga a lo más 500 reservaciones a la vez.');
    if (items.some((x) => !esUuid(String(x?.id ?? '')))) throw errorHttp(400, 'Reservación inválida.');

    const ids = [...new Set(items.map((x) => String(x.id)))];
    const [encontradas, ultimos] = await Promise.all([
      db().select().from(reservaciones)
        .where(and(inArray(reservaciones.id, ids), eq(reservaciones.empresaId, empresa), eq(reservaciones.agenteId, agente.id))),
      // Fecha de liquidación de cada una (último abono aplicado), para el registro.
      db().select({ id: pagos.reservacionId, ultimo: sql`max(${pagos.fecha})`.mapWith(pagos.fecha) }).from(pagos)
        .where(and(inArray(pagos.reservacionId, ids), pagoContable)).groupBy(pagos.reservacionId),
    ]);
    const porId = new Map(encontradas.map((r) => [r.id, r]));
    const liquidacionDe = new Map(ultimos.map((u) => [u.id, u.ultimo]));
    const porcentaje = agente.porcentajeComision || 0;

    const aPagar = items.map((x) => {
      const r = porId.get(String(x.id));
      if (!r) throw errorHttp(404, 'Una de las reservaciones no es de este agente o no existe.');
      if (r.pagadaAlAgente) throw errorHttp(409, `La reservación a ${r.destino} ya se le pagó al agente.`);
      if (r.estatus === 'Cancelada') throw errorHttp(400, `La reservación a ${r.destino} está cancelada.`);
      if (!(r.montoTotal > 0) || (r.abonado || 0) + TOLERANCIA < r.montoTotal) {
        throw errorHttp(400, `La reservación a ${r.destino} todavía no está liquidada por el cliente.`);
      }
      const especial = Boolean(x.especial);
      let monto;
      if (especial) {
        monto = aCentavos(x.monto);
        if (!Number.isFinite(Number(x.monto)) || monto < 0) throw errorHttp(400, `Captura un monto válido para el pago especial (${r.destino}).`);
        if (monto > r.montoTotal) throw errorHttp(400, `La comisión especial de ${r.destino} no puede ser mayor a la venta.`);
      } else {
        if (!(porcentaje > 0)) throw errorHttp(400, `${agente.nombre} no tiene % de comisión registrado: regístralo en Agentes o marca la reservación como pago especial.`);
        monto = comisionDe(r.montoTotal, porcentaje);
      }
      return { r, especial, monto };
    });

    const usuario = usuarioDeLaSesion(req);
    const ahora = new Date();
    const totales = {};
    let pagadas = 0;
    for (const { r, especial, monto } of aPagar) {
      const moneda = r.moneda || 'MXN';
      const base = aCentavos(r.montoTotal);
      const hecho = await transaccion(async (tx) => {
        const [fila] = await tx.update(reservaciones).set({
          pagadaAlAgente: true, comisionMonto: monto, comisionPorcentaje: porcentaje, comisionEspecial: especial, comisionBase: base,
          comisionMoneda: moneda, comisionFechaLiquidacion: liquidacionDe.get(r.id) || null, comisionFecha: ahora, comisionPagadaPor: usuario,
          updatedAt: ahora,
        }).where(and(eq(reservaciones.id, r.id), eq(reservaciones.empresaId, empresa), eq(reservaciones.pagadaAlAgente, false)))
          .returning({ id: reservaciones.id });
        if (!fila) return false; // otro usuario la pagó mientras tanto
        await registrarEvento({
          entidad: 'Reservacion', entidadId: r.id, empresa, evento: 'comisión pagada al agente',
          detalle: `${agente.nombre}: $${monto.toFixed(2)} ${moneda}${especial ? ' (pago especial)' : ` (${porcentaje} % de $${base.toFixed(2)})`}`,
          usuario,
        }, tx);
        return true;
      });
      if (!hecho) continue;
      pagadas += 1;
      totales[moneda] = aCentavos((totales[moneda] || 0) + monto);
    }
    res.json({ pagadas, omitidas: aPagar.length - pagadas, totales });
  } catch (err) {
    next(err);
  }
});

// POST /api/comisiones/:id/revertir — deshace un pago marcado por error.
router.post('/:id/revertir', async (req, res, next) => {
  try {
    if (!esUuid(String(req.params.id))) throw errorHttp(400, 'Reservación inválida.');
    const empresa = req.agente.empresa;
    await transaccion(async (tx) => {
      const [r] = await tx.select().from(reservaciones)
        .where(and(eq(reservaciones.id, req.params.id), eq(reservaciones.empresaId, empresa), eq(reservaciones.pagadaAlAgente, true)))
        .for('update');
      if (!r) throw errorHttp(404, 'La reservación no existe o no tiene comisión pagada.');
      await tx.update(reservaciones).set({
        pagadaAlAgente: false, comisionMonto: null, comisionPorcentaje: null, comisionEspecial: null, comisionBase: null,
        comisionMoneda: null, comisionFechaLiquidacion: null, comisionFecha: null, comisionPagadaPor: null, updatedAt: new Date(),
      }).where(eq(reservaciones.id, r.id));
      await registrarEvento({
        entidad: 'Reservacion', entidadId: r.id, empresa, evento: 'pago de comisión revertido',
        detalle: `Se deshizo el pago de $${aCentavos(r.comisionMonto).toFixed(2)} ${r.comisionMoneda || ''} (${r.destino}).`,
        usuario: usuarioDeLaSesion(req),
      }, tx);
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
