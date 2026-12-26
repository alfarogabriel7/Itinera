-- =============================================================================
-- Rutana — esquema de Postgres (Supabase)
-- Reemplaza los 16 modelos de Mongoose de database/models/.
-- Diseño y decisiones: docs/migracion-postgres.md
--
-- Convenciones:
--   * Tablas y columnas en snake_case; la API sigue respondiendo en camelCase
--     con `_id` (lo traduce la capa de datos), así el frontend no cambia.
--   * id uuid. Los registros que vienen de Mongo conservan su identidad:
--     ObjectId 'aabbccddeeff001122334455' -> uuid '00000000-aabb-ccdd-eeff-001122334455'.
--   * Dinero: numeric(12,2) (Mongo guardaba flotantes).
--   * Catálogos cortos: text + CHECK (más fácil de ampliar que un enum de Postgres).
--   * Toda tabla de una agencia lleva empresa_id. Las llaves foráneas compuestas
--     (empresa_id, x_id) garantizan en la propia base que, p. ej., el cliente de
--     una reservación sea de la misma agencia.
--   * "Quién lo hizo" (autorizó, canceló, registró…) se guarda como foto
--     jsonb {id, userId, nombre}: es historial y no debe cambiar si el agente
--     cambia de nombre o se elimina.
-- =============================================================================

-- Requiere Postgres 15+ (Supabase usa 15/17): `on delete set null (columna)`.
-- gen_random_uuid() ya viene en Postgres; no hace falta pgcrypto.
-- Supabase instala las extensiones en el esquema `extensions`.
create schema if not exists extensions;
create extension if not exists unaccent with schema extensions;  -- búsqueda sin acentos
create extension if not exists pg_trgm  with schema extensions;  -- índices para ILIKE '%texto%'

-- unaccent() no es IMMUTABLE y no se puede usar en índices; esta envoltura sí.
create or replace function f_unaccent(texto text) returns text
  language sql immutable parallel safe strict
  as $$ select extensions.unaccent('extensions.unaccent'::regdictionary, texto) $$;

