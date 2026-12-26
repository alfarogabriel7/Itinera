# Migración de MongoDB a Postgres (Supabase)

Rama: `migracion-postgres` (sale de `dev`). Punto de regreso: etiqueta `antes-postgres`.
Esquema: [database/postgres/001_esquema.sql](../database/postgres/001_esquema.sql).

## Objetivo

Cambiar la base de datos sin que el usuario note diferencia: misma API, mismas
pantallas. El servidor sigue respondiendo en camelCase y con `_id`; la
traducción a tablas la hace la capa de datos.

## De colecciones a tablas

| Mongo (colección) | Postgres (tablas) |
|---|---|
| Empresa | `empresas` (el logo pasa a Supabase Storage) |
| Agente | `agentes` |
| Cliente | `clientes` + `notas_seguimiento` + `acciones_nota` |
| Prospecto | `prospectos` + `notas_seguimiento` + `acciones_nota` |
| Proveedor | `proveedores` |
| Reservacion | `reservaciones` + `detalle_reservacion` + `extras_servicio` + `peticiones_reservacion` + `documentos_reservacion` |
| Pago | `pagos` |
| PagoProveedor | `pagos_proveedores` |
| Comprobante | `comprobantes` (el archivo pasa a Supabase Storage) |
| Pendiente | `pendientes` |
| PendienteAutomatico | `pendientes_automaticos` |
| Bitacora | `bitacora` |
| TokenRevocado, IntentoLogin, RecuperacionPassword | `tokens_revocados`, `intentos_login`, `recuperaciones_password` |

En total, 16 colecciones se convierten en 21 tablas. Lo que en Mongo iba anidado en un documento ahora es una tabla hija. Por ejemplo, los servicios de una reservación están en `detalle_reservacion`.

## Decisiones

1. **IDs.** Se usa `uuid`. Los registros migrados conservan su identidad mediante una conversión fija:
   `65a1b2c3d4e5f60718293a4b` → `00000000-65a1-b2c3-d4e5-f60718293a4b`.
   Así, las referencias guardadas en la bitácora y en `pendientes.origen` se convierten igual y siguen funcionando.
2. **Dinero.** Se guarda en `numeric(12,2)`, que es exacto. Mongo usaba flotantes, y con flotantes 0.10 + 0.20 ≠ 0.30.
3. **Fechas de calendario.** `fecha_entrada`, `fecha_salida`, `fecha_nacimiento` y la fecha de los pendientes son de tipo `date`, sin hora. La API las sigue entregando como hoy (medianoche UTC), para que las pantallas no cambien.
4. **Separación entre agencias, garantizada por la base.** Toda tabla de una agencia lleva `empresa_id`. Las llaves foráneas incluyen `empresa_id`, de modo que es imposible ligar un cliente, agente, proveedor o reservación de otra agencia, aunque el código tenga un error.
5. **Transacciones.** Un pago y el acumulado que actualiza se guardan en la misma transacción: `reservaciones.abonado` para cobros y `detalle_reservacion.pagado` para pagos a proveedores. O se guardan los dos, o ninguno. Hoy, en Mongo, pueden quedar a medias.
6. **Edición simultánea.** `reservaciones.version` reemplaza al `optimisticConcurrency` de Mongoose. Si alguien guarda una edición sobre una versión vieja, recibe un 409, igual que hoy.
7. **Quién lo hizo.** Quién autorizó, canceló o registró se guarda como una foto `jsonb {id, userId, nombre}`. Es historial: no debe cambiar si el agente cambia de nombre o se elimina.
8. **Catálogos.** Los valores fijos (estatus, rol, moneda, forma de pago) se validan con `CHECK` en la base. Los catálogos que viven en `database/catalogos/` (temas, estados, tipos de pendiente) se siguen validando en el servidor, para no tener que repetirlos en la base.
9. **Búsqueda.** Ignora acentos y mayúsculas, como hoy. Usa `unaccent` y `ILIKE` con índices trigram para que siga siendo rápida.
10. **Registros que vencen.** Mongo borraba solo los tokens revocados, los intentos de login y los enlaces de recuperación (índices TTL). En Postgres se borran con un job de `pg_cron` cada 15 minutos. Las consultas ya filtran por `expira_en > now()`, así que un registro vencido nunca se toma en cuenta aunque siga en la tabla.
11. **Archivos.** Los comprobantes y logos salen de la base y van a un bucket privado de Supabase Storage. La tabla solo guarda la ruta y los datos del archivo. Esto cubre el pendiente #5.
12. **API REST de Supabase.** Todas las tablas tienen RLS activo y ninguna política, así que nadie entra por la API REST de Supabase. El servidor se conecta directo con su propio rol.
13. **Login.** Se mantiene el nuestro (JWT, `sid`, inactividad, recuperación por correo). No se usa Supabase Auth.

