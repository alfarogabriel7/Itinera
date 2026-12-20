// npm run pg:comparar [-- agentes auth ...]
//
// Compara la API de Mongo contra la de Postgres con las mismas peticiones:
//   1. Clona la base Mongo LOCAL en "rutana_comparacion" (la tuya no se toca).
//   2. Copia ese clon a Postgres (DATABASE_URL; se reemplaza lo que haya).
//   3. Levanta dos servidores: Mongo (4100) y Postgres (4101), ambos sobre el clon.
//   4. Corre los escenarios (server/pg/comparar/escenarios/*.js) en los dos y
//      compara status y cuerpo de cada respuesta, ya normalizados:
//        - ids de Mongo -> uuid (misma conversión que la copia);
//        - ids y fechas de registros creados durante la prueba -> marcadores;
//        - tokens -> '<token>'; __v se ignora.
// Al terminar borra el clon y detiene los servidores.
import 'dotenv/config';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readdirSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { uuidDesdeObjectId } from '../../../database/pg/ids.js';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const ORIGEN = 'mongodb://localhost:27017/agencia_viajes';
const CLON = 'mongodb://localhost:27017/rutana_comparacion';
const PUERTOS = { mongo: 4100, postgres: 4101 };
const soloModulos = process.argv.slice(2).filter((a) => !a.startsWith('-'));
// --volcar: guarda las dos respuestas (ya normalizadas) de cada paso que falla, para revisarlas.
const carpetaVolcado = process.argv.includes('--volcar') ? join(tmpdir(), 'rutana-comparar') : null;
if (carpetaVolcado) mkdirSync(carpetaVolcado, { recursive: true });
// Logos y comprobantes del lado Postgres: una carpeta local, nueva en cada corrida.
const ALMACEN = join(tmpdir(), 'rutana-comparar-almacen');

// --- Preparación ---------------------------------------------------------------
async function clonarMongo() {
  const conn = await mongoose.createConnection(ORIGEN, { serverSelectionTimeoutMS: 5000 }).asPromise();
  const clon = conn.useDb('rutana_comparacion');
  await clon.dropDatabase();
  for (const { name } of await conn.db.listCollections().toArray()) {
    const docs = await conn.db.collection(name).find({}).toArray();
    if (docs.length) await clon.db.collection(name).insertMany(docs);
    for (const indice of await conn.db.collection(name).indexes()) {
      if (indice.name === '_id_') continue;
      const { key, name: nombre, v, ns, ...opciones } = indice;
      await clon.db.collection(name).createIndex(key, { name: nombre, ...opciones }).catch(() => {});
    }
  }
  await conn.close();
}

async function borrarClon() {
  const conn = await mongoose.createConnection(CLON).asPromise();
  await conn.dropDatabase();
  await conn.close();
}

function correr(args, env) {
  return new Promise((ok, falla) => {
    const p = spawn(process.execPath, args, { cwd: raiz, env: { ...process.env, ...env } });
    let salida = '';
    p.stdout.on('data', (d) => { salida += d; });
    p.stderr.on('data', (d) => { salida += d; });
    p.on('exit', (codigo) => (codigo === 0 ? ok(salida) : falla(new Error(salida))));
  });
}

function levantar(nombre, env) {
  const p = spawn(process.execPath, ['server/index.js'], { cwd: raiz, env: { ...process.env, ...env } });
  let salida = '';
  p.stdout.on('data', (d) => { salida += d; });
  p.stderr.on('data', (d) => { salida += d; });
  const listo = new Promise((ok, falla) => {
    const t = setTimeout(() => falla(new Error(`El servidor ${nombre} no arrancó:\n${salida}`)), 30000);
    p.stdout.on('data', () => { if (salida.includes('escuchando')) { clearTimeout(t); ok(); } });
    p.on('exit', () => { clearTimeout(t); falla(new Error(`El servidor ${nombre} se cerró:\n${salida}`)); });
  });
  return { proceso: p, listo, salida: () => salida };
}

