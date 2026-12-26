// /api/dashboard en Postgres. Mismo comportamiento que server/routes/dashboard.routes.js.
import { Router } from 'express';
import { and, asc, desc, eq, gte, lt, ne, notInArray, inArray, sql } from 'drizzle-orm';
import { db } from '../../../database/pg/conexion.js';
import {
  reservaciones, pagos, agentes, clientes, proveedores, detalleReservacion, extrasServicio,
} from '../../../database/pg/esquema.js';
import { bloquearSuperAdmin } from '../tenant.js';
import { MONEDAS, MONEDA_PREDETERMINADA, monedaDe } from '../../../database/catalogos/monedas.js';
import { completarTerminadas } from '../estatusReservacion.js';
import { condicionCartera } from '../cartera.js';

const router = Router();

// Los meses se cortan en hora del centro de México. Desde 2022 México ya no
// cambia de horario, así que el desfase es fijo: UTC-6.
const DESFASE_MS = 6 * 60 * 60 * 1000;
// Meses siguientes que muestra "Ventas a futuro".
const MESES_FUTURO = 6;
const DIA_MS = 24 * 60 * 60 * 1000;

const aCentavos = (n) => Math.round(Number(n || 0) * 100) / 100;
const suma = (expr) => sql`coalesce(sum(${expr}), 0)`.mapWith(Number);
const cuenta = () => sql`count(*)`.mapWith(Number);

// "Venta" = reservación no cancelada, por su precio de venta (montoTotal), en
// el mes en que inicia el viaje (fechaEntrada). fechaEntrada es un día de
// calendario: se agrupa tal cual.
const ventaValida = ne(reservaciones.estatus, 'Cancelada');
const mesDeViaje = sql`to_char(${reservaciones.fechaEntrada}, 'YYYY-MM')`;
// Los pagos son un momento real: su mes es el de la hora de México.
const mesDelPago = sql`to_char((${pagos.fecha} at time zone 'UTC') - interval '6 hours', 'YYYY-MM')`;
// Ni cancelados ni pendientes de autorizar (PAGO_CONTABLE de Mongo).
const pagoAplicado = notInArray(pagos.estatus, ['Cancelado', 'Pendiente']);
// MXN incluye lo que no sea de otra moneda (como filtroMoneda de Mongo).
const deMoneda = (columna, moneda) => (moneda === MONEDA_PREDETERMINADA
  ? notInArray(columna, MONEDAS.filter((m) => m !== moneda))
  : eq(columna, moneda));
const enRango = ([desde, hasta]) => and(gte(reservaciones.fechaEntrada, desde), lt(reservaciones.fechaEntrada, hasta));

const soloAdministrador = (req, res) => {
  if (req.agente.rol === 'Administrador') return false;
  res.status(403).json({ error: 'El tablero de ventas es solo para el Administrador de la empresa.' });
  return true;
};