## Fases

1. **Esquema.** Hecho. Se validó con PGlite (Postgres en Node): carga completo y la base cumple 28 reglas, entre ellas la separación entre agencias, un solo Administrador por agencia, el correo único por agencia, el dinero exacto y la búsqueda sin acentos.
2. **Conexión y capa de datos.** Hecho. Se usa Drizzle ORM con el pooler de Supabase (ver "Piezas de la fase 2").
3. **Script de copia de datos.** Hecho (ver "Copia de datos"). La base local ya está copiada en Supabase dev y coincide por completo.
4. **Rutas, una por una.** Hecho (ver "Rutas en Postgres"). Orden: auth y agentes (hecho) → empresas y Mi agencia (hecho) → clientes y prospectos (hecho) → proveedores (hecho) → reservaciones y su ficha (hecho) → cobros al cliente, pagos a proveedores y autorizaciones (hecho) → pendientes y bitácora (hecho) → comisiones y dashboard (hecho). Ya no queda ninguna ruta respondiendo 501.
5. **Archivos a Storage.** Hecho (ver "Archivos en Storage (fase 5)"). Probado con la carpeta local (comparador) y contra Supabase Storage real: `pg:copiar --reemplazar` creó el bucket privado y subió y verificó el logo; subir, sobrescribir, descargar y borrar funcionan, y sin la llave el bucket rechaza las descargas.
6. **Pruebas completas en dev.** Hecho (dic 2026). La app local corrió con `BASE_DATOS=postgres` contra Supabase dev (base y Storage) y se probó a mano como administrador. Único hallazgo: los contadores de "Prospectos de este mes" no se refrescaban al registrar un prospecto; era un error de la pantalla que también pasaba con Mongo (corregido en `Prospectos.jsx`). Al terminar se volvió a copiar Mongo con `pg:copiar --reemplazar` para dejar Supabase dev limpio.
7. **Cambio a producción.** Se hace en una ventana corta, con un respaldo de Atlas antes de empezar. Atlas se queda encendido de 1 a 2 meses como plan B.

## Piezas de la fase 2

| Archivo | Para qué |
|---|---|
| `database/pg/conexion.js` | `db()` abre una sola conexión por proceso hacia el pooler. `transaccion(fn)` guarda todo o nada. |
| `database/pg/esquema.js` | Las tablas para Drizzle, en camelCase. La traducción a snake_case la hace la conexión. |
| `database/pg/ids.js` | Conversión entre ObjectId y uuid. `esUuid()` valida los ids de la URL. |
| `database/pg/formato.js` | Pasa una fila al formato de la API: `_id`, nombres anteriores de las llaves, sin nulos. |
| `database/postgres/aplicar.js` | `npm run pg:migrar` aplica los `NNN_*.sql` pendientes y los registra en `_migraciones`. |
| `database/postgres/002_limpieza.sql` | Job de pg_cron que borra lo vencido cada 15 minutos. |
| `database/pg/verificar.js` | `npm run pg:verificar` compara `esquema.js` contra la base y prueba tipos, formato, transacciones y el job. No deja datos. |

Cambios al esquema: se agrega un archivo `003_...sql`, se actualiza `esquema.js` y se corren `npm run pg:migrar` y después `npm run pg:verificar`. Nunca se edita un `.sql` que ya se aplicó.

## Copia de datos (fase 3)

`database/postgres/copiar-desde-mongo.js`:

| Comando | Qué hace |
|---|---|
| `npm run pg:copiar` | Copia todo a un Postgres vacío y luego verifica. |
| `npm run pg:copiar -- --reemplazar` | Borra lo que haya en Postgres y copia de nuevo. |
| `npm run pg:copiar -- --solo-verificar` | No copia nada; solo compara Mongo contra Postgres. |

