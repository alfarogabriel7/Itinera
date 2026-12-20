// Copia todos los datos de MongoDB (MONGODB_URI) a Postgres (DATABASE_URL) y
// verifica que coincidan.
//
//   npm run pg:copiar                      -> copia a una base vacía
//   npm run pg:copiar -- --reemplazar      -> borra lo que haya en Postgres y copia de nuevo
//   npm run pg:copiar -- --solo-verificar  -> no copia; solo compara Mongo contra Postgres
//   npm run pg:copiar -- --sin-archivos    -> no sube logos ni comprobantes (quedan como "mongo:<id>")
//
// Archivos: los logos y comprobantes se suben al almacenamiento (Supabase Storage,
// o ALMACEN_LOCAL; ver database/pg/almacen.js) ANTES de copiar las filas, con
// rutas fijas por registro: repetir la copia los reemplaza, no los duplica.
//
// Seguridad:
//   - Mongo solo se lee, nunca se modifica.
//   - Si MONGODB_URI no es local (p. ej. Atlas = producción) se exige
//     --permitir-remoto: leer producción requiere autorización explícita.
//   - Todo se copia en UNA transacción: si cualquier registro falla, no queda
//     nada a medias. Antes de deshacer, se reportan TODOS los registros con
//     problema y por qué, para corregirlos de una vez.
//
// Los ids se conservan (ObjectId -> uuid, ver database/pg/ids.js).
import 'dotenv/config';
import mongoose from 'mongoose';
import postgres from 'postgres';
import { uuidDesdeObjectId, objectIdDesdeUuid } from '../pg/ids.js';
import { normalizarTema } from '../catalogos/temas.js';
import { asegurarBucket, subirArchivo, descargarArchivo, rutaLogo, rutaComprobante, modoAlmacen } from '../pg/almacen.js';

const args = new Set(process.argv.slice(2));
const REEMPLAZAR = args.has('--reemplazar');
const SOLO_VERIFICAR = args.has('--solo-verificar');
const SIN_ARCHIVOS = args.has('--sin-archivos');

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/agencia_viajes';
const esLocal = /^mongodb:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(MONGODB_URI);
if (!esLocal && !args.has('--permitir-remoto')) {
  console.error('MONGODB_URI no es una base local (¿producción?). Para leerla agrega --permitir-remoto.');
  process.exit(1);
}
if (!SIN_ARCHIVOS && !modoAlmacen()) {
  console.error('Falta configurar el almacenamiento de archivos (SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY en .env, o ALMACEN_LOCAL).');
  console.error('Para copiar sin logos ni comprobantes usa --sin-archivos.');
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error('Falta DATABASE_URL en .env');
  process.exit(1);
}

// Tablas en orden de dependencia (padres primero).
const TABLAS = [
  'empresas', 'agentes', 'clientes', 'prospectos', 'notas_seguimiento', 'acciones_nota', 'proveedores',
  'reservaciones', 'detalle_reservacion', 'extras_servicio', 'pendientes', 'pendientes_automaticos',
  'peticiones_reservacion', 'documentos_reservacion', 'comprobantes', 'pagos', 'pagos_proveedores',
  'bitacora', 'tokens_revocados', 'intentos_login', 'recuperaciones_password',
];

// --- Conversiones ------------------------------------------------------------
const id = (v) => (v == null ? null : uuidDesdeObjectId(String(v)));
const texto = (v) => {
  if (v == null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};
const minus = (v) => texto(v)?.toLowerCase() ?? null;
const centavos = (n) => (n == null || n === '' || Number.isNaN(Number(n)) ? null : Math.round(Number(n) * 100) / 100);
const fecha = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d : d ? new Date(d) : null);
// Día de calendario (Mongo lo guarda a medianoche UTC).
const dia = (d) => (fecha(d) ? fecha(d).toISOString().slice(0, 10) : null);
const ESTATUS_ACTIVO = (v) => (v === 'Inactivo' ? 'Baja' : v || 'Activo');

// "Quién lo hizo": {id, userId, nombre} con el id convertido.
function actor(u) {
  if (!u || typeof u !== 'object') return null;
  const salida = {};
  if (u.id) salida.id = id(u.id);
  if (u.userId != null) salida.userId = u.userId;
  if (u.nombre != null) salida.nombre = u.nombre;
  return Object.keys(salida).length ? salida : null;
}

// Valores libres (bitácora, origen de pendientes): los ids de Mongo, ya sea
// ObjectId o texto de 24 hex completo, pasan a uuid; las fechas, a texto ISO.
function valorLibre(v) {
  if (v === undefined || v === null) return null;
  if (v?._bsontype === 'ObjectId') return id(v);
  if (typeof v === 'string' && /^[0-9a-f]{24}$/i.test(v)) return id(v);
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(valorLibre);
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, valorLibre(x)]));
  return v;
}

