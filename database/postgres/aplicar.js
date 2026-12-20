// Aplica los archivos NNN_*.sql de esta carpeta que falten, en orden, sobre la
// base de DATABASE_URL. Cada archivo corre en su propia transacción: si falla,
// no queda a medias y no se marca como aplicado.
//
//   npm run pg:migrar              -> aplica lo pendiente
//   npm run pg:migrar -- --estado  -> solo muestra qué falta
//
// Lo aplicado se registra en la tabla _migraciones.
import 'dotenv/config';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import postgres from 'postgres';

const carpeta = dirname(fileURLToPath(import.meta.url));
const soloEstado = process.argv.includes('--estado');

if (!process.env.DATABASE_URL) {
  console.error('Falta DATABASE_URL en .env');
  process.exit(1);
}
const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, max_pipeline: 1, onnotice: () => {} });

try {
  const [{ version }] = await sql`select split_part(version(), ',', 1) as version`;
  console.log(`Conectado: ${version}`);

  await sql`
    create table if not exists _migraciones (
      archivo     text primary key,
      aplicada_en timestamptz not null default now()
    )`;
  await sql`alter table _migraciones enable row level security`;

  const archivos = readdirSync(carpeta).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
  let aplicadas = new Set((await sql`select archivo from _migraciones`).map((r) => r.archivo));

  // 001 se aplicó a mano antes de que existiera este script.
  if (aplicadas.size === 0) {
    const [{ existe }] = await sql`select to_regclass('public.empresas') is not null existe`;
    if (existe) {
      await sql`insert into _migraciones (archivo) values ('001_esquema.sql')`;
      aplicadas = new Set(['001_esquema.sql']);
      console.log('001_esquema.sql ya estaba aplicado; se registra.');
    }
  }

  const pendientes = archivos.filter((f) => !aplicadas.has(f));
  for (const f of archivos) console.log(`  ${aplicadas.has(f) ? 'aplicada ' : 'PENDIENTE'}  ${f}`);
  if (!pendientes.length) console.log('Nada que aplicar.');

  if (!soloEstado) {
    for (const archivo of pendientes) {
      const ddl = readFileSync(join(carpeta, archivo), 'utf8');
      await sql.begin(async (tx) => {
        await tx.unsafe(ddl);
        await tx`insert into _migraciones (archivo) values (${archivo})`;
      });
      console.log(`Aplicada: ${archivo}`);
    }
  }
} catch (err) {
  console.error('ERROR:', err.message);
  process.exitCode = 1;
} finally {
  await sql.end();
}
