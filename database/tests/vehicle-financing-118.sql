-- FleetControl — teste comportamental da migration 118 (prontidão comercial do
-- módulo de financiamentos): papéis padrão, datas de pagamento/estorno (P4) e
-- "vencida" pela data de São Paulo (P5).
-- Rodar SOMENTE em PostgreSQL local e isolado, com as migrations aplicadas
-- (database/tests/support/local-supabase-shim.sql + 001..118), como
-- superusuário e a partir da raiz do repositório:
--   psql -v ON_ERROR_STOP=1 -f database/tests/vehicle-financing-118.sql
-- O arquivo reaplica a própria 118 dentro da transação (\ir) para conferir o
-- complemento dos papéis Financeiro existentes e que reaplicar não muda nada.
-- Tudo roda numa transação desfeita no fim; nenhum dado permanece.

begin;

create temp table _t (seq serial, name text not null, ok boolean not null, detail text);
grant all on _t to public;
grant all on sequence _t_seq_seq to public;

create function pg_temp.expect(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into pg_temp._t (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
$$;

create function pg_temp.expect_error(p_name text, p_sql text, p_errcode text default null, p_message text default null)
returns void language plpgsql as $$
begin
  begin
    execute p_sql;
    perform pg_temp.expect(p_name, false, 'não falhou');
  exception when others then
    perform pg_temp.expect(p_name,
      (p_errcode is null or sqlstate = p_errcode) and (p_message is null or sqlerrm like p_message),
      sqlstate || ': ' || sqlerrm);
  end;
end;
$$;

create function pg_temp.act_as(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

create function pg_temp.act_as_owner() returns void language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
end;
$$;

-- Data civil de São Paulo (a mesma regra da 118 e do app).
create function pg_temp.sp_today() returns date language sql as $$
  select (timezone('America/Sao_Paulo', now()))::date;
$$;

create function pg_temp.fin_codes(p_role uuid) returns text language sql as $$
  select coalesce(string_agg(p.code, ',' order by p.code), '')
  from public.role_permissions rp join public.permissions p on p.id = rp.permission_id
  where rp.role_id = p_role and p.code like 'financiamentos:%';
$$;

create function pg_temp.role_id(p_company uuid, p_name text) returns uuid language sql as $$
  select id from public.roles where company_id = p_company and name = p_name and deleted_at is null;
$$;

create temp table _ids (k text primary key, id uuid);
grant all on _ids to public;

-- ---------------------------------------------------------------------------
-- Empresas:
--   N — nova, papéis da 118;
--   L — existente, Financeiro personalizado: só delete do módulo (da 115) e
--       vehicles:create, sem read/create/update;
--   M — existente, exatamente como a 115 deixou: Financeiro com as 4
--       permissões do módulo + as padrão; um papel personalizado
--       "Financeiro Sênior" com delete (não pode ser tocado).
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_user_meta_data) values
  ('e1180000-0000-4000-8000-000000000001', 'sa@vf118.test',  '{"full_name": "Super Admin N"}'),
  ('e1180000-0000-4000-8000-000000000002', 'adm@vf118.test', '{"full_name": "Administrador N"}'),
  ('e1180000-0000-4000-8000-000000000003', 'fin@vf118.test', '{"full_name": "Financeiro N"}'),
  ('e1180000-0000-4000-8000-000000000004', 'con@vf118.test', '{"full_name": "Consulta N"}'),
  ('e1180000-0000-4000-8000-000000000005', 'ope@vf118.test', '{"full_name": "Operacional N"}'),
  ('e1180000-0000-4000-8000-000000000006', 'finl@vf118.test', '{"full_name": "Financeiro L"}'),
  ('e1180000-0000-4000-8000-000000000011', 'sam@vf118.test',  '{"full_name": "Super Admin M"}'),
  ('e1180000-0000-4000-8000-000000000012', 'admm@vf118.test', '{"full_name": "Administrador M"}'),
  ('e1180000-0000-4000-8000-000000000013', 'finm@vf118.test', '{"full_name": "Financeiro M"}'),
  ('e1180000-0000-4000-8000-000000000014', 'conm@vf118.test', '{"full_name": "Consulta M"}');

insert into public.companies (id, legal_name, tax_id, slug, email) values
  ('e118c000-0000-4000-8000-00000000000a', 'Empresa 118 Nova',    'VF118-N', 'vf118-nova',    'n@vf118.test'),
  ('e118c000-0000-4000-8000-00000000000b', 'Empresa 118 Legada',  'VF118-L', 'vf118-legada',  'l@vf118.test'),
  ('e118c000-0000-4000-8000-00000000000c', 'Empresa 118 da 115',  'VF118-M', 'vf118-da-115',  'm@vf118.test');

-- Estado "anterior à 118" na M (o que a 115 fez nas empresas existentes):
-- Financeiro com as 4 do módulo; papel personalizado com delete.
insert into public.role_permissions (role_id, permission_id, company_id)
select pg_temp.role_id('e118c000-0000-4000-8000-00000000000c', 'Financeiro'), p.id, 'e118c000-0000-4000-8000-00000000000c'
from public.permissions p where p.code like 'financiamentos:%'
on conflict do nothing;
insert into public.roles (id, company_id, name)
values ('e118d000-0000-4000-8000-000000000002', 'e118c000-0000-4000-8000-00000000000c', 'Financeiro Sênior');
insert into public.role_permissions (role_id, permission_id, company_id)
select 'e118d000-0000-4000-8000-000000000002', p.id, 'e118c000-0000-4000-8000-00000000000c'
from public.permissions p where p.code in ('financiamentos:read', 'financiamentos:delete', 'financeiro:read');

-- Estado "anterior à 118" na L: Financeiro com delete (veio da 115) e
-- vehicles:create (personalização), sem read/create/update.
delete from public.role_permissions rp
using public.permissions p
where rp.permission_id = p.id
  and rp.role_id = pg_temp.role_id('e118c000-0000-4000-8000-00000000000b', 'Financeiro')
  and p.code like 'financiamentos:%';
insert into public.role_permissions (role_id, permission_id, company_id)
select pg_temp.role_id('e118c000-0000-4000-8000-00000000000b', 'Financeiro'), p.id, 'e118c000-0000-4000-8000-00000000000b'
from public.permissions p where p.code in ('financiamentos:delete', 'vehicles:create')
on conflict do nothing;

-- Papel Financeiro excluído (deleted_at) na L, com delete e financeiro:read:
-- não recebe nada; perde só o delete (não volta se o papel for restaurado).
insert into public.roles (id, company_id, name, deleted_at)
values ('e118d000-0000-4000-8000-000000000001', 'e118c000-0000-4000-8000-00000000000b', 'Financeiro', now());
insert into public.role_permissions (role_id, permission_id, company_id)
select 'e118d000-0000-4000-8000-000000000001', p.id, 'e118c000-0000-4000-8000-00000000000b'
from public.permissions p where p.code in ('financiamentos:delete', 'financeiro:read');

-- Fotografia "antes": permissões de fora do módulo dos papéis Financeiro e
-- todas as permissões dos demais papéis.
create temp table _fin_roles as
  select id from public.roles where name = 'Financeiro';
create temp table _nonfin_before as
  select rp.role_id, p.code from public.role_permissions rp join public.permissions p on p.id = rp.permission_id
  where rp.role_id in (select id from _fin_roles) and p.code not like 'financiamentos:%';
create temp table _others_before as
  select rp.role_id, rp.permission_id from public.role_permissions rp
  where rp.role_id not in (select id from _fin_roles);
grant select on _fin_roles, _nonfin_before, _others_before to public;

-- Reaplica a 118 duas vezes (complemento + reaplicação sem efeito).
\ir ../../supabase/migrations/118_vehicle_financing_commercial_readiness.sql
create temp table _after_first as select count(*) as n from public.role_permissions;
grant select on _after_first to public;
\ir ../../supabase/migrations/118_vehicle_financing_commercial_readiness.sql

-- ---------------------------------------------------------------------------
-- 1. Papéis
-- ---------------------------------------------------------------------------

select pg_temp.expect('1.1 empresa nova: Financeiro nasce com read, create e update, sem delete',
  pg_temp.fin_codes(pg_temp.role_id('e118c000-0000-4000-8000-00000000000a', 'Financeiro'))
    = 'financiamentos:create,financiamentos:read,financiamentos:update',
  pg_temp.fin_codes(pg_temp.role_id('e118c000-0000-4000-8000-00000000000a', 'Financeiro')));

select pg_temp.expect('1.2 empresa nova: Super Admin e Administrador com as 4; Consulta só read; Operacional e Cadastro nada',
  pg_temp.fin_codes(pg_temp.role_id('e118c000-0000-4000-8000-00000000000a', 'Super Admin'))
    = 'financiamentos:create,financiamentos:delete,financiamentos:read,financiamentos:update'
  and pg_temp.fin_codes(pg_temp.role_id('e118c000-0000-4000-8000-00000000000a', 'Administrador'))
    = 'financiamentos:create,financiamentos:delete,financiamentos:read,financiamentos:update'
  and pg_temp.fin_codes(pg_temp.role_id('e118c000-0000-4000-8000-00000000000a', 'Consulta')) = 'financiamentos:read'
  and pg_temp.fin_codes(pg_temp.role_id('e118c000-0000-4000-8000-00000000000a', 'Operacional')) = ''
  and pg_temp.fin_codes(pg_temp.role_id('e118c000-0000-4000-8000-00000000000a', 'Cadastro')) = '');

select pg_temp.expect('1.3 Financeiro existente personalizado (L): fica com read, create e update; perde delete; mantém vehicles:create',
  pg_temp.fin_codes(pg_temp.role_id('e118c000-0000-4000-8000-00000000000b', 'Financeiro'))
    = 'financiamentos:create,financiamentos:read,financiamentos:update'
  and exists (
    select 1 from public.role_permissions rp join public.permissions p on p.id = rp.permission_id
    where rp.role_id = pg_temp.role_id('e118c000-0000-4000-8000-00000000000b', 'Financeiro') and p.code = 'vehicles:create'),
  pg_temp.fin_codes(pg_temp.role_id('e118c000-0000-4000-8000-00000000000b', 'Financeiro')));

select pg_temp.expect('1.4 Financeiro existente como a 115 deixou (M): perde só delete',
  pg_temp.fin_codes(pg_temp.role_id('e118c000-0000-4000-8000-00000000000c', 'Financeiro'))
    = 'financiamentos:create,financiamentos:read,financiamentos:update',
  pg_temp.fin_codes(pg_temp.role_id('e118c000-0000-4000-8000-00000000000c', 'Financeiro')));

select pg_temp.expect('1.5 permissões de fora do módulo dos papéis Financeiro ficam idênticas',
  not exists (
    (select role_id, code from _nonfin_before)
    except
    (select rp.role_id, p.code from public.role_permissions rp join public.permissions p on p.id = rp.permission_id
     where rp.role_id in (select id from _fin_roles) and p.code not like 'financiamentos:%'))
  and not exists (
    (select rp.role_id, p.code from public.role_permissions rp join public.permissions p on p.id = rp.permission_id
     where rp.role_id in (select id from _fin_roles) and p.code not like 'financiamentos:%')
    except
    (select role_id, code from _nonfin_before))
  and (select count(*) from _nonfin_before) > 0);

select pg_temp.expect('1.6 papel Financeiro excluído: perde delete, não recebe nada, mantém financeiro:read',
  pg_temp.fin_codes('e118d000-0000-4000-8000-000000000001') = ''
  and exists (select 1 from public.role_permissions rp join public.permissions p on p.id = rp.permission_id
              where rp.role_id = 'e118d000-0000-4000-8000-000000000001' and p.code = 'financeiro:read'));

select pg_temp.expect('1.7 nenhum papel chamado Financeiro, em nenhuma empresa, tem financiamentos:delete',
  not exists (select 1 from public.role_permissions rp join public.permissions p on p.id = rp.permission_id
              join public.roles r on r.id = rp.role_id
              where r.name = 'Financeiro' and p.code = 'financiamentos:delete'));

select pg_temp.expect('1.8 demais papéis (inclusive o personalizado com delete) não mudam',
  not exists ((select role_id, permission_id from _others_before)
              except (select role_id, permission_id from public.role_permissions where role_id not in (select id from _fin_roles)))
  and not exists ((select role_id, permission_id from public.role_permissions where role_id not in (select id from _fin_roles))
              except (select role_id, permission_id from _others_before))
  and pg_temp.fin_codes('e118d000-0000-4000-8000-000000000002') = 'financiamentos:delete,financiamentos:read');

select pg_temp.expect('1.9 empresas existentes (L e M): Super Admin e Administrador com as 4; Consulta só read',
  (select bool_and(
     pg_temp.fin_codes(pg_temp.role_id(c, 'Super Admin')) = 'financiamentos:create,financiamentos:delete,financiamentos:read,financiamentos:update'
     and pg_temp.fin_codes(pg_temp.role_id(c, 'Administrador')) = 'financiamentos:create,financiamentos:delete,financiamentos:read,financiamentos:update'
     and pg_temp.fin_codes(pg_temp.role_id(c, 'Consulta')) = 'financiamentos:read')
   from unnest(array['e118c000-0000-4000-8000-00000000000b', 'e118c000-0000-4000-8000-00000000000c']::uuid[]) c));

select pg_temp.expect('1.10 Consulta continua somente leitura nas três empresas (nenhuma permissão que não seja read)',
  not exists (select 1 from public.role_permissions rp join public.permissions p on p.id = rp.permission_id
              join public.roles r on r.id = rp.role_id
              where r.name = 'Consulta' and p.action <> 'read'
                and r.company_id in ('e118c000-0000-4000-8000-00000000000a', 'e118c000-0000-4000-8000-00000000000b',
                                     'e118c000-0000-4000-8000-00000000000c')));

select pg_temp.expect('1.11 reaplicar a 118 não muda nada',
  (select count(*) from public.role_permissions) = (select n from _after_first));

-- Membros da N e habilitação (procedimento do dono do banco / service_role).
insert into public.company_members (company_id, profile_id, role_id)
select 'e118c000-0000-4000-8000-00000000000a', u.id, pg_temp.role_id('e118c000-0000-4000-8000-00000000000a', u.role)
from (values ('e1180000-0000-4000-8000-000000000001'::uuid, 'Super Admin'),
             ('e1180000-0000-4000-8000-000000000002'::uuid, 'Administrador'),
             ('e1180000-0000-4000-8000-000000000003'::uuid, 'Financeiro'),
             ('e1180000-0000-4000-8000-000000000004'::uuid, 'Consulta'),
             ('e1180000-0000-4000-8000-000000000005'::uuid, 'Operacional')) u(id, role);
insert into public.company_members (company_id, profile_id, role_id) values
  ('e118c000-0000-4000-8000-00000000000b', 'e1180000-0000-4000-8000-000000000006',
   pg_temp.role_id('e118c000-0000-4000-8000-00000000000b', 'Financeiro'));
insert into public.company_enabled_modules (company_id, module_code, notes)
values ('e118c000-0000-4000-8000-00000000000a', 'vehicle_financing', 'teste 118');

create temp table _matrix (papel text, r bool, c bool, u bool, d bool);
grant all on _matrix to public;
do $$
declare x record;
begin
  for x in select * from (values
    ('Super Admin',   'e1180000-0000-4000-8000-000000000001'::uuid),
    ('Administrador', 'e1180000-0000-4000-8000-000000000002'::uuid),
    ('Financeiro',    'e1180000-0000-4000-8000-000000000003'::uuid),
    ('Consulta',      'e1180000-0000-4000-8000-000000000004'::uuid),
    ('Operacional',   'e1180000-0000-4000-8000-000000000005'::uuid)) v(papel, uid)
  loop
    perform pg_temp.act_as(x.uid);
    insert into pg_temp._matrix values (x.papel,
      public.vehicle_financing_allowed('e118c000-0000-4000-8000-00000000000a', 'read'),
      public.vehicle_financing_allowed('e118c000-0000-4000-8000-00000000000a', 'create'),
      public.vehicle_financing_allowed('e118c000-0000-4000-8000-00000000000a', 'update'),
      public.vehicle_financing_allowed('e118c000-0000-4000-8000-00000000000a', 'delete'));
    perform pg_temp.act_as_owner();
  end loop;
end $$;

select pg_temp.expect('1.12 empresa nova, módulo ligado: SA/Admin tudo; Financeiro sem delete; Consulta só leitura; Operacional nada',
  (select string_agg(papel || '=' || r::int || c::int || u::int || d::int, ' ' order by papel) from _matrix)
    = 'Administrador=1111 Consulta=1000 Financeiro=1110 Operacional=0000 Super Admin=1111',
  (select string_agg(papel || '=' || r::int || c::int || u::int || d::int, ' ' order by papel) from _matrix));

-- Empresa existente M com o módulo ligado: matriz efetiva depois da 118.
insert into public.company_members (company_id, profile_id, role_id)
select 'e118c000-0000-4000-8000-00000000000c', u.id, pg_temp.role_id('e118c000-0000-4000-8000-00000000000c', u.role)
from (values ('e1180000-0000-4000-8000-000000000011'::uuid, 'Super Admin'),
             ('e1180000-0000-4000-8000-000000000012'::uuid, 'Administrador'),
             ('e1180000-0000-4000-8000-000000000013'::uuid, 'Financeiro'),
             ('e1180000-0000-4000-8000-000000000014'::uuid, 'Consulta')) u(id, role);
insert into public.company_enabled_modules (company_id, module_code, notes)
values ('e118c000-0000-4000-8000-00000000000c', 'vehicle_financing', 'teste 118 (existente)');
create temp table _matrix_m (papel text, r bool, c bool, u bool, d bool);
grant all on _matrix_m to public;
do $$
declare x record;
begin
  for x in select * from (values
    ('Super Admin',   'e1180000-0000-4000-8000-000000000011'::uuid),
    ('Administrador', 'e1180000-0000-4000-8000-000000000012'::uuid),
    ('Financeiro',    'e1180000-0000-4000-8000-000000000013'::uuid),
    ('Consulta',      'e1180000-0000-4000-8000-000000000014'::uuid)) v(papel, uid)
  loop
    perform pg_temp.act_as(x.uid);
    insert into pg_temp._matrix_m values (x.papel,
      public.vehicle_financing_allowed('e118c000-0000-4000-8000-00000000000c', 'read'),
      public.vehicle_financing_allowed('e118c000-0000-4000-8000-00000000000c', 'create'),
      public.vehicle_financing_allowed('e118c000-0000-4000-8000-00000000000c', 'update'),
      public.vehicle_financing_allowed('e118c000-0000-4000-8000-00000000000c', 'delete'));
    perform pg_temp.act_as_owner();
  end loop;
end $$;

select pg_temp.expect('1.13 empresa existente (M), módulo ligado: SA/Admin tudo; Financeiro sem delete; Consulta só leitura',
  (select string_agg(papel || '=' || r::int || c::int || u::int || d::int, ' ' order by papel) from _matrix_m)
    = 'Administrador=1111 Consulta=1000 Financeiro=1110 Super Admin=1111',
  (select string_agg(papel || '=' || r::int || c::int || u::int || d::int, ' ' order by papel) from _matrix_m));

select pg_temp.act_as('e1180000-0000-4000-8000-000000000006');
select pg_temp.expect('1.14 Financeiro da L (módulo desligado na L) não lê nem cadastra, mesmo com as permissões',
  not public.vehicle_financing_allowed('e118c000-0000-4000-8000-00000000000b', 'read')
  and not public.vehicle_financing_allowed('e118c000-0000-4000-8000-00000000000b', 'create'));
select pg_temp.expect('1.15 Financeiro da L não enxerga a habilitação nem os dados da N',
  not public.company_module_enabled('e118c000-0000-4000-8000-00000000000a', 'vehicle_financing')
  and not public.vehicle_financing_allowed('e118c000-0000-4000-8000-00000000000a', 'read'));
select pg_temp.act_as_owner();

-- ---------------------------------------------------------------------------
-- 2. Financeiro da N opera o módulo (cadastra e paga), sem cancelar contrato
-- ---------------------------------------------------------------------------

insert into public.vehicles (id, company_id, plate, vehicle_type) values
  ('e118f000-0000-4000-8000-000000000001', 'e118c000-0000-4000-8000-00000000000a', 'VFN1A01', 'truck'),
  ('e118f000-0000-4000-8000-000000000002', 'e118c000-0000-4000-8000-00000000000a', 'VFN1A02', 'truck');

select pg_temp.act_as('e1180000-0000-4000-8000-000000000003');
-- V: 1 parcela que venceu ontem (São Paulo); H: 1 parcela que vence hoje.
insert into _ids select 'V', public.create_vehicle_financing(
  jsonb_build_object('company_id', 'e118c000-0000-4000-8000-00000000000a', 'creation_request_id', 'VF118-V',
    'creditor_name', 'Banco Teste', 'contract_number', 'VF118-V', 'title', 'Contrato V',
    'contract_date', pg_temp.sp_today() - 40, 'first_due_date', pg_temp.sp_today() - 1,
    'installment_count', 1, 'installment_amount', 1000, 'financed_amount', 1000),
  jsonb_build_array(jsonb_build_object('vehicle_id', 'e118f000-0000-4000-8000-000000000001', 'start_date', pg_temp.sp_today() - 40)),
  jsonb_build_array(jsonb_build_object('number', 1, 'due_date', pg_temp.sp_today() - 1, 'total_amount', 1000, 'composition_source', 'unknown')));
insert into _ids select 'H', public.create_vehicle_financing(
  jsonb_build_object('company_id', 'e118c000-0000-4000-8000-00000000000a', 'creation_request_id', 'VF118-H',
    'creditor_name', 'Banco Teste', 'contract_number', 'VF118-H', 'title', 'Contrato H',
    'contract_date', pg_temp.sp_today() - 40, 'first_due_date', pg_temp.sp_today(),
    'installment_count', 1, 'installment_amount', 2000, 'financed_amount', 2000),
  jsonb_build_array(jsonb_build_object('vehicle_id', 'e118f000-0000-4000-8000-000000000002', 'start_date', pg_temp.sp_today() - 40)),
  jsonb_build_array(jsonb_build_object('number', 1, 'due_date', pg_temp.sp_today(), 'total_amount', 2000, 'composition_source', 'unknown')));
set constraints all immediate;
set constraints all deferred;

select pg_temp.expect('2.1 Financeiro cadastra contratos', (select count(*) = 2 from _ids));
insert into _ids select 'IV', id from public.vehicle_financing_installments where financing_id = (select id from _ids where k = 'V');
insert into _ids select 'IH', id from public.vehicle_financing_installments where financing_id = (select id from _ids where k = 'H');

select pg_temp.expect_error('2.2 Financeiro não cancela contrato (sem delete)',
  $q$select public.cancel_vehicle_financing((select id from pg_temp._ids where k = 'H'), 'teste')$q$, '42501');

-- ---------------------------------------------------------------------------
-- 3. P4: datas de pagamento e estorno (São Paulo)
-- ---------------------------------------------------------------------------

select pg_temp.expect_error('3.1 pagamento com data de amanhã (São Paulo) é recusado',
  $q$select public.register_vehicle_financing_payment((select id from pg_temp._ids where k = 'IV'),
       pg_temp.sp_today() + 1, 1000, 'vf118-fut')$q$,
  '22023', 'A data do pagamento não pode ser futura.');

select pg_temp.expect_error('3.2 pagamento com data distante no futuro é recusado',
  $q$select public.register_vehicle_financing_payment((select id from pg_temp._ids where k = 'IV'),
       date '2030-01-01', 1000, 'vf118-2030')$q$,
  '22023', 'A data do pagamento não pode ser futura.');

insert into _ids select 'P', (public.register_vehicle_financing_payment(
  (select id from _ids where k = 'IV'), pg_temp.sp_today(), 1000, 'vf118-hoje')).id;
select pg_temp.expect('3.3 pagamento com a data de hoje (São Paulo) é aceito pelo Financeiro',
  (select status = 'paid' from public.vehicle_financing_installments where id = (select id from _ids where k = 'IV')));

select pg_temp.expect_error('3.4 estorno com data de amanhã é recusado',
  $q$select public.reverse_vehicle_financing_payment((select id from pg_temp._ids where k = 'P'), 'teste', 'vf118-rev-fut',
       pg_temp.sp_today() + 1)$q$,
  '22023', 'A data do estorno não pode ser futura.');

select pg_temp.expect_error('3.5 estorno anterior ao pagamento é recusado, com a data do pagamento na mensagem',
  $q$select public.reverse_vehicle_financing_payment((select id from pg_temp._ids where k = 'P'), 'teste', 'vf118-rev-ant',
       pg_temp.sp_today() - 1)$q$,
  '22023', 'A data do estorno não pode ser anterior à do pagamento (' || to_char(pg_temp.sp_today(), 'DD/MM/YYYY') || ').');

select pg_temp.expect('3.6 nada foi gravado pelas tentativas recusadas',
  (select count(*) = 1 from public.vehicle_financing_payments
   where installment_id = (select id from _ids where k = 'IV')));

insert into _ids select 'R', (public.reverse_vehicle_financing_payment(
  (select id from _ids where k = 'P'), 'lançado errado', 'vf118-rev')).id;
select pg_temp.expect('3.7 estorno sem data usa hoje em São Paulo e devolve a parcela a pendente',
  (select payment_date = pg_temp.sp_today() and kind = 'reversal' from public.vehicle_financing_payments
   where id = (select id from _ids where k = 'R'))
  and (select status = 'pending' from public.vehicle_financing_installments where id = (select id from _ids where k = 'IV')));

-- Pagamento antigo, estorno no mesmo dia do pagamento: aceito.
insert into _ids select 'P2', (public.register_vehicle_financing_payment(
  (select id from _ids where k = 'IV'), pg_temp.sp_today() - 3, 1000, 'vf118-old')).id;
insert into _ids select 'R2', (public.reverse_vehicle_financing_payment(
  (select id from _ids where k = 'P2'), 'teste', 'vf118-old-rev', pg_temp.sp_today() - 3)).id;
select pg_temp.expect('3.8 pagamento passado e estorno na mesma data do pagamento são aceitos',
  (select payment_date = pg_temp.sp_today() - 3 from public.vehicle_financing_payments where id = (select id from _ids where k = 'R2')));

select pg_temp.act_as('e1180000-0000-4000-8000-000000000004');
select pg_temp.expect_error('3.9 Consulta não registra pagamento',
  $q$select public.register_vehicle_financing_payment((select id from pg_temp._ids where k = 'IH'),
       pg_temp.sp_today(), 2000, 'vf118-con')$q$, '42501');
select pg_temp.act_as_owner();

-- ---------------------------------------------------------------------------
-- 4. P5: "vencida" pela data de São Paulo
-- ---------------------------------------------------------------------------

select pg_temp.expect('4.1 as views não usam mais current_date',
  pg_get_viewdef('public.vehicle_financing_installment_status'::regclass) not ilike '%current_date%'
  and pg_get_viewdef('public.vehicle_financing_balances'::regclass) not ilike '%current_date%'
  and pg_get_viewdef('public.vehicle_financing_installment_status'::regclass) ilike '%America/Sao_Paulo%'
  and pg_get_viewdef('public.vehicle_financing_balances'::regclass) ilike '%America/Sao_Paulo%');

-- Sessão num fuso à frente de São Paulo (UTC+14): current_date já seria
-- "amanhã" na maior parte do dia; a parcela que vence hoje em SP não vence.
set local timezone = 'Pacific/Kiritimati';
select pg_temp.act_as('e1180000-0000-4000-8000-000000000004');
select pg_temp.expect('4.2 parcela que vence hoje (São Paulo) não está vencida, em qualquer fuso de sessão',
  (select not is_overdue and days_overdue = 0 from public.vehicle_financing_installment_status
   where id = (select id from pg_temp._ids where k = 'IH')));
select pg_temp.expect('4.3 parcela de ontem (São Paulo) está vencida há 1 dia',
  (select is_overdue and days_overdue = 1 from public.vehicle_financing_installment_status
   where id = (select id from pg_temp._ids where k = 'IV')));
select pg_temp.expect('4.4 saldos: o contrato H não tem vencida; o V tem 1, de R$ 1.000,00',
  (select overdue_count = 0 and overdue_amount = 0 from public.vehicle_financing_balances
   where financing_id = (select id from pg_temp._ids where k = 'H'))
  and (select overdue_count = 1 and overdue_amount = 1000 from public.vehicle_financing_balances
   where financing_id = (select id from pg_temp._ids where k = 'V')));
select pg_temp.act_as_owner();
reset timezone;

select pg_temp.expect('4.5 views continuam com security_invoker',
  (select bool_and(coalesce(reloptions::text, '') like '%security_invoker=true%') from pg_class
   where oid in ('public.vehicle_financing_installment_status'::regclass, 'public.vehicle_financing_balances'::regclass)));

-- ---------------------------------------------------------------------------
-- 5. Desligar e religar o módulo da N
-- ---------------------------------------------------------------------------

delete from public.company_enabled_modules where company_id = 'e118c000-0000-4000-8000-00000000000a';
select pg_temp.act_as('e1180000-0000-4000-8000-000000000003');
select pg_temp.expect('5.1 módulo desligado: Financeiro não vê contratos', (select count(*) = 0 from public.vehicle_financings));
select pg_temp.expect_error('5.2 módulo desligado: Financeiro não paga',
  $q$select public.register_vehicle_financing_payment((select id from pg_temp._ids where k = 'IH'),
       pg_temp.sp_today(), 2000, 'vf118-off')$q$, '42501');
select pg_temp.act_as_owner();
select pg_temp.expect('5.3 desligar não apaga nada', (select count(*) = 2 from public.vehicle_financings
  where company_id = 'e118c000-0000-4000-8000-00000000000a'));
insert into public.company_enabled_modules (company_id, module_code, notes)
values ('e118c000-0000-4000-8000-00000000000a', 'vehicle_financing', 'religado');
select pg_temp.act_as('e1180000-0000-4000-8000-000000000003');
select pg_temp.expect('5.4 religar devolve os contratos', (select count(*) = 2 from public.vehicle_financings));
select pg_temp.act_as_owner();

-- ---------------------------------------------------------------------------
-- Resultado
-- ---------------------------------------------------------------------------

select seq, ok, name, detail from _t order by seq;

do $$
declare
  v_fail int;
  v_total int;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_total from pg_temp._t;
  if v_fail > 0 then
    raise exception 'vehicle-financing-118: % de % casos falharam', v_fail, v_total;
  end if;
  raise notice 'vehicle-financing-118: % casos, todos passaram', v_total;
end $$;

rollback;