// --- Lectura de Mongo --------------------------------------------------------
async function leerMongo() {
  await mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 10_000 });
  const db = mongoose.connection.db;
  const leer = (nombre) => db.collection(nombre).find({}).toArray();
  const [empresas, agentes, clientes, prospectos, proveedores, reservaciones, pendientes, pendientesAut,
    comprobantes, pagos, pagosProv, bitacora, tokens, intentos, recuperaciones] = await Promise.all([
    leer('empresas'), leer('agentes'), leer('clientes'), leer('prospectos'), leer('proveedors'),
    leer('reservacions'), leer('pendientes'), leer('pendienteautomaticos'),
    // Los bytes del comprobante no hacen falta aquí (fase 5: Storage).
    db.collection('comprobantes').find({}, { projection: { datos: 0 } }).toArray(),
    leer('pagos'), leer('pagosproveedores'), leer('bitacoras'), leer('tokenrevocados'),
    leer('intentoslogin'), leer('recuperacionespassword'),
  ]);
  return { nombreBase: db.databaseName, empresas, agentes, clientes, prospectos, proveedores, reservaciones, pendientes,
    pendientesAut, comprobantes, pagos, pagosProv, bitacora, tokens, intentos, recuperaciones };
}

// --- Transformación a filas de Postgres ---------------------------------------
function transformar(m, rutas = { logos: new Map(), comprobantes: new Map() }) {
  const avisos = [];
  const filas = Object.fromEntries(TABLAS.map((t) => [t, []]));
  const existe = (lista) => new Set(lista.map((d) => String(d._id)));
  const ids = {
    cliente: existe(m.clientes), prospecto: existe(m.prospectos), reservacion: existe(m.reservaciones),
    pendiente: existe(m.pendientes), comprobante: existe(m.comprobantes), agente: existe(m.agentes),
  };
  // Referencia opcional: si apunta a algo que ya no existe, se deja vacía (Mongo lo permitía).
  const opcional = (valor, conjunto, dondeQue) => {
    if (valor == null) return null;
    if (!conjunto.has(String(valor))) {
      avisos.push(`${dondeQue}: apuntaba a ${valor}, que ya no existe → se deja vacío`);
      return null;
    }
    return id(valor);
  };
  const ahora = new Date();

  for (const e of m.empresas) {
    filas.empresas.push({
      id: id(e._id), nombre_empresa: texto(e.nombreEmpresa), correo: minus(e.correo), nombre_titular: texto(e.nombreTitular),
      codigo_postal: texto(e.codigoPostal), direccion: texto(e.direccion), colonia: texto(e.colonia),
      telefono_principal: texto(e.telefonoPrincipal), telefono_secundario: texto(e.telefonoSecundario),
      rfc: texto(e.rfc)?.toUpperCase() ?? null, ciudad: texto(e.ciudad), estado: texto(e.estado),
      pais: texto(e.pais) || 'México', estatus: ESTATUS_ACTIVO(e.estatus), tema: normalizarTema(e.tema),
      // Sin archivo subido (--sin-archivos), la ruta indica que sigue en Mongo.
      logo_ruta: e.logo?.tipo ? rutas.logos.get(String(e._id)) ?? `mongo:${e._id}` : null, logo_tipo: e.logo?.tipo ?? null,
      logo_tamano: e.logo?.tamano ?? null, logo_actualizado: fecha(e.logo?.actualizado),
      autorizar_pagos_clientes: Boolean(e.configuracion?.autorizarPagosClientes),
      autorizar_pagos_proveedores: Boolean(e.configuracion?.autorizarPagosProveedores),
      created_at: fecha(e.createdAt) || ahora, updated_at: fecha(e.updatedAt) || ahora,
    });
  }

  for (const a of m.agentes) {
    filas.agentes.push({
      id: id(a._id), empresa_id: a.rol === 'superAdmin' ? null : id(a.empresa), nombre: texto(a.nombre),
      user_id: minus(a.userId), correo: minus(a.correo), rol: a.rol || 'Agente', estatus: ESTATUS_ACTIVO(a.estatus),
      porcentaje_comision: centavos(a.porcentajeComision) ?? 0, password_hash: a.password,
      password_cambiado_en: fecha(a.passwordCambiadoEn), sesion_cambio_password: texto(a.sesionCambioPassword),
      created_at: fecha(a.createdAt) || ahora, updated_at: fecha(a.updatedAt) || ahora,
    });
  }

  // Notas de seguimiento (Cliente y Prospecto) y sus acciones.
  const notasDe = (registro, columna) => {
    let notas = registro.notas;
    if (typeof notas === 'string') {
      // Formato antiguo de Cliente (texto libre): se vuelve la primera nota, como `npm run migrar`.
      const t = notas.trim().slice(0, 1000);
      notas = t ? [{ _id: new mongoose.Types.ObjectId(), texto: t, fecha: registro.createdAt, accionesNotas: [] }] : [];
    }
    (notas || []).forEach((n, orden) => {
      filas.notas_seguimiento.push({
        id: id(n._id), empresa_id: id(registro.empresa),
        cliente_id: columna === 'cliente' ? id(registro._id) : null,
        prospecto_id: columna === 'prospecto' ? id(registro._id) : null,
        texto: texto(n.texto) ?? '(sin texto)', fecha: fecha(n.fecha) || fecha(registro.createdAt) || ahora, orden,
      });
      (n.accionesNotas || []).forEach((ac, ordenAccion) => {
        const completada = ac.estatus === 'Completada';
        filas.acciones_nota.push({
          id: id(ac._id), nota_id: id(n._id), descripcion: texto(ac.descripcion) ?? '(sin descripción)',
          estatus: completada ? 'Completada' : 'En seguimiento', fecha: fecha(ac.fecha) || ahora,
          fecha_completada: completada ? fecha(ac.fechaCompletada) || fecha(ac.fecha) || ahora : null,
          migrada_a_cliente: completada ? ac.migradaACliente ?? null : null,
          migrada_a_pendiente: completada ? ac.migradaAPendiente ?? null : null,
          orden: ordenAccion,
        });
      });
    });
  };

  for (const c of m.clientes) {
    filas.clientes.push({
      id: id(c._id), empresa_id: id(c.empresa), agente_id: id(c.agente), nombre_completo: texto(c.nombreCompleto),
      tipo_documento: texto(c.tipoDocumento), numero_documento: texto(c.numeroDocumento)?.toUpperCase() ?? null,
      correo: minus(c.correo), telefono: texto(c.telefono), direccion: texto(c.direccion),
      fecha_nacimiento: dia(c.fechaNacimiento), ciudad: texto(c.ciudad), observaciones: texto(c.observaciones),
      pais: texto(c.pais) || 'México', estatus: ESTATUS_ACTIVO(c.estatus),
      created_at: fecha(c.createdAt) || ahora, updated_at: fecha(c.updatedAt) || ahora,
    });
    notasDe(c, 'cliente');
  }

  for (const p of m.prospectos) {
    filas.prospectos.push({
      id: id(p._id), empresa_id: id(p.empresa), agente_id: id(p.agente), nombre_completo: texto(p.nombreCompleto),
      correo: minus(p.correo), telefono: texto(p.telefono), direccion: texto(p.direccion),
      fecha_nacimiento: dia(p.fechaNacimiento), ciudad: texto(p.ciudad), pais: texto(p.pais) || 'México',
      estatus: p.estatus || 'prospecto', fecha_registro: fecha(p.fechaRegistro) || fecha(p.createdAt) || ahora,
      created_at: fecha(p.createdAt) || ahora, updated_at: fecha(p.updatedAt) || ahora,
    });
    notasDe(p, 'prospecto');
  }

  for (const p of m.proveedores) {
    filas.proveedores.push({
      id: id(p._id), empresa_id: id(p.empresa), nombre_proveedor: texto(p.nombreProveedor),
      telefono1: texto(p.telefono1), telefono2: texto(p.telefono2),
      numero_cuenta1: texto(p.numeroCuenta1), numero_cuenta2: texto(p.numeroCuenta2),
      porcentaje_comision: centavos(p.porcentajeComision) ?? 0, estatus: ESTATUS_ACTIVO(p.estatus),
      created_at: fecha(p.createdAt) || ahora, updated_at: fecha(p.updatedAt) || ahora,
    });
  }

  for (const r of m.reservaciones) {
    const pc = r.pagoComision || {};
    filas.reservaciones.push({
      id: id(r._id), empresa_id: id(r.empresa), cliente_id: id(r.idCliente), agente_id: id(r.agente),
      fecha_entrada: dia(r.fechaEntrada), fecha_salida: dia(r.fechaSalida), destino: texto(r.destino),
      descripcion: texto(r.descripcion), monto_total: centavos(r.montoTotal), moneda: r.moneda || 'MXN',
      notas: texto(r.notas), estatus: r.estatus || 'Activa', abonado: centavos(r.abonado) ?? 0,
      pagada_al_agente: Boolean(r.pagadalagente),
      comision_monto: centavos(pc.monto), comision_porcentaje: centavos(pc.porcentaje),
      comision_especial: pc.especial ?? null, comision_base: centavos(pc.base), comision_moneda: pc.moneda ?? null,
      comision_fecha_liquidacion: fecha(pc.fechaLiquidacion), comision_fecha: fecha(pc.fecha),
      comision_pagada_por: actor(pc.pagadoPor),
      documentos_iniciados: Array.isArray(r.documentos), version: Number(r.__v) || 0,
      created_at: fecha(r.createdAt) || ahora, updated_at: fecha(r.updatedAt) || ahora,
    });
    (r.detalleReservacion || []).forEach((d, orden) => {
      filas.detalle_reservacion.push({
        id: id(d._id), empresa_id: id(r.empresa), reservacion_id: id(r._id), proveedor_id: id(d.idProveedor),
        clave_reservacion: texto(d.claveReservacion) ?? '', monto_reservacion: centavos(d.montoReservacion),
        porcentaje_reservacion: centavos(d.porcentajeReservacion) ?? 0, monto_comisionable: centavos(d.montoComisionable) ?? 0,
        total_reservacion: centavos(d.totalReservacion), pagado: centavos(d.pagado) ?? 0, orden,
      });
      (d.extras || []).forEach((x, ordenExtra) => {
        filas.extras_servicio.push({
          id: id(x._id), detalle_id: id(d._id), descripcion: texto(x.descripcion), monto: centavos(x.monto),
          comisionable: Boolean(x.comisionable), porcentaje: centavos(x.porcentaje) ?? 0,
          monto_comisionable: centavos(x.montoComisionable) ?? 0, total: centavos(x.total), orden: ordenExtra,
        });
      });
    });
    (r.peticiones || []).forEach((p, orden) => {
      filas.peticiones_reservacion.push({
        id: id(p._id), empresa_id: id(r.empresa), reservacion_id: id(r._id), descripcion: texto(p.descripcion),
        canal: texto(p.canal), estatus: p.estatus || 'Solicitada', motivo: texto(p.motivo),
        fecha_solicitud: fecha(p.fechaSolicitud) || fecha(r.createdAt) || ahora,
        fecha_enviada: fecha(p.fechaEnviada), fecha_respuesta: fecha(p.fechaRespuesta),
        registrado_por: actor(p.registradoPor),
        pendiente_id: opcional(p.pendiente, ids.pendiente, `Petición ${p._id} de la reservación ${r._id}`), orden,
      });
    });
    (r.documentos || []).forEach((d, orden) => {
      filas.documentos_reservacion.push({
        id: id(d._id), empresa_id: id(r.empresa), reservacion_id: id(r._id), nombre: texto(d.nombre),
        estatus: d.estatus || 'Pendiente', actualizado: fecha(d.actualizado), orden,
      });
    });
  }

  for (const p of m.pendientes) {
    const o = p.origen;
    filas.pendientes.push({
      id: id(p._id), empresa_id: id(p.empresa), agente_id: id(p.agente), creado_por: actor(p.creadoPor),
      titulo: texto(p.titulo), detalle: texto(p.detalle), tipo: p.tipo || 'otro', fecha: dia(p.fecha), hora: texto(p.hora),
      prospecto_id: opcional(p.prospecto, ids.prospecto, `Pendiente ${p._id} (prospecto)`),
      cliente_id: opcional(p.cliente, ids.cliente, `Pendiente ${p._id} (cliente)`),
      reservacion_id: opcional(p.reservacion, ids.reservacion, `Pendiente ${p._id} (reservación)`),
      estatus: p.estatus || 'pendiente', completado_en: fecha(p.completadoEn), completado_por: actor(p.completadoPor),
      pospuesto: Number(p.pospuesto) || 0,
      origen: o && Object.keys(o).length ? valorLibre(o) : null,
      automatico_regla: texto(p.automatico?.regla), automatico_detalle_id: id(p.automatico?.detalleId),
      autorizacion_tipo: p.autorizacion?.tipo ?? null, autorizacion_pago_id: id(p.autorizacion?.pago),
      created_at: fecha(p.createdAt) || ahora, updated_at: fecha(p.updatedAt) || ahora,
    });
  }

  for (const p of m.pendientesAut) {
    filas.pendientes_automaticos.push({
      id: id(p._id), empresa_id: id(p.empresa), clave: p.clave, regla: p.regla, registro_id: id(p.registro),
      pendiente_id: p.pendiente && ids.pendiente.has(String(p.pendiente)) ? id(p.pendiente) : null,
      creado_en: fecha(p.creadoEn) || ahora,
    });
  }

  for (const c of m.comprobantes) {
    filas.comprobantes.push({
      // Sin archivo subido (--sin-archivos), la ruta indica que sigue en Mongo.
      id: id(c._id), empresa_id: id(c.empresa), ruta: rutas.comprobantes.get(String(c._id)) ?? `mongo:${c._id}`, nombre_archivo: texto(c.nombreArchivo) ?? 'comprobante',
      tipo: c.tipo, tamano: Number(c.tamano) || 0, subido_por: actor(c.subidoPor),
      created_at: fecha(c.createdAt) || ahora, updated_at: fecha(c.updatedAt) || ahora,
    });
  }

  const columnasPago = (p, que) => ({
    monto: centavos(p.monto), moneda: p.moneda || 'MXN', forma_pago: p.formaPago, fecha: fecha(p.fecha) || fecha(p.createdAt) || ahora,
    referencia: texto(p.referencia),
    comprobante_id: opcional(p.comprobante?.id, ids.comprobante, `${que} ${p._id} (comprobante)`),
    estatus: p.estatus || 'Aplicado', autorizado_por: actor(p.autorizadoPor), fecha_autorizacion: fecha(p.fechaAutorizacion),
    motivo_cancelacion: texto(p.motivoCancelacion), fecha_cancelacion: fecha(p.fechaCancelacion), cancelado_por: actor(p.canceladoPor),
    created_at: fecha(p.createdAt) || ahora, updated_at: fecha(p.updatedAt) || ahora,
  });
  for (const p of m.pagos) {
    filas.pagos.push({ id: id(p._id), empresa_id: id(p.empresa), agente_id: id(p.agente), reservacion_id: id(p.idReservacion), ...columnasPago(p, 'Pago') });
  }
  for (const p of m.pagosProv) {
    filas.pagos_proveedores.push({
      id: id(p._id), empresa_id: id(p.empresa), reservacion_id: id(p.idReservacion), detalle_id: id(p.idDetalle),
      proveedor_id: id(p.idProveedor), agente_id: id(p.agente), ...columnasPago(p, 'Pago a proveedor'),
    });
  }

  for (const b of [...m.bitacora].sort((x, y) => fecha(x.fecha) - fecha(y.fecha))) {
    filas.bitacora.push({
      entidad: b.entidad, entidad_id: id(b.entidadId), empresa_id: id(b.empresa), campo: b.campo ?? '',
      valor_anterior: valorLibre(b.valorAnterior), valor_nuevo: valorLibre(b.valorNuevo),
      usuario: actor(b.usuario), fecha: fecha(b.fecha) || ahora,
    });
  }

  // Registros de seguridad: solo los vigentes (los vencidos ya no sirven).
  const vigente = (x) => fecha(x.expiraEn) > ahora;
  for (const t of m.tokens.filter(vigente)) filas.tokens_revocados.push({ token: t.token, expira_en: fecha(t.expiraEn) });
  for (const i of m.intentos.filter(vigente)) filas.intentos_login.push({ clave: i.clave, intentos: Number(i.intentos) || 0, expira_en: fecha(i.expiraEn) });
  for (const r of m.recuperaciones.filter(vigente)) {
    if (!ids.agente.has(String(r.agente))) continue;
    filas.recuperaciones_password.push({
      id: id(r._id), agente_id: id(r.agente), token_hash: r.tokenHash, expira_en: fecha(r.expiraEn),
      usado_en: fecha(r.usadoEn), ip: texto(r.ip), created_at: fecha(r.createdAt) || ahora, updated_at: fecha(r.updatedAt) || ahora,
    });
  }

  return { filas, avisos };
}

