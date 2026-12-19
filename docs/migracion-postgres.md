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
4. **Rutas, una por una.** Orden: auth y agentes → empresas → clientes y prospectos → proveedores → reservaciones → pagos → pendientes → reportes y comisiones. Cada ruta se compara contra la versión de Mongo con las mismas peticiones.
5. **Archivos a Storage.** Comprobantes y logos.
6. **Pruebas completas en dev**, contra el proyecto de Supabase de desarrollo.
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
- **Archivos:** logos y comprobantes quedan con `ruta = 'mongo:<_id>'`, que indica que el archivo sigue en Mongo. La fase 5 los sube a Storage.

Resultado con la base local: 1,145 registros en 5 s. Todo coincide y no hay acumulados descuadrados. Un pendiente apuntaba a un cliente borrado.

## Pendiente de confirmar

- Región: Supabase solo ofreció `us-west-2` (Oregon). Al salir a producción hay que mover las funciones de Vercel a `pdx1` (Portland) con `"regions": ["pdx1"]` en `vercel.json`, para que el servidor y la base queden cerca.
- Si el checklist de documentos de una reservación sin abrir debe seguir creándose con la lista base. Se agregó `documentos_iniciados` para conservar el comportamiento actual.
