-- =============================================================================
-- Limpieza de registros vencidos (en Mongo lo hacían los índices TTL).
-- Las consultas ya ignoran lo vencido (expira_en > now()); esto solo evita que
-- las tablas crezcan. Corre cada 15 minutos con pg_cron (incluido en Supabase).
-- =============================================================================

create extension if not exists pg_cron with schema pg_catalog;

create or replace function f_limpiar_vencidos() returns void
  language sql
  as $$
    delete from public.tokens_revocados        where expira_en < now();
    delete from public.intentos_login          where expira_en < now();
    delete from public.recuperaciones_password where expira_en < now();
  $$;

-- Las funciones de `public` se pueden llamar por la API REST de Supabase;
-- esta solo la ejecuta el job.
revoke execute on function f_limpiar_vencidos() from public, anon, authenticated;

-- cron.schedule con el mismo nombre reemplaza el job, así que es seguro repetirlo.
select cron.schedule('rutana-limpiar-vencidos', '*/15 * * * *', 'select public.f_limpiar_vencidos()');