// --- Archivos (logos y comprobantes) -----------------------------------------
// Bytes de un campo binario de Mongo (Binary de BSON o Buffer).
const bytes = (b) => {
  if (b == null) return null;
  if (Buffer.isBuffer(b)) return b;
  if (b._bsontype === 'Binary') return Buffer.from(b.read(0, b.length()));
  return Buffer.from(b);
};

// Recorre los archivos de Mongo uno por uno (sin cargarlos todos a memoria).
async function recorrerArchivos(m, hacer) {
  for (const e of m.empresas) {
    const datos = e.logo?.tipo ? bytes(e.logo.datos) : null;
    if (datos?.length) await hacer({ que: `logo de ${e.nombreEmpresa}`, clave: String(e._id), tipo: 'logo', ruta: rutaLogo(id(e._id), e.logo.tipo, 'copiado'), datos, mime: e.logo.tipo });
  }
  const cursor = mongoose.connection.db.collection('comprobantes').find({});
  for await (const c of cursor) {
    const datos = bytes(c.datos);
    if (datos?.length) await hacer({ que: `comprobante ${c._id}`, clave: String(c._id), tipo: 'comprobante', ruta: rutaComprobante(id(c.empresa), id(c._id), c.tipo), datos, mime: c.tipo });
  }
}