- **Mongo solo se lee.** Si `MONGODB_URI` no es local (por ejemplo, Atlas), el script exige `--permitir-remoto`. Leer producción requiere autorización explícita.
- **Todo o nada.** La copia completa, incluido el borrado de `--reemplazar`, va en una sola transacción. Si un registro falla o el proceso se interrumpe, Postgres queda como estaba. Ambos casos se probaron.
- **Errores.** Reporta cada registro que no cumple las reglas de la base, con su `_id` de Mongo y la regla que rompe, para poder corregirlo. Se detiene en la primera tabla con problemas, porque las siguientes fallarían solo por los registros que faltan. Nunca muestra datos sensibles: ni el hash de la contraseña ni los tokens.
- **Verificación**, contra Mongo directamente:
  - conteos de las 21 tablas, incluidos los subdocumentos;
  - sumas de dinero por agencia y moneda, al centavo;
  - cada reservación y cada cobro, uno por uno;
  - cuadre de los acumulados (`abonado` y `pagado`) contra sus pagos.
- **Datos antiguos:** convierte los formatos viejos que documenta `npm run migrar`: estatus "Inactivo", notas como texto, registros sin moneda y temas viejos. Las referencias opcionales a registros borrados se dejan vacías y se avisan; Mongo las permitía.
- **IDs dentro de textos libres:** en la bitácora y en `pendientes.origen`, los ids de Mongo (ObjectId o texto de 24 hex) pasan a uuid.
- **Archivos:** los logos y comprobantes se suben al almacenamiento antes de copiar las filas, con una ruta fija por registro (repetir la copia los reemplaza, no los duplica). La verificación descarga cada uno y lo compara byte por byte contra Mongo. Con `--sin-archivos` no se suben y quedan con `ruta = 'mongo:<_id>'` (la API responde que no hay archivo).

## Rutas en Postgres (fase 4)

- **Selección de base.** Con `BASE_DATOS=postgres`, el servidor usa las rutas de `server/pg/rutas/`. Las rutas que aún no están en `server/pg/rutas.js` responden **501**: nunca se mezcla una base con la otra. Sin esa variable, todo sigue igual, con Mongo.
- **Estructura:**
  - `server/pg/auth.js`: `requireAuth` y `revokeToken`. El JWT se comparte con la versión de Mongo.
  - `server/pg/tenant.js`: condiciones por empresa y agente, búsqueda sin acentos (escapando `%` y `_`) y paginación con el mismo formato de siempre.
  - `database/pg/modelos/*.js`: validación con los mensajes de Mongoose y formato de la API.
  - `database/pg/bitacora.js`: misma interfaz de bitácora. Acepta `tx`, para que el registro de bitácora quede en la misma transacción que el cambio.