// --- Normalización -------------------------------------------------------------
const OBJECT_ID = /^[0-9a-f]{24}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function crearNormalizador(lado, inicio) {
  const nuevos = new Map(); // id nuevo -> marcador, en orden de aparición
  const esNuevo = (texto) => {
    if (lado === 'mongo') return OBJECT_ID.test(texto) && parseInt(texto.slice(0, 8), 16) * 1000 >= inicio - 1000;
    return UUID.test(texto) && !texto.startsWith('00000000-');
  };
  const normalizar = (valor, clave) => {
    if (Array.isArray(valor)) return valor.map((v) => normalizar(v));
    if (valor && typeof valor === 'object') {
      const salida = {};
      // __v no se compara; texto vacío o null = campo ausente (Mongo guarda '' o
      // null, Postgres null y la API lo omite).
      // Llaves en orden alfabético: los marcadores <nuevo-N> no dependen del
      // orden en que cada base arma el JSON.
      for (const k of Object.keys(valor).sort()) {
        const v = valor[k];
        if (k !== '__v' && v !== '' && v !== null) salida[k] = normalizar(v, k);
      }
      return salida;
    }
    if (typeof valor !== 'string') return valor;
    if (clave === 'token') return '<token>';
    if (esNuevo(valor)) {
      if (!nuevos.has(valor)) nuevos.set(valor, `<nuevo-${nuevos.size + 1}>`);
      return nuevos.get(valor);
    }
    if (OBJECT_ID.test(valor)) return uuidDesdeObjectId(valor);
    if (ISO.test(valor) && Date.parse(valor) >= inicio - 1000) return '<ahora>';
    return valor;
  };
  // Para pasos con diferencia esperada en los ids: los marcadores que asignen
  // se descartan, para no desfasar la numeración de los pasos siguientes.
  normalizar.aislado = (valor) => {
    const antes = new Map(nuevos);
    const salida = normalizar(valor);
    nuevos.clear();
    antes.forEach((v, k) => nuevos.set(k, v));
    return salida;
  };
  return normalizar;
}

function quitarRuta(obj, partes) {
  if (!obj || typeof obj !== 'object') return;
  const [primera, ...resto] = partes;
  const hijos = primera === '*' ? Object.values(obj) : [obj[primera]];
  if (!resto.length) {
    if (primera !== '*') delete obj[primera];
    return;
  }
  for (const h of hijos) quitarRuta(h, resto);
}

// Lista en `ruta` (p. ej. 'hoyLista') cuyo desempate no está definido ni en Mongo
// (orden de alta de pendientes creados en paralelo): dentro de cada grupo seguido
// con el mismo estatus, fecha y hora se ordena por contenido. El orden entre grupos
// (el que sí define la app) se sigue comparando. Se hace antes de normalizar, para
// que los marcadores <nuevo-N> salgan en el mismo orden.
const empate = (x) => ['estatus', 'fecha', 'hora'].map((k) => String(x?.[k] ?? '')).join('|');
const contenido = (x) => ['titulo', 'detalle', 'tipo'].map((k) => String(x?.[k] ?? '')).join('|');
function ordenarLista(obj, ruta) {
  const lista = ruta ? ruta.split('.').reduce((o, k) => o?.[k], obj) : obj; // '' = la respuesta misma
  if (!Array.isArray(lista)) return;
  let inicio = 0;
  for (let i = 1; i <= lista.length; i++) {
    if (i < lista.length && empate(lista[i]) === empate(lista[inicio])) continue;
    const grupo = lista.slice(inicio, i).sort((a, b) => (contenido(a) < contenido(b) ? -1 : contenido(a) > contenido(b) ? 1 : 0));
    lista.splice(inicio, grupo.length, ...grupo);
    inicio = i;
  }
}