async function subirArchivos(m) {
  const rutas = { logos: new Map(), comprobantes: new Map() };
  if (SIN_ARCHIVOS) {
    console.log('Archivos: NO se suben (--sin-archivos); logos y comprobantes quedan como "mongo:<id>".');
    return rutas;
  }
  console.log(`Archivos: ${await asegurarBucket()}`);
  let n = 0;
  let bytesTotal = 0;
  await recorrerArchivos(m, async (a) => {
    await subirArchivo(a.ruta, a.datos, a.mime);
    (a.tipo === 'logo' ? rutas.logos : rutas.comprobantes).set(a.clave, a.ruta);
    n++;
    bytesTotal += a.datos.length;
  });
  console.log(`  subidos ${n} archivo(s), ${(bytesTotal / 1024 / 1024).toFixed(1)} MB`);
  return rutas;
}

// Cada archivo de Mongo debe estar en el almacenamiento, idéntico, en la ruta que guarda Postgres.
async function verificarArchivos(sql, m) {
  const fallas = [];
  const rutasPg = new Map([
    ...(await sql`select id::text, logo_ruta r from empresas where logo_tipo is not null`).map((f) => [`logo|${f.id}`, f.r]),
    ...(await sql`select id::text, ruta r from comprobantes`).map((f) => [`comprobante|${f.id}`, f.r]),
  ]);
  let revisados = 0;
  await recorrerArchivos(m, async (a) => {
    revisados++;
    const ruta = rutasPg.get(`${a.tipo}|${id(a.clave)}`);
    if (!ruta) return fallas.push(`${a.que}: no tiene registro en Postgres`);
    if (ruta.startsWith('mongo:')) return fallas.push(`${a.que}: no se subió al almacenamiento (ruta ${ruta})`);
    const guardado = await descargarArchivo(ruta);
    if (!guardado) return fallas.push(`${a.que}: no está en el almacenamiento (${ruta})`);
    if (!guardado.equals(a.datos)) fallas.push(`${a.que}: el archivo guardado no es idéntico (${guardado.length} vs ${a.datos.length} bytes)`);
  });
  console.log(`\nArchivos (${modoAlmacen() ?? 'sin almacenamiento configurado'}):`);
  console.log(`  ${fallas.length ? 'FALLA' : 'OK   '} ${revisados} logo(s) y comprobante(s) idénticos en el almacenamiento`);
  return fallas;
}

