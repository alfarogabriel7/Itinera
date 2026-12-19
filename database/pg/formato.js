// Convierte filas de Postgres a la forma que la API entregaba con Mongo, para
// que el frontend no cambie:
//   - `id` pasa a `_id`;
//   - las llaves foráneas recuperan su nombre anterior (empresaId -> empresa,
//     clienteId -> idCliente…), según el mapa de cada entidad;
//   - las columnas en null se omiten, como los campos ausentes en Mongo
//     (el frontend a veces distingue "no existe" de "vacío").
// La forma exacta de cada entidad (objetos anidados, populate) la arma su
// ruta; esto solo resuelve lo común.

export function documento(fila, renombres = {}, { conNulos = false } = {}) {
  if (fila == null) return fila;
  const salida = {};
  for (const [clave, valor] of Object.entries(fila)) {
    if (valor === null && !conNulos) continue;
    const destino = clave === 'id' ? '_id' : renombres[clave] ?? clave;
    if (destino === false) continue; // false = no se expone
    salida[destino] = valor;
  }
  return salida;
}

export const documentos = (filas, renombres, opciones) => filas.map((f) => documento(f, renombres, opciones));

// Solo las columnas cuyo valor cambia respecto a la fila actual (como Mongoose,
// que no guarda ni mueve updatedAt si nada cambió). Fechas por su valor.
export function soloCambios(columnas, actual) {
  const igual = (a, b) => (a instanceof Date || b instanceof Date
    ? (a == null ? null : new Date(a).getTime()) === (b == null ? null : new Date(b).getTime())
    : (a ?? null) === (b ?? null));
  return Object.fromEntries(Object.entries(columnas).filter(([k, v]) => !igual(v, actual[k])));
}

// Arma un subobjeto a partir de columnas con prefijo, o undefined si todas
// están vacías. Ej.: comisionMonto, comisionFecha… -> pagoComision { monto, fecha… }
export function agrupar(fila, prefijo, nombres) {
  const obj = {};
  let alguno = false;
  for (const [columna, campo] of Object.entries(nombres)) {
    const valor = fila[prefijo + columna];
    if (valor != null) {
      obj[campo] = valor;
      alguno = true;
    }
  }
  return alguno ? obj : undefined;
}