- **Mejoras respecto a Mongo:**
  - Cada alta, edición o baja se guarda junto con su bitácora en una sola transacción.
  - Restablecer la contraseña marca el enlace como usado y cambia la contraseña en una sola transacción.
  - Convertir un prospecto (crear el cliente, copiarle el seguimiento, cerrar las acciones del prospecto y ligar sus pendientes) va en una sola transacción y bloquea la fila: si algo falla no queda un cliente a medias, y dos clics simultáneos no crean dos clientes.
  - Reservaciones: la edición usa concurrencia optimista con la columna `version` (como `optimisticConcurrency` de Mongoose). Si alguien registró un movimiento mientras otro editaba, la edición responde 409 en vez de pisar los acumulados. Los cobros y los pagos a proveedores suben `version` igual que antes subían `__v`.
  - Reservaciones: los servicios conservan su id al editarse (los pagos a proveedores apuntan a él); se actualizan, se agregan o se borran, y sus extras se reemplazan. Alta, edición y cancelación van en una transacción junto con su bitácora.
  - **Diferencia intencional:** una petición del cliente que no pasa la validación (más de 300 caracteres) ya no deja un pendiente huérfano. Mongo creaba el pendiente "Enviar al proveedor" antes de validar y, aunque respondía 400, el pendiente se quedaba en "Mi día". En Postgres se valida primero y todo va en una transacción.
  - Pendientes: el generador de pendientes automáticos (`server/pg/pendientesAutomaticos.js`) tiene las mismas 7 reglas. "Reclamar" la revisión de cada 10 minutos y la del día es un `insert ... on conflict` sobre la llave única (empresa, clave), así que dos instancias no generan dos veces. Alta, edición, hecho, posponer, eliminar y reasignar van en una transacción con su bitácora.
  - **Diferencia intencional:** un servicio que solo tiene pagos al proveedor *cancelados* ya no se puede quitar de la reservación (409). Mongo lo permitía y dejaba esos pagos apuntando a un servicio inexistente; en Postgres la llave foránea lo impide.
  - El cierre automático de reservaciones terminadas y liquidadas (`server/pg/estatusReservacion.js`) es una sola sentencia `update ... returning` dentro de una transacción con su bitácora.
  - Pagos a proveedores: igual que los cobros. Registrar un pago sube `detalle_reservacion.pagado` y cancelarlo lo resta, cada uno en una sola transacción con su bitácora.
  - Cobros al cliente: registrar un abono (subir `abonado` + guardar el pago + bitácora) y cancelarlo (marcarlo + restar `abonado` + reactivar la reservación si estaba completada + bitácora) van cada uno en una sola transacción. En Mongo, si guardar el pago fallaba, se "compensaba" restando a mano.
  - Un abono por autorizar se guarda junto con su seguimiento para los Administradores; en Mongo, si el seguimiento fallaba, el abono quedaba sin aviso. Autorizar o rechazar bloquea la fila del pago (`for update`), así que dos clics simultáneos no lo aplican dos veces.
  - Comisiones: el `pagoComision` de Mongo son las columnas `comision_*` de `reservaciones` (la API lo sigue entregando como objeto). Marcar cada reservación como pagada (solo si sigue sin pagar) va en una transacción con su bitácora; revertir bloquea la fila (`for update`), limpia las columnas y registra el evento en la misma transacción.
  - Las notas de seguimiento ahora están en sus propias tablas (`notas_seguimiento` y `acciones_nota`); la API las sigue entregando anidadas, igual que antes.
- **Errores de Postgres → HTTP** (`respuestaErrorPg`):
  - único repetido → 409, con el mismo mensaje que el error 11000 de Mongo;
  - llave foránea → 400;
  - CHECK o NOT NULL → 400;
  - uuid mal formado → 400.

### Comparación Mongo vs Postgres: `npm run pg:comparar [-- módulo]`

`server/pg/comparar/comparar.js` funciona así:

1. Clona el Mongo local en `rutana_comparacion`. `agencia_viajes` no se toca.
2. Copia ese clon a Postgres.
3. Levanta los dos servidores (4100 con Mongo y 4101 con Postgres).
4. Corre los escenarios de `server/pg/comparar/escenarios/` en ambos y compara status y cuerpo de cada respuesta.

Para que la comparación sea justa, normaliza lo que siempre difiere: ids de Mongo convertidos a uuid, ids y fechas de lo creado durante la prueba, y tokens. Cada paso declara el status que espera; así, si ambos lados fallan igual (por ejemplo, un 401 en todo), no pasa por "igual". Se comprobó que detecta diferencias plantando un error a propósito.

- **Texto vacío.** Un campo con texto vacío se trata igual que un campo ausente: Mongo guarda `''` y Postgres guarda `null`. Para la pantalla es lo mismo.
- **Bitácora.** Al final, la comparación revisa la bitácora escrita durante la prueba en las dos bases. Compara los registros como conjunto y reemplaza los ids nuevos por `<nuevo>`.

| Módulo | Pasos | Resultado |
|---|---|---|
| auth | 21 | iguales |
| agentes | 48 | iguales |
| empresas (incluye logo) | 48 | iguales, salvo 1 diferencia esperada |
| Mi agencia (incluye logo) | 30 | iguales |
| clientes | 66 | iguales, salvo 6 diferencias esperadas |
| prospectos | 47 | iguales, salvo 4 diferencias esperadas |
| proveedores | 41 | iguales, salvo 6 diferencias esperadas |
| reservaciones | 70 | iguales, salvo 7 diferencias esperadas |
| ficha de reservación | 44 | iguales, salvo 1 diferencia esperada |
| cobros al cliente (incluye comprobantes) | 84 | iguales, salvo 3 diferencias esperadas |
| pagos a proveedores (incluye comprobantes) | 85 | iguales, salvo 2 diferencias esperadas |
| autorizaciones | 45 | iguales |
| pendientes / Mi día (incluye el generador) | 67 | iguales, salvo 1 diferencia esperada |
| consulta de bitácora | 16 | iguales |
| comisiones | 50 | iguales |
| dashboard (tablero, clientes, proveedores, resumen, panel del agente) | 46 | iguales |
| bitácora escrita (165 registros) | — | iguales |

