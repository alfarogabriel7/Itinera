// Cartera de un Agente para Cobranza y Pago a Proveedores (equivale a
// server/utils/cartera.js): las reservaciones que él vendió y las de los
// clientes que tiene asignados. El Administrador ve toda la empresa (sin condición).
import { and, eq, or, inArray } from 'drizzle-orm';
import { db } from '../../database/pg/conexion.js';
import { reservaciones, clientes } from '../../database/pg/esquema.js';

export function condicionCartera(req) {
  if (req.agente.rol !== 'Agente') return undefined;
  const misClientes = db().select({ id: clientes.id }).from(clientes)
    .where(and(eq(clientes.empresaId, req.agente.empresa), eq(clientes.agenteId, req.agente.id)));
  return or(eq(reservaciones.agenteId, req.agente.id), inArray(reservaciones.clienteId, misClientes));
}
