-- FleetControl — substituto mínimo do Supabase para testes em PostgreSQL puro
--
-- Uso: SOMENTE num cluster PostgreSQL local, descartável, criado só para teste
-- (initdb numa pasta temporária). Nunca rodar no Supabase: lá estes objetos já
-- existem e são gerenciados pela plataforma.
--
-- Recria apenas o que as migrations 001+ referenciam:
--   - papéis anon, authenticated, service_role;
--   - schema extensions com pgcrypto;
--   - auth.users e auth.uid() (lido de request.jwt.claims, como no Supabase);
--   - storage.buckets, storage.objects e storage.foldername().
--
-- Ordem: este arquivo, depois supabase/migrations/*.sql em ordem numérica,
-- depois os testes de database/tests/. Ex.:
--   psql -v ON_ERROR_STOP=1 -d <banco> -f database/tests/support/local-supabase-shim.sql
--
-- TRAVA: o arquivo inteiro roda numa única transação e começa por uma checagem
-- que aborta se o banco parecer um Supabase real (ou qualquer banco em que
-- auth/storage já existam sem a marca deste shim). Com a transação abortada,
-- nenhum comando seguinte é aplicado — mesmo sem ON_ERROR_STOP, mesmo num
-- editor SQL — e o commit final vira rollback. Assim auth.uid(), auth.role()
-- e storage.foldername() de um projeto real nunca são substituídas.

begin;

do $$
declare
  c_marker constant text := 'fleetcontrol-local-supabase-shim';
  v_signals text[] := '{}';
  v_role text;
  v_ext text;
begin
  -- Papéis que só existem em projetos Supabase.
  foreach v_role in array array[
    'supabase_admin', 'supabase_auth_admin', 'supabase_storage_admin',
    'supabase_realtime_admin', 'supabase_replication_admin', 'authenticator',
    'dashboard_user', 'pgbouncer'
  ] loop
    if exists (select 1 from pg_roles where rolname = v_role) then
      v_signals := v_signals || ('papel ' || v_role);
    end if;
  end loop;

  -- Extensões gerenciadas pela plataforma.
  foreach v_ext in array array['pg_graphql', 'supabase_vault', 'pgsodium', 'pg_net', 'pgjwt'] loop
    if exists (select 1 from pg_extension where extname = v_ext) then
      v_signals := v_signals || ('extensão ' || v_ext);
    end if;
  end loop;

  -- Tabelas de controle do GoTrue/Storage.
  if to_regclass('auth.schema_migrations') is not null then
    v_signals := v_signals || 'tabela auth.schema_migrations'::text;
  end if;
  if to_regclass('storage.migrations') is not null then
    v_signals := v_signals || 'tabela storage.migrations'::text;
  end if;

  -- auth/storage já existentes sem a marca deste shim: não são nossos.
  -- (consulta a pg_namespace: um cast 'auth'::regnamespace falharia quando o
  -- schema não existe.)
  if exists (
    select 1 from pg_namespace n
    where n.nspname = 'auth'
      and coalesce(obj_description(n.oid, 'pg_namespace'), '') <> c_marker
  ) then
    v_signals := v_signals || 'schema auth existente sem a marca do shim'::text;
  end if;
  if exists (
    select 1 from pg_namespace n
    where n.nspname = 'storage'
      and coalesce(obj_description(n.oid, 'pg_namespace'), '') <> c_marker
  ) then
    v_signals := v_signals || 'schema storage existente sem a marca do shim'::text;
  end if;

  if cardinality(v_signals) > 0 then
    raise exception 'local-supabase-shim ABORTADO: este banco parece um Supabase real ou já tem auth/storage próprios (%). Nada foi aplicado.',
      array_to_string(v_signals, '; ')
      using errcode = 'P0A99';
  end if;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end;
$$;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- auth
-- ---------------------------------------------------------------------------
create schema if not exists auth;
comment on schema auth is 'fleetcontrol-local-supabase-shim';
grant usage on schema auth to anon, authenticated, service_role;

create table if not exists auth.users (
  id                  uuid primary key default gen_random_uuid(),
  email               text,
  raw_user_meta_data  jsonb not null default '{}'::jsonb,
  raw_app_meta_data   jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(
    coalesce(
      nullif(current_setting('request.jwt.claim.sub', true), ''),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    ),
    ''
  )::uuid;
$$;

create or replace function auth.role()
returns text
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role';
$$;

grant execute on function auth.uid() to anon, authenticated, service_role;
grant execute on function auth.role() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- storage
-- ---------------------------------------------------------------------------
create schema if not exists storage;
comment on schema storage is 'fleetcontrol-local-supabase-shim';
grant usage on schema storage to anon, authenticated, service_role;

create table if not exists storage.buckets (
  id                  text primary key,
  name                text not null unique,
  owner               uuid,
  public              boolean not null default false,
  file_size_limit     bigint,
  allowed_mime_types  text[],
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table if not exists storage.objects (
  id          uuid primary key default gen_random_uuid(),
  bucket_id   text references storage.buckets (id),
  name        text,
  owner       uuid,
  metadata    jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;

create or replace function storage.foldername(name text)
returns text[]
language sql
immutable
as $$
  select (string_to_array(name, '/'))[1:greatest(array_length(string_to_array(name, '/'), 1) - 1, 0)];
$$;

grant execute on function storage.foldername(text) to anon, authenticated, service_role;

commit;