// Diferencias entre dos valores ya normalizados: lista de "ruta: a ≠ b".
function diferencias(a, b, ruta = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    if (Array.isArray(a) && a.length !== b.length) return [`${ruta || '.'}: ${a.length} elementos ≠ ${b.length}`];
    const claves = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...claves].flatMap((k) => diferencias(a[k], b[k], `${ruta}.${k}`));
  }
  const corto = (v) => (v === undefined ? '(no viene)' : JSON.stringify(v)?.slice(0, 120));
  return [`${ruta || '.'}: Mongo ${corto(a)} ≠ Postgres ${corto(b)}`];
}

// --- Bitácora ------------------------------------------------------------------
// Lo que cada acción escribió en la bitácora no se ve en las respuestas: se
// compara directo en las dos bases (registros creados durante la prueba). Se
// comparan como conjunto (el orden entre registros del mismo milisegundo puede
// variar) y los ids de registros nuevos se reemplazan por '<nuevo>'.
async function compararBitacora() {
  const marca = (lado) => (v) => {
    const texto = v?._bsontype === 'ObjectId' ? String(v) : v;
    // Igual que en las respuestas: '' (Mongo) y null (Postgres) son "vacío".
    if (texto === '' || texto === undefined) return null;
    if (typeof texto !== 'string') return texto;
    if (lado === 'mongo' && OBJECT_ID.test(texto)) {
      return parseInt(texto.slice(0, 8), 16) * 1000 >= inicio - 1000 ? '<nuevo>' : uuidDesdeObjectId(texto);
    }
    if (lado === 'postgres' && UUID.test(texto) && !texto.startsWith('00000000-')) return '<nuevo>';
    return texto;
  };
  const clave = (lado, b) => {
    const m = marca(lado);
    return JSON.stringify([b.entidad, m(b.entidadId), m(b.empresa), b.campo, m(b.valorAnterior), m(b.valorNuevo), b.usuario?.userId]);
  };

  const conn = await mongoose.createConnection(CLON).asPromise();
  const deMongo = (await conn.db.collection('bitacoras').find({ fecha: { $gte: new Date(inicio) } }).toArray())
    .map((b) => clave('mongo', b));
  await conn.close();

  const { default: postgres } = await import('postgres');
  const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, max_pipeline: 1, onnotice: () => {} });
  const dePg = (await sql`select entidad, entidad_id::text, empresa_id::text, campo, valor_anterior, valor_nuevo, usuario from bitacora where fecha >= ${new Date(inicio)}`)
    .map((b) => clave('postgres', { entidad: b.entidad, entidadId: b.entidad_id, empresa: b.empresa_id, campo: b.campo,
      valorAnterior: b.valor_anterior, valorNuevo: b.valor_nuevo, usuario: b.usuario }));
  await sql.end();

  const restar = (a, b) => {
    const resto = [...b];
    return a.filter((x) => {
      const i = resto.indexOf(x);
      if (i === -1) return true;
      resto.splice(i, 1);
      return false;
    });
  };
  const soloMongo = restar(deMongo, dePg);
  const soloPg = restar(dePg, deMongo);
  console.log('\n== Bitácora escrita durante la prueba');
  if (!soloMongo.length && !soloPg.length) {
    totalOk++;
    console.log(`  OK    ${deMongo.length} registros iguales en las dos bases`);
  } else {
    totalFallas++;
    console.log(`  FALLA Mongo ${deMongo.length} registros, Postgres ${dePg.length}`);
    soloMongo.slice(0, 10).forEach((x) => console.log(`          solo en Mongo:    ${x}`));
    soloPg.slice(0, 10).forEach((x) => console.log(`          solo en Postgres: ${x}`));
  }
}