// --- Inserción ---------------------------------------------------------------
// Inserta en bloques de 500. Si un bloque falla, lo parte a la mitad una y otra
// vez hasta aislar los registros que fallan (pocas consultas aunque el bloque
// sea grande). Cada intento va en su propio SAVEPOINT, así la transacción sigue
// viva y se reportan todos los problemas de la tabla, no solo el primero.
const MAX_ERRORES = 50;

async function insertarBloque(tx, tabla, filas, errores) {
  if (errores.length >= MAX_ERRORES) return;
  try {
    await tx.savepoint((sp) => sp`insert into ${sp(tabla)} ${sp(filas)}`);
  } catch (err) {
    if (filas.length === 1) {
      const f = filas[0];
      // "Failing row contains (…)" trae la fila completa, con datos sensibles
      // (p. ej. el hash de la contraseña): en ese caso solo se muestra la regla.
      const detalle = err.detail && !err.detail.startsWith('Failing row') ? err.detail : err.message;
      // Los tokens revocados son sesiones: nunca se imprimen.
      // Se muestra el _id de Mongo: es lo que hay que buscar para corregirlo.
      const cual = f.id ? `_id ${objectIdDesdeUuid(f.id) ?? f.id}` : f.clave ? f.clave : f.token ? '(token revocado)' : `(registro de ${tabla})`;
      errores.push({ tabla, id: cual, error: detalle, regla: err.constraint_name });
      return;
    }
    const mitad = Math.ceil(filas.length / 2);
    await insertarBloque(tx, tabla, filas.slice(0, mitad), errores);
    await insertarBloque(tx, tabla, filas.slice(mitad), errores);
  }
}

