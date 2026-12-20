// Pendientes automáticos en Postgres (equivale a server/utils/pendientesAutomaticos.js).
// Por ahora solo lo que usan los pagos; el generador de reglas se migra con
// el módulo de pendientes.
import { and, eq } from 'drizzle-orm';
import { db } from '../../database/pg/conexion.js';
import { reservaciones, pendientes } from '../../database/pg/esquema.js';

const SISTEMA = { userId: 'sistema', nombre: 'Rutana (automático)' };
const TOLERANCIA = 0.005;
const dinero = (n, moneda) => `$${Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${moneda || 'MXN'}`;

// Al registrar o cancelar un abono: el pendiente automático de cobro abierto de
// esa reservación refleja el saldo nuevo al momento (o se cierra si ya se liquidó).
export async function refrescarCobroAutomatico(idReservacion, ejecutor = db()) {
  const [r] = await ejecutor.select({
    id: reservaciones.id, estatus: reservaciones.estatus, montoTotal: reservaciones.montoTotal,
    abonado: reservaciones.abonado, destino: reservaciones.destino, moneda: reservaciones.moneda,
  }).from(reservaciones).where(eq(reservaciones.id, idReservacion));
  if (!r) return;
  const filtro = and(eq(pendientes.reservacionId, r.id), eq(pendientes.automaticoRegla, 'cobro'), eq(pendientes.estatus, 'pendiente'));
  const saldo = r.montoTotal - (r.abonado || 0);
  if (r.estatus !== 'Activa' || saldo <= TOLERANCIA) {
    await ejecutor.update(pendientes).set({ estatus: 'hecho', completadoEn: new Date(), completadoPor: SISTEMA, updatedAt: new Date() }).where(filtro);
  } else {
    await ejecutor.update(pendientes).set({ detalle: `Saldo de ${dinero(saldo, r.moneda)} (${r.destino}).`, updatedAt: new Date() }).where(filtro);
  }
}