-- updated_at automático (equivale a timestamps: true de Mongoose).
create or replace function f_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- -----------------------------------------------------------------------------
-- Empresas (agencias)
-- -----------------------------------------------------------------------------
create table empresas (
  id                          uuid primary key default gen_random_uuid(),
  nombre_empresa              text not null check (length(nombre_empresa) <= 150),
  correo                      text check (length(correo) <= 120),
  nombre_titular              text check (length(nombre_titular) <= 120),
  codigo_postal               text check (codigo_postal ~ '^\d{5}$'),
  direccion                   text,
  colonia                     text check (length(colonia) <= 100),
  telefono_principal          text not null,
  telefono_secundario         text,
  rfc                         text not null check (length(rfc) <= 13),
  ciudad                      text,
  estado                      text,   -- catálogo: database/catalogos/estados.js (se valida en el servidor)
  pais                        text not null default 'México',
  estatus                     text not null default 'Activo' check (estatus in ('Activo', 'Baja')),
  tema                        text not null,  -- catálogo: database/catalogos/temas.js
  -- Logo: el archivo vive en Supabase Storage; aquí solo sus datos.
  logo_ruta                   text,
  logo_tipo                   text,
  logo_tamano                 integer,
  logo_actualizado            timestamptz,
  autorizar_pagos_clientes    boolean not null default false,
  autorizar_pagos_proveedores boolean not null default false,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now()
);
create index empresas_busqueda on empresas
  using gin (f_unaccent(lower(nombre_empresa || ' ' || rfc || ' ' || coalesce(correo, ''))) extensions.gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- Agentes (usuarios). superAdmin no pertenece a ninguna empresa.
-- -----------------------------------------------------------------------------
create table agentes (
  id                      uuid primary key default gen_random_uuid(),
  empresa_id              uuid references empresas (id),
  nombre                  text not null check (length(nombre) <= 100),
  user_id                 text not null unique
                            check (user_id ~ '^[a-z0-9._-]{3,40}$'),
  correo                  text check (length(correo) <= 120),
  rol                     text not null default 'Agente'
                            check (rol in ('superAdmin', 'Administrador', 'Agente')),
  estatus                 text not null default 'Activo' check (estatus in ('Activo', 'Baja')),
  porcentaje_comision     numeric(5,2) not null default 0 check (porcentaje_comision between 0 and 100),
  password_hash           text not null,  -- bcrypt; la regla de contraseña se valida en el servidor
  password_cambiado_en    timestamptz,
  sesion_cambio_password  text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  check ((rol = 'superAdmin') = (empresa_id is null)),
  unique (empresa_id, id)   -- destino de las llaves compuestas
);
-- Un solo Administrador por empresa.
create unique index agentes_un_admin on agentes (empresa_id) where rol = 'Administrador';
create index agentes_empresa_estatus on agentes (empresa_id, estatus);
create index agentes_busqueda on agentes using gin (f_unaccent(lower(nombre)) extensions.gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- Clientes
-- -----------------------------------------------------------------------------
create table clientes (
  id                uuid primary key default gen_random_uuid(),
  empresa_id        uuid not null references empresas (id),
  agente_id         uuid not null,
  nombre_completo   text not null check (length(nombre_completo) <= 120),
  tipo_documento    text check (tipo_documento in ('INE', 'Pasaporte', 'Cédula')),
  numero_documento  text check (numero_documento ~ '^[A-Z0-9]{0,20}$'),
  correo            text check (length(correo) <= 120),
  telefono          text not null,
  direccion         text,
  fecha_nacimiento  date,
  ciudad            text,
  observaciones     text check (length(observaciones) <= 1000),
  pais              text not null default 'México',
  estatus           text not null default 'Activo' check (estatus in ('Activo', 'Baja')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  foreign key (empresa_id, agente_id) references agentes (empresa_id, id),
  unique (empresa_id, id)
);
create unique index clientes_correo_por_empresa on clientes (empresa_id, correo) where correo is not null;
create index clientes_empresa_agente on clientes (empresa_id, agente_id, created_at desc);
create index clientes_empresa_fecha on clientes (empresa_id, created_at desc);
create index clientes_busqueda on clientes
  using gin (f_unaccent(lower(nombre_completo || ' ' || coalesce(ciudad, '') || ' ' || coalesce(correo, '') || ' ' || coalesce(observaciones, ''))) extensions.gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- Prospectos
-- -----------------------------------------------------------------------------
create table prospectos (
  id               uuid primary key default gen_random_uuid(),
  empresa_id       uuid not null references empresas (id),
  agente_id        uuid not null,
  nombre_completo  text not null check (length(nombre_completo) <= 120),
  correo           text check (length(correo) <= 120),
  telefono         text not null,
  direccion        text,
  fecha_nacimiento date,
  ciudad           text,
  pais             text not null default 'México',
  estatus          text not null default 'prospecto' check (estatus in ('prospecto', 'cliente')),
  fecha_registro   timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  foreign key (empresa_id, agente_id) references agentes (empresa_id, id),
  unique (empresa_id, id)
);
create index prospectos_empresa_agente on prospectos (empresa_id, agente_id, estatus, created_at desc);
create index prospectos_empresa_estatus on prospectos (empresa_id, estatus, created_at desc);
create index prospectos_empresa_registro on prospectos (empresa_id, fecha_registro);
create index prospectos_busqueda on prospectos
  using gin (f_unaccent(lower(nombre_completo || ' ' || coalesce(ciudad, '') || ' ' || coalesce(correo, ''))) extensions.gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- Notas de seguimiento (antes embebidas en Cliente y Prospecto) y sus acciones
-- -----------------------------------------------------------------------------
create table notas_seguimiento (
  id           uuid primary key default gen_random_uuid(),
  empresa_id   uuid not null references empresas (id),
  cliente_id   uuid,
  prospecto_id uuid,
  texto        text not null check (length(texto) <= 1000),
  fecha        timestamptz not null default now(),
  orden        integer not null default 0,   -- conserva el orden del arreglo original
  foreign key (empresa_id, cliente_id)   references clientes (empresa_id, id)   on delete cascade,
  foreign key (empresa_id, prospecto_id) references prospectos (empresa_id, id) on delete cascade,
  check (num_nonnulls(cliente_id, prospecto_id) = 1)
);
create index notas_cliente on notas_seguimiento (cliente_id, orden) where cliente_id is not null;
create index notas_prospecto on notas_seguimiento (prospecto_id, orden) where prospecto_id is not null;

create table acciones_nota (
  id                  uuid primary key default gen_random_uuid(),
  nota_id             uuid not null references notas_seguimiento (id) on delete cascade,
  descripcion         text not null check (length(descripcion) <= 300),
  estatus             text not null default 'En seguimiento'
                        check (estatus in ('En seguimiento', 'Completada')),
  fecha               timestamptz not null default now(),
  fecha_completada    timestamptz,
  migrada_a_cliente   boolean,
  migrada_a_pendiente boolean,
  orden               integer not null default 0,
  -- Regla del hook de Mongoose, ahora garantizada por la base:
  check ((estatus = 'Completada') = (fecha_completada is not null)),
  check (estatus = 'Completada' or (migrada_a_cliente is null and migrada_a_pendiente is null))
);
create index acciones_nota_nota on acciones_nota (nota_id, orden);

-- -----------------------------------------------------------------------------
-- Proveedores
-- -----------------------------------------------------------------------------
create table proveedores (
  id                  uuid primary key default gen_random_uuid(),
  empresa_id          uuid not null references empresas (id),
  nombre_proveedor    text not null check (length(nombre_proveedor) <= 100),
  telefono1           text not null,
  telefono2           text,
  numero_cuenta1      text not null check (numero_cuenta1 ~ '^\d{1,18}$'),
  numero_cuenta2      text check (numero_cuenta2 ~ '^\d{1,18}$'),
  porcentaje_comision numeric(5,2) not null default 0 check (porcentaje_comision between 0 and 100),
  estatus             text not null default 'Activo' check (estatus in ('Activo', 'Baja')),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (empresa_id, id)
);
create index proveedores_empresa_fecha on proveedores (empresa_id, created_at desc);
create index proveedores_busqueda on proveedores using gin (f_unaccent(lower(nombre_proveedor)) extensions.gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- Reservaciones
-- -----------------------------------------------------------------------------
create table reservaciones (
  id                        uuid primary key default gen_random_uuid(),
  empresa_id                uuid not null references empresas (id),
  cliente_id                uuid not null,
  agente_id                 uuid not null,
  fecha_entrada             date not null,
  fecha_salida              date not null,
  destino                   text not null check (length(destino) <= 100),
  descripcion               text check (length(descripcion) <= 500),
  monto_total               numeric(12,2) not null check (monto_total >= 0),
  moneda                    text not null default 'MXN' check (moneda in ('MXN', 'USD')),
  notas                     text check (length(notas) <= 1000),
  estatus                   text not null default 'Activa'
                              check (estatus in ('Activa', 'Cancelada', 'Completada')),
  -- Acumulado de abonos aplicados; se actualiza en la misma transacción que el pago.
  abonado                   numeric(12,2) not null default 0,
  -- Comisión del agente (solo Administrador, comisiones.routes.js).
  pagada_al_agente          boolean not null default false,
  comision_monto            numeric(12,2),
  comision_porcentaje       numeric(5,2),
  comision_especial         boolean,
  comision_base             numeric(12,2),
  comision_moneda           text,
  comision_fecha_liquidacion timestamptz,
  comision_fecha            timestamptz,
  comision_pagada_por       jsonb,
  -- false = el checklist de documentos nunca se ha abierto (se crea con la lista base).
  documentos_iniciados      boolean not null default false,
  -- Control de concurrencia (antes optimisticConcurrency de Mongoose).
  version                   integer not null default 0,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  foreign key (empresa_id, cliente_id) references clientes (empresa_id, id),
  foreign key (empresa_id, agente_id)  references agentes (empresa_id, id),
  unique (empresa_id, id)
);
create index reservaciones_empresa_agente on reservaciones (empresa_id, agente_id, created_at desc);
create index reservaciones_empresa_comision on reservaciones (empresa_id, agente_id, pagada_al_agente);
create index reservaciones_empresa_estatus on reservaciones (empresa_id, estatus, fecha_entrada);
create index reservaciones_empresa_fecha on reservaciones (empresa_id, created_at desc);
create index reservaciones_cliente on reservaciones (cliente_id);
create index reservaciones_busqueda on reservaciones using gin (f_unaccent(lower(destino)) extensions.gin_trgm_ops);

-- Servicios de la reservación (antes detalleReservacion embebido).
create table detalle_reservacion (
  id                     uuid primary key default gen_random_uuid(),
  empresa_id             uuid not null,
  reservacion_id         uuid not null,
  proveedor_id           uuid not null,
  clave_reservacion      text not null,
  monto_reservacion      numeric(12,2) not null check (monto_reservacion >= 0),
  porcentaje_reservacion numeric(5,2) not null default 0 check (porcentaje_reservacion between 0 and 100),
  monto_comisionable     numeric(12,2) not null check (monto_comisionable >= 0),
  -- Lo que se le debe al proveedor: (monto - comisión) + extras. Lo calcula el servidor.
  total_reservacion      numeric(12,2) check (total_reservacion >= 0),
  -- Acumulado de pagos aplicados al proveedor; misma transacción que el pago.
  pagado                 numeric(12,2) not null default 0,
  orden                  integer not null default 0,
  foreign key (empresa_id, reservacion_id) references reservaciones (empresa_id, id) on delete cascade,
  foreign key (empresa_id, proveedor_id)   references proveedores (empresa_id, id),
  unique (reservacion_id, id)
);
create index detalle_reservacion_reservacion on detalle_reservacion (reservacion_id, orden);
create index detalle_reservacion_proveedor on detalle_reservacion (empresa_id, proveedor_id);

-- Extras de un servicio (máximo 3: se valida en el servidor).
create table extras_servicio (
  id                 uuid primary key default gen_random_uuid(),
  detalle_id         uuid not null references detalle_reservacion (id) on delete cascade,
  descripcion        text not null check (length(descripcion) <= 100),
  monto              numeric(12,2) not null check (monto >= 0.01),
  comisionable       boolean not null default false,
  porcentaje         numeric(5,2) not null default 0 check (porcentaje between 0 and 100),
  monto_comisionable numeric(12,2) not null default 0 check (monto_comisionable >= 0),
  total              numeric(12,2) check (total >= 0),
  orden              integer not null default 0,
  check (monto_comisionable <= monto)
);
create index extras_servicio_detalle on extras_servicio (detalle_id, orden);

-- -----------------------------------------------------------------------------
-- Pendientes ("Mi día")
-- -----------------------------------------------------------------------------
create table pendientes (
  id                     uuid primary key default gen_random_uuid(),
  empresa_id             uuid not null references empresas (id),
  agente_id              uuid not null,           -- responsable
  creado_por             jsonb,
  titulo                 text not null check (length(titulo) <= 200),
  detalle                text check (length(detalle) <= 1000),
  tipo                   text not null default 'otro',  -- catálogo: database/catalogos/tiposPendiente.js
  fecha                  date not null,
  hora                   text check (hora ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  prospecto_id           uuid,
  cliente_id             uuid,
  reservacion_id         uuid,
  estatus                text not null default 'pendiente' check (estatus in ('pendiente', 'hecho')),
  completado_en          timestamptz,
  completado_por         jsonb,
  pospuesto              integer not null default 0,
  origen                 jsonb,   -- {entidad, idRegistro, idNota, idAccion} si vino de una acción de nota
  automatico_regla       text,
  automatico_detalle_id  uuid,
  autorizacion_tipo      text check (autorizacion_tipo in ('cliente', 'proveedor')),
  autorizacion_pago_id   uuid,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  foreign key (empresa_id, agente_id)      references agentes (empresa_id, id),
  foreign key (empresa_id, prospecto_id)   references prospectos (empresa_id, id)   on delete set null (prospecto_id),
  foreign key (empresa_id, cliente_id)     references clientes (empresa_id, id)     on delete set null (cliente_id),
  foreign key (empresa_id, reservacion_id) references reservaciones (empresa_id, id) on delete set null (reservacion_id),
  unique (empresa_id, id)
);
create index pendientes_mi_dia on pendientes (empresa_id, agente_id, estatus, fecha);
create index pendientes_equipo on pendientes (empresa_id, estatus, fecha);
create index pendientes_prospecto on pendientes (prospecto_id, estatus) where prospecto_id is not null;
create index pendientes_cliente on pendientes (cliente_id, estatus) where cliente_id is not null;
create index pendientes_reservacion on pendientes (reservacion_id, estatus) where reservacion_id is not null;
create index pendientes_autorizacion on pendientes (autorizacion_pago_id) where autorizacion_pago_id is not null;
create index pendientes_automaticos_abiertos on pendientes (empresa_id, automatico_regla, estatus)
  where automatico_regla is not null;

-- Registro de pendientes automáticos generados (evita duplicados entre instancias).
create table pendientes_automaticos (
  id           uuid primary key default gen_random_uuid(),
  empresa_id   uuid not null references empresas (id),
  clave        text not null,
  regla        text not null,
  registro_id  uuid,   -- reservación, prospecto o cliente
  pendiente_id uuid references pendientes (id) on delete set null,
  creado_en    timestamptz not null default now(),
  unique (empresa_id, clave)
);
create index pendientes_automaticos_regla on pendientes_automaticos (empresa_id, regla, registro_id, creado_en desc);

-- Peticiones especiales del cliente en una reservación.
create table peticiones_reservacion (
  id              uuid primary key default gen_random_uuid(),
  empresa_id      uuid not null,
  reservacion_id  uuid not null,
  descripcion     text not null check (length(descripcion) <= 300),
  canal           text check (length(canal) <= 40),
  estatus         text not null default 'Solicitada'
                    check (estatus in ('Solicitada', 'Enviada', 'Confirmada', 'Rechazada')),
  motivo          text check (length(motivo) <= 300),
  fecha_solicitud timestamptz not null default now(),
  fecha_enviada   timestamptz,
  fecha_respuesta timestamptz,
  registrado_por  jsonb,
  pendiente_id    uuid references pendientes (id) on delete set null,
  orden           integer not null default 0,
  foreign key (empresa_id, reservacion_id) references reservaciones (empresa_id, id) on delete cascade
);
create index peticiones_reservacion_res on peticiones_reservacion (reservacion_id, orden);

-- Checklist de documentos del viaje.
create table documentos_reservacion (
  id             uuid primary key default gen_random_uuid(),
  empresa_id     uuid not null,
  reservacion_id uuid not null,
  nombre         text not null check (length(nombre) <= 80),
  estatus        text not null default 'Pendiente' check (estatus in ('Pendiente', 'Listo', 'No aplica')),
  actualizado    timestamptz,
  orden          integer not null default 0,
  foreign key (empresa_id, reservacion_id) references reservaciones (empresa_id, id) on delete cascade
);
create index documentos_reservacion_res on documentos_reservacion (reservacion_id, orden);

-- -----------------------------------------------------------------------------
-- Comprobantes (el archivo vive en Supabase Storage)
-- -----------------------------------------------------------------------------
create table comprobantes (
  id              uuid primary key default gen_random_uuid(),
  empresa_id      uuid not null references empresas (id),
  ruta            text not null,    -- ruta del archivo en el bucket privado
  nombre_archivo  text not null check (length(nombre_archivo) <= 200),
  tipo            text not null,
  tamano          integer not null,
  subido_por      jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (empresa_id, id)
);

-- -----------------------------------------------------------------------------
-- Pagos del cliente (abonos)
-- -----------------------------------------------------------------------------
create table pagos (
  id                 uuid primary key default gen_random_uuid(),
  empresa_id         uuid not null references empresas (id),
  agente_id          uuid not null,
  reservacion_id     uuid not null,
  monto              numeric(12,2) not null check (monto >= 0),
  moneda             text not null default 'MXN' check (moneda in ('MXN', 'USD')),
  forma_pago         text not null check (forma_pago in
                       ('Efectivo', 'Tarjeta de Crédito', 'Tarjeta de Débito', 'Transferencia', 'Depósito')),
  fecha              timestamptz not null default now(),
  referencia         text check (length(referencia) <= 60),
  comprobante_id     uuid,
  estatus            text not null default 'Aplicado' check (estatus in ('Aplicado', 'Pendiente', 'Cancelado')),
  autorizado_por     jsonb,
  fecha_autorizacion timestamptz,
  motivo_cancelacion text check (length(motivo_cancelacion) <= 300),
  fecha_cancelacion  timestamptz,
  cancelado_por      jsonb,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  foreign key (empresa_id, agente_id)      references agentes (empresa_id, id),
  foreign key (empresa_id, reservacion_id) references reservaciones (empresa_id, id),
  foreign key (empresa_id, comprobante_id) references comprobantes (empresa_id, id) on delete set null (comprobante_id)
);
create index pagos_reservacion on pagos (reservacion_id, estatus);
create index pagos_empresa_fecha on pagos (empresa_id, fecha desc);
create index pagos_empresa_agente on pagos (empresa_id, agente_id, fecha desc);
create index pagos_por_autorizar on pagos (empresa_id, created_at) where estatus = 'Pendiente';

-- -----------------------------------------------------------------------------
-- Pagos a proveedores (cuentas por pagar)
-- -----------------------------------------------------------------------------
create table pagos_proveedores (
  id                 uuid primary key default gen_random_uuid(),
  empresa_id         uuid not null references empresas (id),
  reservacion_id     uuid not null,
  detalle_id         uuid not null,
  proveedor_id       uuid not null,
  agente_id          uuid not null,   -- quien lo capturó
  monto              numeric(12,2) not null check (monto >= 0.01),
  moneda             text not null default 'MXN' check (moneda in ('MXN', 'USD')),
  forma_pago         text not null check (forma_pago in
                       ('Efectivo', 'Tarjeta de Crédito', 'Tarjeta de Débito', 'Transferencia', 'Depósito')),
  referencia         text check (length(referencia) <= 60),
  fecha              timestamptz not null default now(),
  comprobante_id     uuid,
  estatus            text not null default 'Aplicado' check (estatus in ('Aplicado', 'Pendiente', 'Cancelado')),
  autorizado_por     jsonb,
  fecha_autorizacion timestamptz,
  motivo_cancelacion text check (length(motivo_cancelacion) <= 300),
  fecha_cancelacion  timestamptz,
  cancelado_por      jsonb,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  foreign key (empresa_id, reservacion_id) references reservaciones (empresa_id, id),
  foreign key (reservacion_id, detalle_id) references detalle_reservacion (reservacion_id, id),
  foreign key (empresa_id, proveedor_id)   references proveedores (empresa_id, id),
  foreign key (empresa_id, agente_id)      references agentes (empresa_id, id),
  foreign key (empresa_id, comprobante_id) references comprobantes (empresa_id, id) on delete set null (comprobante_id)
);
create index pagos_proveedores_detalle on pagos_proveedores (reservacion_id, detalle_id, estatus);
create index pagos_proveedores_empresa_fecha on pagos_proveedores (empresa_id, fecha desc);
create index pagos_proveedores_proveedor on pagos_proveedores (empresa_id, proveedor_id, fecha desc);
create index pagos_proveedores_por_autorizar on pagos_proveedores (empresa_id, created_at) where estatus = 'Pendiente';

-- -----------------------------------------------------------------------------
-- Bitácora de cambios (sin llave foránea: registra entidades de cualquier tabla
-- y debe sobrevivir aunque el registro se elimine).
-- -----------------------------------------------------------------------------
create table bitacora (
  id             bigint generated always as identity primary key,
  entidad        text not null,
  entidad_id     uuid not null,
  empresa_id     uuid,
  campo          text not null,
  valor_anterior jsonb,
  valor_nuevo    jsonb,
  usuario        jsonb,
  fecha          timestamptz not null default now()
);
create index bitacora_entidad on bitacora (empresa_id, entidad, entidad_id, fecha desc);
create index bitacora_empresa_fecha on bitacora (empresa_id, fecha desc);
create index bitacora_entidad_global on bitacora (entidad, entidad_id, fecha desc);

-- -----------------------------------------------------------------------------
-- Seguridad de sesión (antes con TTL de Mongo; ahora los limpia un job de pg_cron)
-- -----------------------------------------------------------------------------
create table tokens_revocados (
  token     text primary key,   -- el JWT o 'sid:<sid>'
  expira_en timestamptz not null
);
create index tokens_revocados_expira on tokens_revocados (expira_en);

create table intentos_login (
  clave     text primary key,   -- 'usuario:<userId>|<ip>', 'ip:<ip>', 'olvide:…'
  intentos  integer not null default 0,
  expira_en timestamptz not null
);
create index intentos_login_expira on intentos_login (expira_en);

create table recuperaciones_password (
  id         uuid primary key default gen_random_uuid(),
  agente_id  uuid not null references agentes (id) on delete cascade,
  token_hash text not null unique,
  expira_en  timestamptz not null,
  usado_en   timestamptz,
  ip         text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index recuperaciones_password_agente on recuperaciones_password (agente_id, usado_en);
create index recuperaciones_password_expira on recuperaciones_password (expira_en);

-- -----------------------------------------------------------------------------
-- updated_at automático
-- -----------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['empresas', 'agentes', 'clientes', 'prospectos', 'proveedores',
                           'reservaciones', 'pendientes', 'comprobantes', 'pagos',
                           'pagos_proveedores', 'recuperaciones_password'] loop
    execute format('create trigger %I before update on %I for each row execute function f_updated_at()',
                   t || '_updated_at', t);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Supabase publica las tablas de `public` por su API REST. Rutana no la usa
-- (el servidor se conecta directo), así que se activa RLS sin políticas:
-- nadie entra por esa vía. El servidor usa un rol con BYPASSRLS.
-- -----------------------------------------------------------------------------
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;