async function insertar(tx, tabla, filas, errores) {
  for (let i = 0; i < filas.length; i += 500) await insertarBloque(tx, tabla, filas.slice(i, i + 500), errores);
}

// --- Verificación ------------------------------------------------------------
// Compara contra Mongo directamente (no contra las filas transformadas), para
// que un error en la transformación también se detecte.
async function verificar(sql, m) {
  const fallas = [];
  const ahora = new Date();
  const esperado = {
    empresas: m.empresas.length, agentes: m.agentes.length, clientes: m.clientes.length, prospectos: m.prospectos.length,
    proveedores: m.proveedores.length, reservaciones: m.reservaciones.length,
    detalle_reservacion: m.reservaciones.reduce((s, r) => s + (r.detalleReservacion?.length || 0), 0),
    extras_servicio: m.reservaciones.reduce((s, r) => s + (r.detalleReservacion || []).reduce((a, d) => a + (d.extras?.length || 0), 0), 0),
    peticiones_reservacion: m.reservaciones.reduce((s, r) => s + (r.peticiones?.length || 0), 0),
    documentos_reservacion: m.reservaciones.reduce((s, r) => s + (r.documentos?.length || 0), 0),
    notas_seguimiento: [...m.clientes, ...m.prospectos].reduce((s, x) => s + (Array.isArray(x.notas) ? x.notas.length : typeof x.notas === 'string' && x.notas.trim() ? 1 : 0), 0),
    acciones_nota: [...m.clientes, ...m.prospectos].reduce((s, x) => s + (Array.isArray(x.notas) ? x.notas.reduce((a, n) => a + (n.accionesNotas?.length || 0), 0) : 0), 0),
    pendientes: m.pendientes.length, pendientes_automaticos: m.pendientesAut.length, comprobantes: m.comprobantes.length,
    pagos: m.pagos.length, pagos_proveedores: m.pagosProv.length, bitacora: m.bitacora.length,
    tokens_revocados: m.tokens.filter((t) => t.expiraEn > ahora).length,
    intentos_login: m.intentos.filter((t) => t.expiraEn > ahora).length,
    recuperaciones_password: m.recuperaciones.filter((t) => t.expiraEn > ahora).length,
  };

  console.log('\nConteos (Mongo → Postgres):');
  for (const tabla of TABLAS) {
    const [{ n }] = await sql`select count(*)::int n from ${sql(tabla)}`;
    const ok = n === esperado[tabla];
    if (!ok) fallas.push(`${tabla}: Mongo ${esperado[tabla]}, Postgres ${n}`);
    console.log(`  ${ok ? 'OK   ' : 'FALLA'} ${tabla.padEnd(24)} ${String(esperado[tabla]).padStart(6)} → ${n}`);
  }

  // Sumas de dinero por agencia y moneda, al centavo.
  const c = (n) => Math.round((Number(n) || 0) * 100);
  const sumar = (lista, clave, valor) => {
    const mapa = new Map();
    for (const x of lista) {
      const k = clave(x);
      mapa.set(k, (mapa.get(k) || 0) + c(valor(x)));
    }
    return mapa;
  };
  const llave = (empresa, moneda, extra = '') => `${id(empresa)}|${moneda || 'MXN'}${extra}`;
  const detalles = m.reservaciones.flatMap((r) => (r.detalleReservacion || []).map((d) => ({ ...d, empresa: r.empresa, moneda: r.moneda })));
  const comparaciones = [
    ['Monto total de reservaciones', sumar(m.reservaciones, (r) => llave(r.empresa, r.moneda), (r) => r.montoTotal),
      sql`select empresa_id::text || '|' || moneda k, sum(round(monto_total * 100))::bigint s from reservaciones group by 1`],
    ['Abonado acumulado', sumar(m.reservaciones, (r) => llave(r.empresa, r.moneda), (r) => r.abonado),
      sql`select empresa_id::text || '|' || moneda k, sum(round(abonado * 100))::bigint s from reservaciones group by 1`],
    ['Cobros a clientes por estatus', sumar(m.pagos, (p) => llave(p.empresa, p.moneda, `|${p.estatus || 'Aplicado'}`), (p) => p.monto),
      sql`select empresa_id::text || '|' || moneda || '|' || estatus k, sum(round(monto * 100))::bigint s from pagos group by 1`],
    ['Pagos a proveedores por estatus', sumar(m.pagosProv, (p) => llave(p.empresa, p.moneda, `|${p.estatus || 'Aplicado'}`), (p) => p.monto),
      sql`select empresa_id::text || '|' || moneda || '|' || estatus k, sum(round(monto * 100))::bigint s from pagos_proveedores group by 1`],
    ['Total de servicios (costo con proveedores)', sumar(detalles, (d) => llave(d.empresa, d.moneda), (d) => d.totalReservacion),
      sql`select d.empresa_id::text || '|' || r.moneda k, sum(round(coalesce(d.total_reservacion, 0) * 100))::bigint s from detalle_reservacion d join reservaciones r on r.id = d.reservacion_id group by 1`],
    ['Pagado a proveedores (acumulado por servicio)', sumar(detalles, (d) => llave(d.empresa, d.moneda), (d) => d.pagado),
      sql`select d.empresa_id::text || '|' || r.moneda k, sum(round(d.pagado * 100))::bigint s from detalle_reservacion d join reservaciones r on r.id = d.reservacion_id group by 1`],
  ];
  console.log('\nDinero por agencia y moneda (al centavo):');
  for (const [nombre, deMongo, consulta] of comparaciones) {
    const dePg = new Map((await consulta).map((f) => [f.k, Number(f.s)]));
    const claves = new Set([...deMongo.keys(), ...dePg.keys()]);
    const distintas = [...claves].filter((k) => (deMongo.get(k) || 0) !== (dePg.get(k) || 0));
    const total = [...deMongo.values()].reduce((a, b) => a + b, 0) / 100;
    if (distintas.length) fallas.push(`${nombre}: difiere en ${distintas.join(', ')}`);
    console.log(`  ${distintas.length ? 'FALLA' : 'OK   '} ${nombre} (${claves.size} grupo(s), total ${total.toLocaleString('es-MX', { minimumFractionDigits: 2 })})`);
  }

  // Registro por registro en lo crítico: cada reservación y cada pago.
  const resPg = new Map((await sql`select id::text, monto_total, abonado, moneda, estatus, fecha_entrada::text fe, fecha_salida::text fs, cliente_id::text, agente_id::text from reservaciones`).map((r) => [r.id, r]));
  let malas = 0;
  for (const r of m.reservaciones) {
    const p = resPg.get(id(r._id));
    if (!p || c(p.monto_total) !== c(r.montoTotal) || c(p.abonado) !== c(r.abonado) || p.moneda !== (r.moneda || 'MXN')
      || p.estatus !== (r.estatus || 'Activa') || p.fe !== dia(r.fechaEntrada) || p.fs !== dia(r.fechaSalida)
      || p.cliente_id !== id(r.idCliente) || p.agente_id !== id(r.agente)) malas++;
  }
  if (malas) fallas.push(`${malas} reservación(es) con datos distintos`);
  console.log(`\n  ${malas ? 'FALLA' : 'OK   '} Reservaciones idénticas una por una (monto, abonado, moneda, estatus, fechas, cliente, agente)`);

  const pagosPg = new Map((await sql`select id::text, monto, estatus, reservacion_id::text r from pagos`).map((p) => [p.id, p]));
  malas = m.pagos.filter((p) => {
    const x = pagosPg.get(id(p._id));
    return !x || c(x.monto) !== c(p.monto) || x.estatus !== (p.estatus || 'Aplicado') || x.r !== id(p.idReservacion);
  }).length;
  if (malas) fallas.push(`${malas} pago(s) con datos distintos`);
  console.log(`  ${malas ? 'FALLA' : 'OK   '} Cobros idénticos uno por uno (monto, estatus, reservación)`);

  // Salud de los datos de origen: el acumulado debe ser la suma de los pagos
  // que cuentan. Si no cuadra, el problema ya venía de Mongo (se avisa, no se corrige aquí).
  const [{ n: abonadoDescuadrado }] = await sql`
    select count(*)::int n from reservaciones r
    where r.abonado <> coalesce((select sum(monto) from pagos p where p.reservacion_id = r.id and p.estatus = 'Aplicado'), 0)`;
  const [{ n: pagadoDescuadrado }] = await sql`
    select count(*)::int n from detalle_reservacion d
    where d.pagado <> coalesce((select sum(monto) from pagos_proveedores p where p.detalle_id = d.id and p.estatus = 'Aplicado'), 0)`;
  console.log(`\nCuadre de acumulados (ya venía así de Mongo si no cuadra):`);
  console.log(`  ${abonadoDescuadrado ? 'AVISO' : 'OK   '} abonado = suma de cobros aplicados${abonadoDescuadrado ? ` → ${abonadoDescuadrado} reservación(es) no cuadran` : ''}`);
  console.log(`  ${pagadoDescuadrado ? 'AVISO' : 'OK   '} pagado = suma de pagos a proveedor aplicados${pagadoDescuadrado ? ` → ${pagadoDescuadrado} servicio(s) no cuadran` : ''}`);

  return fallas;
}

