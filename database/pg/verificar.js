// npm run pg:verificar
// 1. Compara database/pg/esquema.js contra la base real (columnas y "obligatorio").
// 2. Hace un viaje completo dentro de una transacción que al final se deshace:
//    inserta, lee y revisa tipos (dinero como número, días como Date a
//    medianoche UTC) y el formato de la API. No deja datos en la base.
// 3. Comprueba que una transacción con error no guarde nada.
import 'dotenv/config';
import { eq, getTableColumns, is } from 'drizzle-orm';
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core';
import { toSnakeCase } from 'drizzle-orm/casing';
import { db, transaccion, cerrarConexion } from './conexion.js';
import * as t from './esquema.js';
import { documento } from './formato.js';
import { uuidDesdeObjectId, objectIdDesdeUuid, esUuid } from './ids.js';

let ok = 0, fallas = 0;
const revisar = (nombre, condicion, detalle = '') => {
  if (condicion) { ok++; console.log('  OK   ', nombre); }
  else { fallas++; console.log('  FALLA', nombre, detalle); }
};
class Deshacer extends Error {}

try {
  // --- 1. Esquema de Drizzle contra la base --------------------------------
  console.log('Esquema (esquema.js contra la base):');
  const columnasBD = await db().execute(`
    select table_name, column_name, is_nullable = 'NO' as obligatorio
    from information_schema.columns where table_schema = 'public'`);
  const porTabla = new Map();
  for (const c of columnasBD) {
    if (!porTabla.has(c.table_name)) porTabla.set(c.table_name, new Map());
    porTabla.get(c.table_name).set(c.column_name, c.obligatorio);
  }

  const tablas = Object.values(t).filter((x) => is(x, PgTable));
  for (const tabla of tablas) {
    const { name } = getTableConfig(tabla);
    const enBD = porTabla.get(name);
    if (!enBD) { revisar(name, false, '→ la tabla no existe en la base'); continue; }
    const problemas = [];
    const vistas = new Set();
    for (const [clave, col] of Object.entries(getTableColumns(tabla))) {
      const nombre = col.keyAsName ? toSnakeCase(clave) : col.name;
      vistas.add(nombre);
      if (!enBD.has(nombre)) problemas.push(`${clave} → "${nombre}" no existe`);
      else if (enBD.get(nombre) !== col.notNull) problemas.push(`${nombre}: obligatorio en ${enBD.get(nombre) ? 'base' : 'esquema.js'} y no en el otro`);
    }
    for (const nombre of enBD.keys()) if (!vistas.has(nombre)) problemas.push(`"${nombre}" está en la base pero no en esquema.js`);
    revisar(`${name} (${vistas.size} columnas)`, !problemas.length, problemas.length ? '→ ' + problemas.join('; ') : '');
  }
  const sinDefinir = [...porTabla.keys()].filter((n) => n !== '_migraciones' && !tablas.some((x) => getTableConfig(x).name === n));
  revisar('todas las tablas de la base están en esquema.js', !sinDefinir.length, '→ faltan: ' + sinDefinir.join(', '));

  // --- 2. Viaje completo (se deshace al final) -----------------------------
  console.log('\nViaje completo (dentro de una transacción que se deshace):');
  const oid = '65a1b2c3d4e5f60718293a4b';
  try {
    await transaccion(async (tx) => {
      const [empresa] = await tx.insert(t.empresas).values({
        id: uuidDesdeObjectId(oid), nombreEmpresa: 'Prueba Verificación', telefonoPrincipal: '5555555555', rfc: 'XAXX010101000', tema: 'rutana',
      }).returning();
      revisar('id de Mongo se conserva', objectIdDesdeUuid(empresa.id) === oid);

      const [agente] = await tx.insert(t.agentes).values({
        empresaId: empresa.id, nombre: 'Agente Prueba', userId: 'verificacion.prueba', rol: 'Administrador', passwordHash: 'x', porcentajeComision: 12.5,
      }).returning();
      revisar('id nuevo es uuid', esUuid(agente.id));
      revisar('porcentaje llega como número', agente.porcentajeComision === 12.5, `(llegó ${typeof agente.porcentajeComision} ${agente.porcentajeComision})`);

      const [cliente] = await tx.insert(t.clientes).values({
        empresaId: empresa.id, agenteId: agente.id, nombreCompleto: 'José Pérez', telefono: '5511', fechaNacimiento: new Date('1990-05-17T00:00:00Z'),
      }).returning();
      const [reservacion] = await tx.insert(t.reservaciones).values({
        empresaId: empresa.id, clienteId: cliente.id, agenteId: agente.id,
        fechaEntrada: new Date('2027-01-10T00:00:00Z'), fechaSalida: new Date('2027-01-15T00:00:00Z'),
        destino: 'Cancún', montoTotal: 15000.5,
      }).returning();

      revisar('dinero llega como número', reservacion.montoTotal === 15000.5, `(llegó ${typeof reservacion.montoTotal} ${reservacion.montoTotal})`);
      revisar('día de calendario = Date a medianoche UTC', reservacion.fechaEntrada instanceof Date && reservacion.fechaEntrada.toISOString() === '2027-01-10T00:00:00.000Z', `(llegó ${reservacion.fechaEntrada?.toISOString?.()})`);
      revisar('fecha de nacimiento conserva el día', cliente.fechaNacimiento.toISOString() === '1990-05-17T00:00:00.000Z');
      revisar('created_at se llena solo', reservacion.createdAt instanceof Date);

      // Pago + acumulado en la misma transacción (el patrón de la fase 3).
      await tx.insert(t.pagos).values([
        { empresaId: empresa.id, agenteId: agente.id, reservacionId: reservacion.id, monto: 0.1, formaPago: 'Efectivo' },
        { empresaId: empresa.id, agenteId: agente.id, reservacionId: reservacion.id, monto: 0.2, formaPago: 'Efectivo' },
      ]);
      const [suma] = await tx.execute(`select sum(monto)::numeric(12,2)::text s from pagos where reservacion_id = '${reservacion.id}'`);
      revisar('0.10 + 0.20 = 0.30 exacto', suma.s === '0.30', `(${suma.s})`);

      const [leido] = await tx.select().from(t.reservaciones).where(eq(t.reservaciones.id, reservacion.id));
      const api = documento(leido, { empresaId: 'empresa', clienteId: 'idCliente', agenteId: 'agente', version: false });
      revisar('formato API: _id, nombres anteriores y sin nulos',
        api._id === reservacion.id && api.idCliente === cliente.id && api.empresa === empresa.id
          && !('id' in api) && !('version' in api) && !('descripcion' in api),
        JSON.stringify(Object.keys(api)));
      revisar('JSON de fecha igual que con Mongo', JSON.parse(JSON.stringify(api)).fechaEntrada === '2027-01-10T00:00:00.000Z');

      const buscados = await tx.execute(`select id from clientes where f_unaccent(lower(nombre_completo)) like '%jose perez%' and empresa_id = '${empresa.id}'`);
      revisar('búsqueda sin acentos', buscados.length === 1);

      throw new Deshacer();
    });
  } catch (err) {
    if (!(err instanceof Deshacer)) throw err;
  }
  const [{ n }] = await db().execute(`select count(*)::int n from empresas where nombre_empresa = 'Prueba Verificación'`);
  revisar('la transacción se deshizo: no quedó nada', n === 0);

  // --- 3. Error a la mitad = no se guarda nada -----------------------------
  console.log('\nTransacción con error a la mitad:');
  try {
    await transaccion(async (tx) => {
      await tx.insert(t.tokensRevocados).values({ token: 'verificacion-rollback', expiraEn: new Date(Date.now() + 60_000) });
      await tx.insert(t.agentes).values({ nombre: 'Sin empresa', userId: 'no.valido', rol: 'Agente', passwordHash: 'x' }); // viola una regla
    });
    revisar('la base rechazó el segundo paso', false);
  } catch {
    const filas = await db().select().from(t.tokensRevocados).where(eq(t.tokensRevocados.token, 'verificacion-rollback'));
    revisar('el primer paso tampoco se guardó', filas.length === 0);
  }

  // --- Limpieza programada -------------------------------------------------
  console.log('\nLimpieza programada:');
  const job = await db().execute(`select schedule, active from cron.job where jobname = 'rutana-limpiar-vencidos'`).catch(() => []);
  revisar('job de pg_cron activo cada 15 min', job[0]?.active && job[0]?.schedule === '*/15 * * * *', '→ corre npm run pg:migrar');
} catch (err) {
  fallas++;
  console.error('ERROR:', err.message);
} finally {
  await cerrarConexion();
}

console.log(`\n${ok} OK, ${fallas} fallas`);
process.exitCode = fallas ? 1 : 0;