// --- Ejecución -----------------------------------------------------------------
function cliente(lado, puerto) {
  const sesiones = {};
  const ids = {}; // valores guardados por los pasos (ids nuevos de este lado)
  const id = (objectId) => (lado === 'mongo' ? objectId : uuidDesdeObjectId(objectId));
  // Un cuerpo Buffer se manda tal cual (archivos); cualquier otro, como JSON.
  const pedir = async (metodo, ruta, cuerpo, token, cabeceras = {}) => {
    const binario = Buffer.isBuffer(cuerpo);
    const r = await fetch(`http://localhost:${puerto}${ruta}`, {
      method: metodo,
      headers: {
        'Content-Type': binario ? 'application/octet-stream' : 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...cabeceras,
      },
      body: cuerpo === undefined ? undefined : binario ? cuerpo : JSON.stringify(cuerpo),
    });
    // Un archivo se compara por tipo, nombre, tamaño y huella (sha256), no byte por byte en pantalla.
    const tipo = r.headers.get('content-type') || '';
    if (r.ok && tipo && !tipo.includes('json')) {
      const datos = Buffer.from(await r.arrayBuffer());
      return {
        status: r.status,
        cuerpo: {
          archivo: {
            tipo, tamano: datos.length, sha256: createHash('sha256').update(datos).digest('hex'),
            // El nombre del logo lleva el id de la empresa (ObjectId en Mongo, uuid en Postgres).
            disposicion: r.headers.get('content-disposition')?.replace(/logo-[0-9a-f-]+/i, 'logo-<id empresa>'),
            nosniff: r.headers.get('x-content-type-options'),
          },
        },
      };
    }
    const texto = await r.text();
    let json = null;
    try { json = texto ? JSON.parse(texto) : null; } catch { json = texto; }
    return { status: r.status, cuerpo: json };
  };
  return { lado, sesiones, ids, id, pedir };
}