**Total: 776 iguales y 31 diferencias esperadas:**

- 30 son mensajes de validación: Mongoose da algunos en inglés y ahora salen en español. El status (400) es el mismo.
- 1 es de ids: si el formulario manda una nota con el `_id` de una nota de **otro** cliente, Mongoose reutiliza ese id y quedan ids duplicados entre registros. En Postgres el id es llave primaria, así que la nota recibe uno nuevo. Las notas propias conservan sus ids igual que antes.

Además se revisó directo en la base que, al convertir un prospecto, sus pendientes quedan ligados al cliente nuevo (la ruta de pendientes aún no está migrada, así que la API no lo muestra). Igual con los cobros: un abono por autorizar crea el seguimiento para el Administrador, rechazarlo lo cierra, y `abonado` cuadra con la suma de los cobros aplicados en todas las reservaciones. Lo mismo con los pagos a proveedores: su seguimiento de autorización se crea y se cierra, y `pagado` cuadra con los pagos aplicados de cada servicio. Tras la bandeja de Autorizaciones, cada seguimiento abierto corresponde a un pago que sigue por autorizar, y los autorizados o rechazados quedan cerrados.

Otros detalles de la comparación:

- `null` se trata igual que un campo ausente (Mongo devuelve `fechaNacimiento: null` en algún cliente; Postgres lo omite). En la bitácora, `''` y `null` también cuentan como "vacío".
- Los marcadores `<nuevo-N>` se asignan recorriendo las llaves en orden alfabético, para que no dependan del orden en que cada base arma el JSON.
- Un paso con `idsAislados` descarta los marcadores que asigne, para no desfasar la numeración de los pasos siguientes.
- Un paso con `ignorar: ['ruta.*.campo']` no compara esos campos. Se usa para el `_id` de la bitácora en la ficha: en Mongo es un ObjectId y en Postgres un número consecutivo.
- Un paso con `ordenLibre: ['hoyLista']` reordena por contenido esa lista, pero solo dentro de los empates (mismo estatus, fecha y hora); el orden entre grupos se sigue comparando. Se usa en "Mi día": los pendientes que el generador crea hoy empatan, y su desempate (orden de alta, con las reglas corriendo en paralelo) no está definido ni en Mongo.
- Un paso con `ajusteMongo` corrige directo en el clon de Mongo el efecto de un error conocido de Mongo, para que no contamine los pasos siguientes. No pasa por la API ni se compara. Hoy hay uno: el pendiente huérfano de la petición demasiado larga. Si ese pendiente ya no aparece, el paso falla y avisa.
- **Archivos.** Del lado Postgres, el comparador usa una carpeta local nueva en cada corrida (`%TEMP%\rutana-comparar-almacen`, vía `ALMACEN_LOCAL`); la copia sube ahí el logo de Mongo. Un paso puede mandar un `Buffer` como cuerpo (con `cabeceras`, p. ej. `X-Nombre-Archivo`). Las respuestas que son archivo se comparan por tipo, tamaño, huella sha256 y cabeceras (`Content-Disposition`, `nosniff`); el id de la empresa en el nombre del logo se normaliza. Los archivos de prueba están en `server/pg/comparar/archivos.js`.
- `npm run pg:comparar -- --volcar` guarda las dos respuestas de cada paso que falla en `%TEMP%\rutana-comparar\`.
- Si un servidor no responde, el error dice en qué paso y de qué lado, y muestra la salida de los dos servidores.

### Conexión: sin tubería (`max_pipeline: 1`)

Con el Transaction pooler de Supabase (puerto 6543), postgres.js **se cuelga** cuando hay más consultas simultáneas que conexiones: por defecto manda varias por la misma conexión sin esperar respuesta (tubería), y Supavisor no lo soporta. Se reprodujo sin nada de la app: con `max: 2`, tres consultas a la vez nunca terminan; por el puerto 5432 sí. Lo destapó la ficha, que hace 6 consultas en paralelo con un pool de 5.

Con `max_pipeline: 1` (en `database/pg/conexion.js` y en los scripts), las consultas que sobran esperan turno y todo responde. Sin este ajuste, producción se habría colgado en cuanto hubiera varias peticiones a la vez.

### `jsonb` propio en el esquema

El `jsonb` de Drizzle, con postgres.js, vuelve a hacer `JSON.parse` de un valor que el driver ya entregó convertido. Un texto que parece número o booleano se leía mal: el teléfono `"4771234567"` de la bitácora salía como el número `4771234567`, y `"true"` como `true`. En la base el dato estaba bien; el error era solo al leer. Lo destapó la consulta de bitácora. `database/pg/esquema.js` define su propio `jsonb`, que escribe con `JSON.stringify` y lee tal cual.

### Rarezas de Mongo que se conservan a propósito

Por ahora no se corrigen, para no mezclar cambios de comportamiento con el cambio de base. Se corrigen después de la migración:

- En "Mi agencia", **borrar un campo no queda en la bitácora**: el valor nuevo ausente no se considera cambio.
- La bitácora de clientes y prospectos compara contra lo que llega en el body **sin normalizar** (por ejemplo, `' León '` contra `'León'`, o la fecha como texto contra la fecha guardada). Puede registrar como cambio algo que no cambió.
- El formulario de seguimiento no reenvía `migradaAPendiente`, así que esa marca se pierde al guardar las notas de un cliente o prospecto.
- Las notas y acciones de seguimiento siguen fuera de la bitácora (solo se registran los campos simples).

Resultado con la base local: 1,145 registros en 5 s. Todo coincide y no hay acumulados descuadrados. Un pendiente apuntaba a un cliente borrado.

## Archivos en Storage (fase 5)

- **Dónde viven.** Un bucket **privado** de Supabase Storage (`SUPABASE_BUCKET`, por defecto `archivos`). Rutas: `<empresa>/logo/<nombre>.<ext>` y `<empresa>/comprobantes/<id>.<ext>`. El navegador nunca baja del bucket: la API revisa permisos (los mismos de antes) y entrega el archivo con `nosniff` y `no-store`.
- **Código.** `database/pg/almacen.js` habla con la API REST de Storage con `fetch` (sin dependencias nuevas) usando `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`, que solo existen en el servidor. Con `ALMACEN_LOCAL=<carpeta>` usa una carpeta en su lugar (comparador y pruebas). Sin ninguno de los dos, las rutas de archivos responden 503 y la copia se niega a correr (salvo `--sin-archivos`).
- **Orden de cada cambio.** Subir el archivo nuevo, con nombre nuevo → transacción (fila + bitácora; la fila del pago o de la empresa se bloquea con `for update`) → borrar el archivo anterior. Si la transacción falla, se borra el nuevo; si borrar el anterior falla, solo queda un archivo sin uso, nunca un registro apuntando a un archivo que no existe. Borrar una empresa vacía también borra su logo.
- **Bucket.** `npm run pg:copiar` lo crea si no existe (privado, 5 MB por archivo, solo PDF/JPG/PNG/WEBP) y se niega a usarlo si es público.
- **Probado** con la carpeta local: 776 pasos iguales a Mongo (logos de Empresas y Mi agencia, comprobantes de cobros y de pagos a proveedores: subir, ver, reemplazar, quitar, permisos, tipos inválidos, tamaños), el logo de 752 KB copiado de Mongo llega idéntico (misma huella sha256), y al final la carpeta tiene exactamente los archivos que referencia Postgres (los reemplazados y borrados no dejan huérfanos).
- **Pendiente:** correr `npm run pg:copiar -- --reemplazar` con las llaves de Supabase en `.env` para crear el bucket, subir los archivos y verificar contra Storage real. Mientras, la base de Supabase dev tiene rutas de la carpeta local del comparador.

## Pendiente de confirmar

- Región: Supabase solo ofreció `us-west-2` (Oregon). Al salir a producción hay que mover las funciones de Vercel a `pdx1` (Portland) con `"regions": ["pdx1"]` en `vercel.json`, para que el servidor y la base queden cerca.
- Si el checklist de documentos de una reservación sin abrir debe seguir creándose con la lista base. Se agregó `documentos_iniciados` para conservar el comportamiento actual.