// --- Programa ----------------------------------------------------------------
const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, max_pipeline: 1, onnotice: () => {} });
try {
  console.log(`Origen: MongoDB ${esLocal ? 'local' : 'REMOTA'}`);
  const m = await leerMongo();
  console.log(`  base "${m.nombreBase}": ${m.empresas.length} empresa(s), ${m.reservaciones.length} reservación(es), ${m.pagos.length} cobro(s)`);
  console.log(`Destino: ${process.env.DATABASE_URL.includes('supabase.com') ? 'Supabase' : 'Postgres'}`);

  if (!SOLO_VERIFICAR) {
    const [{ hay }] = await sql`select exists (select 1 from empresas) or exists (select 1 from agentes) hay`;
    if (hay && !REEMPLAZAR) {
      throw new Error('Postgres ya tiene datos. Usa --reemplazar para borrarlos y copiar de nuevo, o --solo-verificar.');
    }
    const rutas = await subirArchivos(m);
    const { filas, avisos } = transformar(m, rutas);
    const errores = [];
    let sinIntentar = [];
    const inicio = Date.now();
    await sql.begin(async (tx) => {
      if (hay) {
        await tx.unsafe(`truncate ${TABLAS.join(', ')} restart identity cascade`);
        console.log('Datos anteriores de Postgres borrados (si la copia falla, se restauran solos).');
      }
      for (const [i, tabla] of TABLAS.entries()) {
        await insertar(tx, tabla, filas[tabla], errores);
        // Las tablas siguientes dependen de esta: fallarían solo por los
        // registros que faltan, lo que esconde los problemas reales.
        if (errores.length) {
          sinIntentar = TABLAS.slice(i + 1);
          throw new Error('registros con problemas');
        }
      }
    }).catch((err) => {
      if (!errores.length) throw err;
      const tabla = errores[0].tabla;
      console.error(`\nNo se copió nada (Postgres quedó como estaba). En "${tabla}", ${errores.length >= MAX_ERRORES ? `al menos ${MAX_ERRORES}` : errores.length} registro(s) no cumplen las reglas de la base:`);
      for (const e of errores) console.error(`  - ${e.id}: ${e.error}${e.regla ? ` [${e.regla}]` : ''}`);
      if (sinIntentar.length) console.error(`No se intentaron las tablas que siguen (puede haber más problemas en ellas): ${sinIntentar.join(', ')}.`);
      console.error('Corrige esos registros en Mongo (o ajusta la conversión en este script) y vuelve a correrlo.');
      process.exitCode = 1;
    });
    if (process.exitCode) throw new Error('copia cancelada');

    const total = Object.values(filas).reduce((s, f) => s + f.length, 0);
    console.log(`\nCopiados ${total} registros en ${((Date.now() - inicio) / 1000).toFixed(1)} s.`);
    if (avisos.length) {
      console.log(`Avisos (${avisos.length}):`);
      for (const a of avisos.slice(0, 30)) console.log(`  - ${a}`);
      if (avisos.length > 30) console.log(`  … y ${avisos.length - 30} más`);
    }
  }

  const fallas = await verificar(sql, m);
  if (!SIN_ARCHIVOS) fallas.push(...await verificarArchivos(sql, m));
  if (fallas.length) {
    console.error(`\nVERIFICACIÓN CON ${fallas.length} DIFERENCIA(S):`);
    fallas.forEach((f) => console.error(`  - ${f}`));
    process.exitCode = 1;
  } else {
    console.log('\nVerificación completa: Postgres coincide con Mongo.');
  }
} catch (err) {
  if (err.message !== 'copia cancelada') console.error('\nERROR:', err.message);
  process.exitCode = 1;
} finally {
  await sql.end();
  await mongoose.disconnect();
}