const inicio = Date.now();
const servidores = [];
let totalOk = 0;
let totalFallas = 0;
const esperadas = [];
try {
  console.log('Preparando: clon de Mongo local → rutana_comparacion → Postgres…');
  await clonarMongo();
  rmSync(ALMACEN, { recursive: true, force: true });
  await correr(['database/postgres/copiar-desde-mongo.js', '--reemplazar'], { MONGODB_URI: CLON, ALMACEN_LOCAL: ALMACEN });

  const mongoSrv = levantar('Mongo', { MONGODB_URI: CLON, PORT: String(PUERTOS.mongo), BASE_DATOS: 'mongo' });
  const pgSrv = levantar('Postgres', { BASE_DATOS: 'postgres', PORT: String(PUERTOS.postgres), ALMACEN_LOCAL: ALMACEN });
  servidores.push(mongoSrv, pgSrv);
  await Promise.all([mongoSrv.listo, pgSrv.listo]);

  const lados = [cliente('mongo', PUERTOS.mongo), cliente('postgres', PUERTOS.postgres)];
  const normalizadores = { mongo: crearNormalizador('mongo', inicio), postgres: crearNormalizador('postgres', inicio) };

  const carpeta = join(dirname(fileURLToPath(import.meta.url)), 'escenarios');
  const archivos = readdirSync(carpeta).filter((f) => f.endsWith('.js')).sort()
    // 01-auth siempre corre: los demás usan sus sesiones.
    .filter((f) => !soloModulos.length || f.startsWith('01-') || soloModulos.some((m) => f.includes(m)));

  for (const archivo of archivos) {
    const { default: pasos } = await import(`./escenarios/${archivo}`);
    console.log(`\n== ${archivo}`);
    for (const paso of pasos) {
      // ajusteMongo: corrige directo en el clon de Mongo un efecto de un error conocido
      // de Mongo (que Postgres no tiene), para que no contamine los pasos siguientes.
      // No pasa por la API (no escribe bitácora) y no se compara.
      if (paso.ajusteMongo) {
        const conn = await mongoose.createConnection(CLON).asPromise();
        try {
          await paso.ajusteMongo(conn.db);
        } finally {
          await conn.close();
        }
        console.log(`  ·     ${paso.nombre}`);
        continue;
      }
      // Status esperado: explícito, o el "→ 4xx" del nombre, o 200 en las consultas GET.
      paso.status ??= Number(paso.nombre.match(/→ (\d{3})/)?.[1]) || ((paso.metodo || 'GET') === 'GET' ? 200 : undefined);
      // Cada paso se ejecuta en los dos lados con sus propios ids y sesiones.
      const respuestas = [];
      for (const c of lados) {
        const ruta = typeof paso.ruta === 'function' ? paso.ruta(c) : paso.ruta;
        const cuerpo = typeof paso.cuerpo === 'function' ? paso.cuerpo(c) : paso.cuerpo;
        const token = paso.como ? c.sesiones[paso.como] : undefined;
        const r = await c.pedir(paso.metodo || 'GET', ruta, cuerpo, token, paso.cabeceras).catch((e) => {
          throw new Error(`${paso.nombre} (${c.lado}): ${e.message}`, { cause: e.cause });
        });
        if (paso.guardar) paso.guardar(c, r);
        respuestas.push(r);
      }
      // ignorar: rutas que no se comparan ('bitacora.*._id': el _id de cada elemento).
      for (const ruta of paso.ignorar || []) for (const r of respuestas) quitarRuta(r.cuerpo, ruta.split('.'));
      // ordenLibre: listas que se comparan sin importar el orden (ver ordenarLista).
      for (const ruta of paso.ordenLibre || []) for (const r of respuestas) ordenarLista(r.cuerpo, ruta);
      const [m, p] = respuestas.map((r, i) => {
        const n = normalizadores[lados[i].lado];
        return { status: r.status, cuerpo: paso.idsAislados ? n.aislado(r.cuerpo) : n(r.cuerpo) };
      });
      const difs = diferencias(m, p);
      // Status y tamaño de la respuesta: para notar si ambos lados "coinciden" fallando igual.
      const resumen = `${m.status}${Array.isArray(m.cuerpo?.datos) ? ` · ${m.cuerpo.datos.length} de ${m.cuerpo.total}` : ''}`;
      if (paso.status && m.status !== paso.status) {
        totalFallas++;
        console.log(`  FALLA ${paso.nombre}: ambos respondieron ${m.status}, se esperaba ${paso.status}${m.cuerpo?.error ? ` (${m.cuerpo.error})` : ''}`);
      } else if (!difs.length) {
        totalOk++;
        console.log(`  OK    ${paso.nombre.padEnd(58)} ${resumen}`);
      } else if (paso.diferenciaEsperada) {
        esperadas.push(`${paso.nombre}: ${paso.diferenciaEsperada}`);
        console.log(`  ≈     ${paso.nombre} (diferencia esperada: ${paso.diferenciaEsperada})`);
      } else {
        totalFallas++;
        console.log(`  FALLA ${paso.nombre}`);
        if (carpetaVolcado) {
          const archivoVolcado = join(carpetaVolcado, `falla-${totalFallas}.json`);
          writeFileSync(archivoVolcado, JSON.stringify({ paso: paso.nombre, mongo: m, postgres: p }, null, 2));
          console.log(`          (respuestas en ${archivoVolcado})`);
        }
        difs.slice(0, 8).forEach((d) => console.log(`          ${d}`));
        if (difs.length > 8) console.log(`          … y ${difs.length - 8} diferencias más`);
      }
    }
  }
  await compararBitacora();
} catch (err) {
  totalFallas++;
  console.error('\nERROR:', err.message, err.cause ? `(${err.cause.code || ''} ${err.cause.message || err.cause})` : '');
  // Si un servidor se cayó, su salida dice por qué.
  for (const [nombre, s] of [['Mongo', servidores[0]], ['Postgres', servidores[1]]]) {
    if (s) console.error(`\nSalida del servidor ${nombre}:\n${s.salida().slice(-3000)}`);
  }
} finally {
  for (const s of servidores) s.proceso.kill();
  await borrarClon().catch(() => {});
}

console.log(`\n${totalOk} iguales, ${totalFallas} diferentes${esperadas.length ? `, ${esperadas.length} con diferencia esperada` : ''}.`);
process.exitCode = totalFallas ? 1 : 0;
