import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as esquema from './esquema.js';

// Conexión a Postgres (Supabase). Igual que la de Mongo: una sola por proceso,
// creada en la primera consulta y reutilizada entre peticiones.
//
// DATABASE_URL debe ser la del *Transaction pooler* de Supabase (puerto 6543):
// en Vercel cada instancia abre pocas conexiones y el pooler las reparte. Ese
// modo no admite sentencias preparadas, por eso prepare: false.
let cliente = null;
let instancia = null;

function crear() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Falta DATABASE_URL en el entorno (cadena del Transaction pooler de Supabase).');
  cliente = postgres(url, {
    prepare: false,
    // Sin tubería: si hay más consultas que conexiones, postgres.js manda varias
    // por la misma conexión sin esperar respuesta, y el Transaction pooler de
    // Supabase (Supavisor) se queda colgado. Con 1, las que sobran esperan turno.
    // Se comprobó: con el valor por defecto, 3 consultas simultáneas con max 2
    // nunca terminan.
    max_pipeline: 1,
    max: Number(process.env.PG_POOL || 5),
    idle_timeout: 20,     // segundos: suelta conexiones ociosas (Vercel congela instancias)
    connect_timeout: 10,
    onnotice: () => {},
  });
  // casing: las columnas se escriben en camelCase en el código (userId) y en
  // snake_case en la base (user_id).
  instancia = drizzle({ client: cliente, schema: esquema, casing: 'snake_case' });
  return instancia;
}

// Uso: const filas = await db().select().from(clientes).where(...)
export function db() {
  return instancia || crear();
}

// Todo lo que se haga con `tx` dentro de fn se guarda junto o no se guarda nada.
// Si fn lanza un error, se deshace todo y el error sigue su camino.
//   await transaccion(async (tx) => { await tx.insert(pagos)...; await tx.update(reservaciones)... });
export function transaccion(fn) {
  return db().transaction(fn);
}

// Para scripts (migraciones, pruebas): cierra la conexión y deja salir al proceso.
export async function cerrarConexion() {
  if (cliente) await cliente.end({ timeout: 5 });
  cliente = null;
  instancia = null;
}