// Referencias de calendario (en hora de México) para "ahora".
function calendario(ahora = new Date()) {
  const mx = new Date(ahora.getTime() - DESFASE_MS);
  const anio = mx.getUTCFullYear();
  const mes = mx.getUTCMonth();
  // Medianoche (hora de México) del día 1 de hace `k` meses, para los pagos.
  const inicioMes = (k, a = anio, m = mes) => new Date(Date.UTC(a, m - k, 1) + DESFASE_MS);
  const clave = (k) => {
    const d = new Date(Date.UTC(anio, mes - k, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  };
  return { ahora, anio, mes, dia: mx.getUTCDate(), inicioMes, clave };
}

// Día 1 (medianoche UTC) del mes de hace `k` meses; k negativo = meses futuros.
const mesViaje = (cal, k) => new Date(Date.UTC(cal.anio, cal.mes - k, 1));

// Periodo actual y el anterior para comparar, por meses completos de viaje.
function rangos(periodo, cal) {
  const m = (k) => mesViaje(cal, k);
  const { anio } = cal;
  switch (periodo) {
    case 'mes':
      return { actual: [m(0), m(-1)], previo: [m(1), m(0)] };
    case 'anio':
      return {
        actual: [new Date(Date.UTC(anio, 0, 1)), new Date(Date.UTC(anio + 1, 0, 1))],
        previo: [new Date(Date.UTC(anio - 1, 0, 1)), new Date(Date.UTC(anio, 0, 1))],
      };
    case '24m':
      return { actual: [m(23), m(-1)], previo: null };
    case '12m':
    default:
      return { actual: [m(11), m(-1)], previo: [m(23), m(11)] };
  }
}

async function ventasEnRango(condicion, rango) {
  const [r] = await db().select({ ventas: suma(reservaciones.montoTotal), reservaciones: cuenta() })
    .from(reservaciones).where(and(condicion, ventaValida, enRango(rango)));
  return { ventas: aCentavos(r?.ventas), reservaciones: r?.reservaciones || 0 };
}

async function ventasPorAgente(empresa, rango, moneda = MONEDA_PREDETERMINADA) {
  const filas = await db().select({ agente: reservaciones.agenteId, ventas: suma(reservaciones.montoTotal), reservaciones: cuenta() })
    .from(reservaciones)
    .where(and(eq(reservaciones.empresaId, empresa), ventaValida, deMoneda(reservaciones.moneda, moneda), enRango(rango)))
    .groupBy(reservaciones.agenteId)
    .orderBy(asc(reservaciones.agenteId));
  return new Map(filas.map((f) => [String(f.agente), f]));
}

// Comisiones pagadas a cada agente cuya fecha de pago cae en el periodo. El
// rango viene en meses de calendario (medianoche UTC); el pago es un momento
// real, así que se recorre a la hora de México.
async function comisionesPagadasPorAgente(empresa, [desde, hasta], moneda = MONEDA_PREDETERMINADA) {
  const filas = await db().select({ agente: reservaciones.agenteId, monto: suma(reservaciones.comisionMonto), reservaciones: cuenta() })
    .from(reservaciones)
    .where(and(eq(reservaciones.empresaId, empresa), eq(reservaciones.pagadaAlAgente, true), eq(reservaciones.comisionMoneda, moneda),
      gte(reservaciones.comisionFecha, new Date(desde.getTime() + DESFASE_MS)), lt(reservaciones.comisionFecha, new Date(hasta.getTime() + DESFASE_MS))))
    .groupBy(reservaciones.agenteId);
  return new Map(filas.map((f) => [String(f.agente), f]));
}

// GET /api/dashboard/admin?periodo=mes|12m|anio|24m&moneda=MXN|USD
// Tablero ejecutivo del Administrador: ventas mensuales de 24 meses, indicadores
// y ranking de agentes del periodo elegido. Todo en la moneda elegida.
router.get('/admin', async (req, res, next) => {
  try {
    if (soloAdministrador(req, res)) return;
    const empresa = req.agente.empresa;
    await completarTerminadas(empresa);
    const cal = calendario();
    const moneda = monedaDe(req.query.moneda);
    const otraMoneda = MONEDAS.find((m) => m !== moneda);
    const deEmpresa = and(eq(reservaciones.empresaId, empresa), deMoneda(reservaciones.moneda, moneda));

    // --- Serie mensual de 24 meses (ventas, reservaciones y cobrado) ---
    const [ventasMes, cobradoMes] = await Promise.all([
      db().select({ mes: mesDeViaje, ventas: suma(reservaciones.montoTotal), reservaciones: cuenta() }).from(reservaciones)
        .where(and(deEmpresa, ventaValida, enRango([mesViaje(cal, 23), mesViaje(cal, -1)]))).groupBy(mesDeViaje),
      db().select({ mes: mesDelPago, cobrado: suma(pagos.monto) }).from(pagos)
        .where(and(eq(pagos.empresaId, empresa), pagoAplicado, deMoneda(pagos.moneda, moneda), gte(pagos.fecha, cal.inicioMes(23))))
        .groupBy(mesDelPago),
    ]);
    const vPorMes = new Map(ventasMes.map((v) => [v.mes, v]));
    const cPorMes = new Map(cobradoMes.map((c) => [c.mes, c.cobrado]));
    const meses = [];
    for (let k = 23; k >= 0; k--) {
      const mes = cal.clave(k);
      meses.push({
        mes,
        ventas: aCentavos(vPorMes.get(mes)?.ventas),
        reservaciones: vPorMes.get(mes)?.reservaciones || 0,
        cobrado: aCentavos(cPorMes.get(mes)),
        enCurso: k === 0,
      });
    }

    // --- Ventas a futuro: viajes ya vendidos que inician en los próximos meses ---
    const ventasFuturas = await db().select({
      mes: mesDeViaje, ventas: suma(reservaciones.montoTotal), cobrado: suma(reservaciones.abonado), reservaciones: cuenta(),
    }).from(reservaciones)
      .where(and(deEmpresa, ventaValida, enRango([mesViaje(cal, -1), mesViaje(cal, -(MESES_FUTURO + 1))]))).groupBy(mesDeViaje);
    const fPorMes = new Map(ventasFuturas.map((f) => [f.mes, f]));
    const futuro = [];
    for (let k = -1; k >= -MESES_FUTURO; k--) {
      const mes = cal.clave(k);
      const f = fPorMes.get(mes);
      const ventas = aCentavos(f?.ventas);
      const cobrado = aCentavos(f?.cobrado);
      futuro.push({ mes, ventas, reservaciones: f?.reservaciones || 0, cobrado, porCobrar: aCentavos(ventas - cobrado) });
    }

    // --- Indicadores ---
    const r12 = rangos('12m', cal);
    const rMes = rangos('mes', cal);
    const [mesActual, mesPrevio, doce, docePrevio] = await Promise.all([
      ventasEnRango(deEmpresa, rMes.actual),
      ventasEnRango(deEmpresa, rMes.previo),
      ventasEnRango(deEmpresa, r12.actual),
      ventasEnRango(deEmpresa, r12.previo),
    ]);

    // Saldo de las reservaciones activas: lo vendido menos lo cobrado (abonos aplicados).
    const abonos = db().select({ reservacionId: pagos.reservacionId, pagado: sql`sum(${pagos.monto})`.as('pagado') })
      .from(pagos).where(and(eq(pagos.empresaId, empresa), pagoAplicado)).groupBy(pagos.reservacionId).as('abonos');
    const [cartera] = await db().select({
      total: suma(reservaciones.montoTotal), pagado: suma(sql`coalesce(${abonos.pagado}, 0)`), reservaciones: cuenta(),
    }).from(reservaciones).leftJoin(abonos, eq(abonos.reservacionId, reservaciones.id))
      .where(and(deEmpresa, eq(reservaciones.estatus, 'Activa')));
    const porCobrar = aCentavos((cartera?.total || 0) - (cartera?.pagado || 0));

    const completos = meses.filter((m) => !m.enCurso);
    const mejorMes = completos.reduce((mejor, m) => (m.ventas > (mejor?.ventas ?? -1) ? m : mejor), null);

    // --- Ranking de agentes ---
    const periodo = ['mes', '12m', 'anio', '24m'].includes(req.query.periodo) ? req.query.periodo : 'mes';
    const r = rangos(periodo, cal);
    const [actual, previo, enOtraMoneda, lista, [conUSD], comisiones] = await Promise.all([
      ventasPorAgente(empresa, r.actual, moneda),
      r.previo ? ventasPorAgente(empresa, r.previo, moneda) : new Map(),
      ventasPorAgente(empresa, r.actual, otraMoneda),
      db().select({ id: agentes.id, nombre: agentes.nombre, rol: agentes.rol, estatus: agentes.estatus })
        .from(agentes).where(eq(agentes.empresaId, empresa)).orderBy(asc(agentes.id)),
      db().select({ id: reservaciones.id }).from(reservaciones)
        .where(and(eq(reservaciones.empresaId, empresa), ventaValida, eq(reservaciones.moneda, 'USD'))).limit(1),
      comisionesPagadasPorAgente(empresa, r.actual, moneda),
    ]);
    const totalPeriodo = [...actual.values()].reduce((acc, f) => acc + f.ventas, 0);
    const totalComisiones = [...comisiones.values()].reduce((acc, f) => acc + f.monto, 0);
    const ranking = lista
      .map((a) => {
        const f = actual.get(a.id);
        const ventas = aCentavos(f?.ventas);
        const reservacionesAgente = f?.reservaciones || 0;
        return {
          id: a.id,
          nombre: a.nombre,
          rol: a.rol,
          estatus: a.estatus,
          ventas,
          reservaciones: reservacionesAgente,
          ticketPromedio: reservacionesAgente ? aCentavos(ventas / reservacionesAgente) : 0,
          participacion: totalPeriodo ? Math.round((ventas / totalPeriodo) * 1000) / 10 : 0,
          ventasPrevio: r.previo ? aCentavos(previo.get(a.id)?.ventas) : null,
          // Informativo: lo que vendió en la otra moneda en el mismo periodo.
          ventasOtraMoneda: aCentavos(enOtraMoneda.get(a.id)?.ventas),
          // Pagado en el periodo por el módulo Pago de comisiones (en esta moneda).
          comisionPagada: aCentavos(comisiones.get(a.id)?.monto),
          comisionesPagadas: comisiones.get(a.id)?.reservaciones || 0,
        };
      })
      // Los dados de baja solo aparecen si vendieron o cobraron comisión en el periodo.
      .filter((a) => a.estatus === 'Activo' || a.ventas > 0 || a.ventasOtraMoneda > 0 || a.comisionPagada > 0)
      .sort((a, b) => b.ventas - a.ventas || a.nombre.localeCompare(b.nombre, 'es'));

    res.json({
      generado: cal.ahora,
      diaDelMes: cal.dia,
      moneda,
      otraMoneda,
      // Monedas con ventas en la empresa: el selector solo se muestra si hay más de una.
      monedas: conUSD ? MONEDAS : [MONEDA_PREDETERMINADA],
      meses,
      futuro,
      indicadores: {
        mesALaFecha: { ...mesActual, ventasPrevio: mesPrevio.ventas },
        ultimos12: { ...doce, ventasPrevio: docePrevio.ventas },
        ticketPromedio12: doce.reservaciones ? aCentavos(doce.ventas / doce.reservaciones) : 0,
        cobradoMes: meses[meses.length - 1].cobrado,
        porCobrar: { monto: porCobrar, reservaciones: cartera?.reservaciones || 0 },
        mejorMes: mejorMes && mejorMes.ventas > 0 ? { mes: mejorMes.mes, ventas: mejorMes.ventas } : null,
      },
      ranking: { periodo, total: aCentavos(totalPeriodo), totalComisiones: aCentavos(totalComisiones), agentes: ranking },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/dashboard/clientes?periodo=mes|12m|anio|24m&moneda=MXN|USD
// Top 5 de clientes con más reservaciones y top 3 de ventas más grandes del
// periodo (por fecha de viaje, sin canceladas, en la moneda elegida).
router.get('/clientes', async (req, res, next) => {
  try {
    if (soloAdministrador(req, res)) return;
    const empresa = req.agente.empresa;
    const moneda = monedaDe(req.query.moneda);
    const periodo = ['mes', '12m', 'anio', '24m'].includes(req.query.periodo) ? req.query.periodo : '12m';
    const r = rangos(periodo, calendario());
    const deEmpresa = and(eq(reservaciones.empresaId, empresa), deMoneda(reservaciones.moneda, moneda));
    const delPeriodo = and(deEmpresa, ventaValida, enRango(r.actual));

    const reservacionesCliente = cuenta();
    const ventasCliente = suma(reservaciones.montoTotal);
    const [grupos, mayores, { ventas: totalPeriodo }] = await Promise.all([
      db().select({
        id: reservaciones.clienteId, reservaciones: reservacionesCliente, ventas: ventasCliente,
        ultimoViaje: sql`max(${reservaciones.fechaEntrada})`.mapWith(reservaciones.fechaEntrada),
      }).from(reservaciones).where(delPeriodo).groupBy(reservaciones.clienteId)
        // Más reservaciones primero; a igualdad, el que más compró.
        .orderBy(sql`count(*) desc`, sql`sum(${reservaciones.montoTotal}) desc`, asc(reservaciones.clienteId)).limit(5),
      db().select({ r: reservaciones, cliente: clientes.nombreCompleto, agente: agentes.nombre }).from(reservaciones)
        .leftJoin(clientes, eq(clientes.id, reservaciones.clienteId))
        .leftJoin(agentes, eq(agentes.id, reservaciones.agenteId))
        .where(delPeriodo).orderBy(desc(reservaciones.montoTotal), asc(reservaciones.fechaEntrada), asc(reservaciones.id)).limit(3),
      ventasEnRango(deEmpresa, r.actual),
    ]);
    const ids = grupos.map((g) => g.id).filter(Boolean);
    const datosClientes = ids.length
      ? await db().select({ id: clientes.id, nombreCompleto: clientes.nombreCompleto, telefono: clientes.telefono, agente: agentes.nombre })
        .from(clientes).leftJoin(agentes, eq(agentes.id, clientes.agenteId)).where(inArray(clientes.id, ids))
      : [];
    const clienteDe = new Map(datosClientes.map((c) => [c.id, c]));
    const mejoresClientes = grupos.map((g) => {
      const c = clienteDe.get(g.id);
      return {
        id: g.id,
        nombre: c?.nombreCompleto || 'Cliente eliminado',
        telefono: c?.telefono || null,
        agente: c?.agente || null,
        reservaciones: g.reservaciones,
        ventas: aCentavos(g.ventas),
        ticketPromedio: aCentavos(g.ventas / g.reservaciones),
        ultimoViaje: g.ultimoViaje,
      };
    });
    const ventasMayores = mayores.map(({ r: v, cliente, agente }) => ({
      id: v.id,
      cliente: cliente || '—',
      destino: v.destino,
      monto: aCentavos(v.montoTotal),
      fechaEntrada: v.fechaEntrada,
      fechaSalida: v.fechaSalida,
      estatus: v.estatus,
      agente: agente || null,
      participacion: totalPeriodo ? Math.round((v.montoTotal / totalPeriodo) * 1000) / 10 : 0,
    }));

    res.json({ periodo, moneda, mejoresClientes, ventasMayores });
  } catch (err) {
    next(err);
  }
});

// GET /api/dashboard/proveedores?desde=YYYY-MM-DD&hasta=YYYY-MM-DD&moneda=MXN|USD
// Acumulado por proveedor de reservaciones activas y completadas cuyo viaje
// inicia en el rango (ambos días incluidos).
router.get('/proveedores', async (req, res, next) => {
  try {
    if (soloAdministrador(req, res)) return;
    const dia = (t) => (/^\d{4}-\d{2}-\d{2}$/.test(String(t)) ? new Date(`${t}T00:00:00Z`) : null);
    const desde = dia(req.query.desde);
    const hasta = dia(req.query.hasta);
    if (!desde || !hasta || Number.isNaN(desde.getTime()) || Number.isNaN(hasta.getTime()) || hasta < desde) {
      return res.status(400).json({ error: 'Rango de fechas inválido.' });
    }
    const empresa = req.agente.empresa;
    const moneda = monedaDe(req.query.moneda);

    // Comisión de los extras, por servicio (antes de unir, para no duplicar filas).
    const extras = db().select({ detalleId: extrasServicio.detalleId, comision: sql`sum(${extrasServicio.montoComisionable})`.as('comision_extras') })
      .from(extrasServicio).groupBy(extrasServicio.detalleId).as('extras');
    const d = detalleReservacion;
    const totalPagar = suma(d.totalReservacion);
    const filas = await db().select({
      id: d.proveedorId,
      nombre: proveedores.nombreProveedor,
      estatus: proveedores.estatus,
      reservaciones: sql`count(distinct ${d.reservacionId})`.mapWith(Number),
      servicios: cuenta(),
      totalPagar,
      // Comisión del servicio + la de sus extras comisionables.
      comision: suma(sql`${d.montoComisionable} + coalesce(${extras.comision}, 0)`),
      pagado: suma(d.pagado),
    }).from(d)
      .innerJoin(reservaciones, eq(reservaciones.id, d.reservacionId))
      .leftJoin(extras, eq(extras.detalleId, d.id))
      .leftJoin(proveedores, eq(proveedores.id, d.proveedorId))
      .where(and(eq(reservaciones.empresaId, empresa), inArray(reservaciones.estatus, ['Activa', 'Completada']),
        deMoneda(reservaciones.moneda, moneda), enRango([desde, new Date(hasta.getTime() + DIA_MS)])))
      .groupBy(d.proveedorId, proveedores.nombreProveedor, proveedores.estatus)
      .orderBy(sql`coalesce(sum(${d.totalReservacion}), 0) desc`, asc(d.proveedorId));

    const lista = filas.map((f) => ({
      id: f.id,
      nombre: f.nombre || 'Proveedor eliminado',
      estatus: f.estatus || null,
      reservaciones: f.reservaciones,
      servicios: f.servicios,
      totalPagar: aCentavos(f.totalPagar),
      comision: aCentavos(f.comision),
      pagado: aCentavos(f.pagado),
      saldo: aCentavos(f.totalPagar - f.pagado),
    }));
    const total = (campo) => aCentavos(lista.reduce((acc, p) => acc + p[campo], 0));
    res.json({
      moneda,
      proveedores: lista,
      totales: { totalPagar: total('totalPagar'), comision: total('comision'), pagado: total('pagado'), saldo: total('saldo') },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/dashboard/resumen — los tres contadores del panel lateral.
router.get('/resumen', async (req, res, next) => {
  try {
    if (bloquearSuperAdmin(req, res, 'El rol superAdmin no tiene resumen de empresa.')) return;
    const empresa = req.agente.empresa;
    const cal = calendario();
    // El Agente ve SU cartera (sus clientes asignados y las reservaciones que
    // vendió o de esos clientes, igual que Cobranza); el Administrador, la empresa.
    const esAgente = req.agente.rol === 'Agente';
    const cartera = condicionCartera(req);
    const deLaCartera = db().select({ id: reservaciones.id }).from(reservaciones)
      .where(and(eq(reservaciones.empresaId, empresa), cartera));
    const [[{ clientesRegistrados }], [{ reservacionesActivas }], porMonedaFilas] = await Promise.all([
      db().select({ clientesRegistrados: cuenta() }).from(clientes)
        .where(and(eq(clientes.empresaId, empresa), eq(clientes.estatus, 'Activo'), esAgente ? eq(clientes.agenteId, req.agente.id) : undefined)),
      db().select({ reservacionesActivas: cuenta() }).from(reservaciones)
        .where(and(eq(reservaciones.empresaId, empresa), eq(reservaciones.estatus, 'Activa'), cartera)),
      db().select({ moneda: pagos.moneda, total: suma(pagos.monto) }).from(pagos)
        .where(and(eq(pagos.empresaId, empresa), pagoAplicado, gte(pagos.fecha, cal.inicioMes(0)),
          esAgente ? inArray(pagos.reservacionId, deLaCartera) : undefined))
        .groupBy(pagos.moneda),
    ]);
    const porMoneda = Object.fromEntries(porMonedaFilas.map((p) => [p.moneda || MONEDA_PREDETERMINADA, aCentavos(p.total)]));
    // pagosDelMes en MXN (como siempre) y aparte lo cobrado en dólares.
    res.json({
      alcance: esAgente ? 'cartera' : 'empresa',
      clientesRegistrados, reservacionesActivas, pagosDelMes: porMoneda.MXN || 0, pagosDelMesUSD: porMoneda.USD || 0,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/dashboard/agente — ventas del mes del agente y su lugar en el
// ranking del mes (sin exponer las ventas de los demás).
router.get('/agente', async (req, res, next) => {
  try {
    if (bloquearSuperAdmin(req, res, 'El rol superAdmin no tiene panel de agente.')) return;
    const empresa = req.agente.empresa;
    const yo = String(req.agente.id);
    const r = rangos('mes', calendario());

    // Ventas y lugar en el ranking en pesos; lo vendido en dólares, aparte.
    const mias = eq(reservaciones.agenteId, yo);
    const [porAgente, previo, enUSD] = await Promise.all([
      ventasPorAgente(empresa, r.actual),
      ventasEnRango(and(eq(reservaciones.empresaId, empresa), mias, deMoneda(reservaciones.moneda, MONEDA_PREDETERMINADA)), r.previo),
      ventasEnRango(and(eq(reservaciones.empresaId, empresa), mias, deMoneda(reservaciones.moneda, 'USD')), r.actual),
    ]);
    const mio = porAgente.get(yo);
    const ordenados = [...porAgente.entries()].sort((a, b) => b[1].ventas - a[1].ventas);
    const lugar = mio ? ordenados.findIndex(([id]) => id === yo) + 1 : null;

    res.json({
      mesALaFecha: {
        ventas: aCentavos(mio?.ventas),
        reservaciones: mio?.reservaciones || 0,
        ventasPrevio: previo.ventas,
        ventasUSD: enUSD.ventas,
        reservacionesUSD: enUSD.reservaciones,
      },
      lugarEnElMes: lugar,
      agentesConVentas: ordenados.length,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
