// Ciclo de vida de la reservación en Postgres. Mismas reglas que
// server/utils/estatusReservacion.js:
//   Activa      → vigente.
//   Completada  → automática: el viaje terminó, el cliente liquidó y los
//                 proveedores están pagados.
//   Cancelada   → manual, solo el Administrador.
import { sql } from 'drizzle-orm';
import { db, transaccion } from '../../database/pg/conexion.js';
import { registrarCambios } from '../../database/pg/bitacora.js';
import { hoyEnMexico } from '../utils/fechas.js';

const SISTEMA = { userId: 'sistema', nombre: 'Sistema (cierre automático)' };
const TOLERANCIA = 0.005;

// Como máximo una vez cada 10 minutos por empresa y por instancia del servidor.
const ultimaRevision = new Map();
const CADA_MS = 10 * 60 * 1000;

export async function completarTerminadas(empresa) {
  if (!empresa) return;
  const clave = String(empresa);
  const ahora = Date.now();
  if (ahora - (ultimaRevision.get(clave) || 0) < CADA_MS) return;
  ultimaRevision.set(clave, ahora);

  // fecha_salida es un día de calendario: "ya pasó" = antes de hoy (México).
  const hoy = hoyEnMexico();
  await transaccion(async (tx) => {
    const listas = await tx.execute(sql`
      update reservaciones r set estatus = 'Completada', version = version + 1
      where r.empresa_id = ${clave} and r.estatus = 'Activa' and r.fecha_salida < ${hoy}::date
        and r.abonado >= r.monto_total - ${TOLERANCIA}
        and not exists (
          select 1 from detalle_reservacion d
          where d.reservacion_id = r.id and d.total_reservacion is not null and d.pagado < d.total_reservacion - ${TOLERANCIA})
      returning r.id, r.empresa_id`);
    for (const r of listas) {
      await registrarCambios({
        entidad: 'Reservacion', entidadId: r.id, empresa: r.empresa_id,
        anterior: { estatus: 'Activa' }, nuevo: { estatus: 'Completada' }, usuario: SISTEMA,
      }, tx);
    }
  });
}

// Si a una reservación completada se le cancela un abono o un pago a proveedor,
// vuelve a tener saldo: regresa a Activa. `ejecutor`: la transacción del llamador.
export async function reactivarSiTieneSaldo(idReservacion, usuario, ejecutor = db()) {
  const filas = await ejecutor.execute(sql`
    update reservaciones set estatus = 'Activa', version = version + 1
    where id = ${String(idReservacion)} and estatus = 'Completada'
    returning id, empresa_id`);
  const [r] = filas;
  if (!r) return;
  await registrarCambios({
    entidad: 'Reservacion', entidadId: r.id, empresa: r.empresa_id,
    anterior: { estatus: 'Completada' }, nuevo: { estatus: 'Activa' }, usuario,
  }, ejecutor);
}

export const reiniciarRevision = () => ultimaRevision.clear();
