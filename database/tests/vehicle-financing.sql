-- FleetControl — teste comportamental da migration 115 (Financiamento de Veículos)
-- Rodar SOMENTE em PostgreSQL local e isolado, com as migrations aplicadas
-- (database/tests/support/local-supabase-shim.sql + 001..115), como superusuário:
--   psql -v ON_ERROR_STOP=1 -f database/tests/vehicle-financing.sql
-- Deve passar nos dois modos: sem e com os privilégios padrão de um projeto
-- Supabase (ALL em objetos novos para anon/authenticated/service_role), que a
-- 115 revoga explicitamente.
-- Tudo roda numa transação desfeita no fim; nenhum dado permanece.
-- Falha de qualquer caso aborta com exceção depois de listar os resultados.

begin;

create temp table _vf_results (
  seq     serial,
  name    text not null,
  ok      boolean not null,
  detail  text
);
grant all on _vf_results to public;
grant all on sequence _vf_results_seq_seq to public;

create function pg_temp.expect(p_name text, p_ok boolean, p_detail text default null)
returns void
language sql
as $$
  insert into pg_temp._vf_results (name, ok, detail)
  values (p_name, coalesce(p_ok, false), p_detail);
$$;

-- Executa p_sql e espera erro (opcionalmente com SQLSTATE específico).
-- `set constraints all immediate` dispara as validações adiadas dos vínculos.
create function pg_temp.expect_error(p_name text, p_sql text, p_errcode text default null)
returns void
language plpgsql
as $$
begin
  begin
    execute p_sql;
    execute 'set constraints all immediate';
    execute 'set constraints all deferred';
    perform pg_temp.expect(p_name, false, 'não falhou');
  exception when others then
    perform pg_temp.expect(p_name, p_errcode is null or sqlstate = p_errcode, sqlstate || ': ' || sqlerrm);
  end;
end;
$$;

-- Executa p_sql (erro ou nenhuma linha afetada são ambos aceitáveis) e exige
-- que p_check continue verdadeiro: o dado não mudou.
create function pg_temp.expect_unchanged(p_name text, p_sql text, p_check text)
returns void
language plpgsql
as $$
declare
  v_detail text := 'sem efeito';
  v_ok boolean;
begin
  begin
    execute p_sql;
  exception when others then
    v_detail := sqlstate || ': ' || sqlerrm;
  end;
  execute p_check into v_ok;
  perform pg_temp.expect(p_name, v_ok, v_detail);
end;
$$;

create function pg_temp.act_as(p_user uuid)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

create function pg_temp.act_as_owner()
returns void
language plpgsql
as $$
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
end;
$$;

create function pg_temp.add_member(p_company uuid, p_profile uuid, p_role_name text, p_perms text[])
returns void
language plpgsql
as $$
declare
  v_role uuid;
  v_found int;
begin
  insert into public.roles (company_id, name) values (p_company, p_role_name) returning id into v_role;
  insert into public.role_permissions (role_id, permission_id, company_id)
  select v_role, p.id, p_company from public.permissions p where p.code = any (p_perms);
  get diagnostics v_found = row_count;
  if v_found <> cardinality(p_perms) then
    raise exception 'permissões ausentes no catálogo: %', p_perms;
  end if;
  insert into public.company_members (company_id, profile_id, role_id) values (p_company, p_profile, v_role);
end;
$$;

-- Contrato mínimo em JSON para a RPC.
create function pg_temp.fin(
  p_company uuid, p_request text, p_count int, p_amount numeric, p_financed numeric,
  p_first date, p_extra jsonb default '{}'::jsonb
)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'company_id', p_company, 'creation_request_id', p_request,
    'creditor_name', 'Banco Teste', 'contract_number', p_request, 'title', 'Contrato ' || p_request,
    'contract_date', p_first - 30, 'first_due_date', p_first,
    'installment_count', p_count, 'installment_amount', p_amount, 'financed_amount', p_financed
  ) || p_extra;
$$;

create temp table _vf_ids (name text primary key, id uuid);
grant all on _vf_ids to public;

create function pg_temp.fid(p_name text) returns uuid language sql as $$
  select id from pg_temp._vf_ids where name = p_name;
$$;
create function pg_temp.iid(p_name text, p_number int) returns uuid language sql as $$
  select i.id from public.vehicle_financing_installments i
  where i.financing_id = (select id from pg_temp._vf_ids where name = p_name) and i.number = p_number;
$$;

-- ---------------------------------------------------------------------------
-- 0. Privilégios (como dono): nenhum privilégio excessivo
-- ---------------------------------------------------------------------------

do $$
declare
  v_tables text[] := array[
    'vehicle_financings', 'vehicle_financing_vehicles', 'vehicle_financing_installments',
    'vehicle_financing_payments', 'vehicle_financing_history',
    'vehicle_financing_installment_status', 'vehicle_financing_balances', 'vehicle_financing_monthly_cost'];
  v_writes text[] := array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
  v_bad text[] := '{}';
  t text;
  p text;
  r text;
begin
  foreach t in array v_tables loop
    foreach r in array array['authenticated', 'service_role'] loop
      if not has_table_privilege(r, 'public.' || t, 'SELECT') then
        v_bad := v_bad || (r || ' sem SELECT em ' || t);
      end if;
      foreach p in array v_writes loop
        if has_table_privilege(r, 'public.' || t, p) then
          v_bad := v_bad || (r || ' tem ' || p || ' em ' || t);
        end if;
      end loop;
    end loop;
    if has_table_privilege('anon', 'public.' || t, 'SELECT') then
      v_bad := v_bad || ('anon tem SELECT em ' || t);
    end if;
  end loop;
  perform pg_temp.expect('0.1 tabelas e views: authenticated e service_role só SELECT (sem INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER); anon nada',
    cardinality(v_bad) = 0, array_to_string(v_bad, '; '));

  v_bad := '{}';
  foreach p in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] loop
    if has_table_privilege('authenticated', 'public.company_enabled_modules', p) then
      v_bad := v_bad || ('authenticated tem ' || p);
    end if;
    if has_table_privilege('anon', 'public.company_enabled_modules', p) then
      v_bad := v_bad || ('anon tem ' || p);
    end if;
    if has_table_privilege('service_role', 'public.company_enabled_modules', p)
       <> (p in ('SELECT', 'INSERT', 'DELETE')) then
      v_bad := v_bad || ('service_role ' || p || ' inesperado');
    end if;
  end loop;
  perform pg_temp.expect('0.2 habilitação: só service_role, e só SELECT/INSERT/DELETE',
    cardinality(v_bad) = 0, array_to_string(v_bad, '; '));

  v_bad := '{}';
  for t, r in
    select p.oid::regprocedure::text, x.role
    from pg_proc p
    cross join (values ('anon'), ('authenticated'), ('service_role')) x(role)
    where p.pronamespace = 'public'::regnamespace
      and (p.proname like '%vehicle_financing%' or p.proname = 'company_module_enabled')
  loop
    if has_function_privilege(r, t, 'EXECUTE') <> (
      (r = 'authenticated' and t not like '%guard%' and t not like '%check_parent%'
        and t not like '%validate_links%' and t not like '%append_only%'
        and t not like '%recompute%' and t not like '%log_history%')
      or (r = 'service_role' and (t like 'company_module_enabled%' or t like 'vehicle_financing_allowed%'))
    ) then
      v_bad := v_bad || (r || ' EXECUTE inesperado em ' || t);
    end if;
  end loop;
  perform pg_temp.expect('0.3 funções: anon nada; authenticated só RPCs e helpers; triggers sem EXECUTE',
    cardinality(v_bad) = 0, array_to_string(v_bad, '; '));
end;
$$;

-- ---------------------------------------------------------------------------
-- Cenário
-- ---------------------------------------------------------------------------
-- Empresa A e B. uAdm: todas as permissões do módulo na A.
-- uRead: só leitura na A (papel Consulta). uB: todas as permissões na B.

insert into auth.users (id, email, raw_user_meta_data) values
  ('f1000000-0000-4000-8000-000000000001', 'adm@vf.test',  '{"full_name": "Adm A"}'),
  ('f2000000-0000-4000-8000-000000000001', 'read@vf.test', '{"full_name": "Leitura A"}'),
  ('f3000000-0000-4000-8000-000000000001', 'b@vf.test',    '{"full_name": "Adm B"}');

insert into public.companies (id, legal_name, tax_id, slug, email) values
  ('fa000000-0000-4000-8000-000000000001', 'Empresa VF A', 'VF-TAX-A', 'vf-empresa-a', 'a@vf.test'),
  ('fb000000-0000-4000-8000-000000000001', 'Empresa VF B', 'VF-TAX-B', 'vf-empresa-b', 'b@vf.test');

select pg_temp.add_member('fa000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'VF Adm',
  array['financiamentos:read', 'financiamentos:create', 'financiamentos:update', 'financiamentos:delete']);
select pg_temp.add_member('fa000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000001', 'VF Consulta',
  array['financiamentos:read']);
select pg_temp.add_member('fb000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000001', 'VF Adm',
  array['financiamentos:read', 'financiamentos:create', 'financiamentos:update', 'financiamentos:delete']);

insert into public.vehicles (id, company_id, plate, vehicle_type) values
  ('fc000000-0000-4000-8000-000000000001', 'fa000000-0000-4000-8000-000000000001', 'VFA1A01', 'truck'),
  ('fc000000-0000-4000-8000-000000000002', 'fa000000-0000-4000-8000-000000000001', 'VFA1A02', 'truck'),
  ('fd000000-0000-4000-8000-000000000001', 'fb000000-0000-4000-8000-000000000001', 'VFB1B01', 'truck');

create temp table _vf_entries_before as select count(*) as n from public.financial_entries;
grant select on _vf_entries_before to public;

-- ---------------------------------------------------------------------------
-- 1. Catálogo e módulo desligado por padrão
-- ---------------------------------------------------------------------------

select pg_temp.expect('1.1 catálogo tem as 4 permissões financiamentos:*',
  (select count(*) = 4 from public.permissions where code like 'financiamentos:%'));

select pg_temp.expect('1.2 nenhuma empresa nasce habilitada',
  (select count(*) = 0 from public.company_enabled_modules));

select pg_temp.act_as('f1000000-0000-4000-8000-000000000001');

select pg_temp.expect_error('1.3 desligado: usuário com todas as permissões não cadastra',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'off-1', 1, 1000, 1000, date '2026-01-10'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001"}]',
       '[{"number": 1, "due_date": "2026-01-10", "total_amount": 1000, "composition_source": "unknown"}]')$q$,
  '42501');

select pg_temp.expect_error('1.4 inserção direta em contratos é recusada',
  $q$insert into public.vehicle_financings (company_id, creditor_name, title, contract_date, first_due_date,
       expected_end_date, financed_amount, installment_count, installment_amount, creation_request_id)
     values ('fa000000-0000-4000-8000-000000000001', 'X', 'X', '2026-01-01', '2026-01-10', '2026-01-10', 1, 1, 1, 'direct')$q$,
  '42501');

select pg_temp.expect_error('1.5 authenticated não lê nem grava a tabela de habilitação',
  $q$select count(*) from public.company_enabled_modules$q$, '42501');

-- Habilitação (procedimento do service_role / dono do banco).
select pg_temp.act_as_owner();
insert into public.company_enabled_modules (company_id, module_code, notes) values
  ('fa000000-0000-4000-8000-000000000001', 'vehicle_financing', 'teste'),
  ('fb000000-0000-4000-8000-000000000001', 'vehicle_financing', 'teste');

select pg_temp.act_as('f3000000-0000-4000-8000-000000000001');
select pg_temp.expect('1.6 usuário da B não descobre a habilitação da A',
  not public.company_module_enabled('fa000000-0000-4000-8000-000000000001', 'vehicle_financing'));
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001');
select pg_temp.expect('1.7 membro da A vê a habilitação da própria empresa',
  public.company_module_enabled('fa000000-0000-4000-8000-000000000001', 'vehicle_financing'));

-- ---------------------------------------------------------------------------
-- 2. Cadastro de contratos (só pela RPC)
-- ---------------------------------------------------------------------------

-- P: Price, 3 parcelas, R$ 3.000,00 a 1% a.m.
insert into pg_temp._vf_ids values ('P', public.create_vehicle_financing(
  pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'P', 3, 1020.07, 3000, date '2026-01-10',
    '{"amortization_system": "price", "interest_rate": 0.01, "rate_period": "monthly"}'),
  '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001", "start_date": "2025-12-01"}]',
  '[{"number": 1, "due_date": "2026-01-10", "principal_amount": 990.07,  "interest_amount": 30.00, "total_amount": 1020.07, "composition_source": "computed_price"},
    {"number": 2, "due_date": "2026-02-10", "principal_amount": 999.97,  "interest_amount": 20.10, "total_amount": 1020.07, "composition_source": "computed_price"},
    {"number": 3, "due_date": "2026-03-10", "principal_amount": 1009.96, "interest_amount": 10.10, "total_amount": 1020.06, "composition_source": "computed_price"}]'));
set constraints all immediate;
set constraints all deferred;

select pg_temp.expect('2.1 contrato Price criado com 3 parcelas e fim previsto na última',
  (select count(*) = 3 from public.vehicle_financing_installments where financing_id = pg_temp.fid('P'))
  and (select expected_end_date = date '2026-03-10' from public.vehicle_financings where id = pg_temp.fid('P')));

select pg_temp.expect('2.2 mesma creation_request_id devolve o mesmo contrato (idempotente)',
  public.create_vehicle_financing(
    pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'P', 3, 1020.07, 3000, date '2026-01-10',
      '{"amortization_system": "price", "interest_rate": 0.01, "rate_period": "monthly"}'),
    '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001"}]', '[]')
  = pg_temp.fid('P')
  and (select count(*) = 1 from public.vehicle_financings where creation_request_id = 'P'));

select pg_temp.expect_error('2.3 soma das amortizações diferente do valor financiado é recusada',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'P-bad', 1, 1000, 3000, date '2026-01-10',
         '{"amortization_system": "price", "interest_rate": 0.01, "rate_period": "monthly"}'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001"}]',
       '[{"number": 1, "due_date": "2026-01-10", "principal_amount": 990, "interest_amount": 10, "total_amount": 1000, "composition_source": "computed_price"}]')$q$,
  '22023');

select pg_temp.expect_error('2.4 composição calculada sem sistema Price/SAC é recusada',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'U-bad', 1, 1000, 990, date '2026-01-10'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001"}]',
       '[{"number": 1, "due_date": "2026-01-10", "principal_amount": 990, "interest_amount": 10, "total_amount": 1000, "composition_source": "computed_price"}]')$q$,
  '22023');

select pg_temp.expect_error('2.5 composição desconhecida com juros informados é recusada (sem estimativa)',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'U-est', 1, 1000, 990, date '2026-01-10'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001"}]',
       '[{"number": 1, "due_date": "2026-01-10", "interest_amount": 10, "total_amount": 1000, "composition_source": "unknown"}]')$q$,
  '23514');

select pg_temp.expect_error('2.6 quantidade de parcelas diferente do contrato é recusada',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'N-bad', 2, 1000, 2000, date '2026-01-10'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001"}]',
       '[{"number": 1, "due_date": "2026-01-10", "total_amount": 1000, "composition_source": "unknown"}]')$q$,
  '22023');

select pg_temp.expect_error('2.7 cláusula contratual sem texto é recusada',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'C-bad', 1, 1000, 1000, date '2026-01-10',
         '{"payment_allocation_rule": "contract_clause"}'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001"}]',
       '[{"number": 1, "due_date": "2026-01-10", "total_amount": 1000, "composition_source": "unknown"}]')$q$,
  '23514');

-- S: SAC, 3 parcelas, R$ 3.000,00 a 1% a.m. (amortização constante de 1.000).
insert into pg_temp._vf_ids values ('S', public.create_vehicle_financing(
  pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'S', 3, 1030, 3000, date '2026-01-20',
    '{"amortization_system": "sac", "interest_rate": 0.01, "rate_period": "monthly"}'),
  '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001", "start_date": "2026-01-01"}]',
  '[{"number": 1, "due_date": "2026-01-20", "principal_amount": 1000, "interest_amount": 30, "total_amount": 1030, "composition_source": "computed_sac"},
    {"number": 2, "due_date": "2026-02-20", "principal_amount": 1000, "interest_amount": 20, "total_amount": 1020, "composition_source": "computed_sac"},
    {"number": 3, "due_date": "2026-03-20", "principal_amount": 1000, "interest_amount": 10, "total_amount": 1010, "composition_source": "computed_sac"}]'));
set constraints all immediate;
set constraints all deferred;

select pg_temp.expect('2.8 contrato SAC criado: amortização constante e juros decrescentes',
  (select array_agg(principal_amount order by number) = array[1000, 1000, 1000]::numeric[]
      and array_agg(interest_amount order by number) = array[30, 20, 10]::numeric[]
   from public.vehicle_financing_installments where financing_id = pg_temp.fid('S')));

select pg_temp.expect_error('2.9 composição SAC num contrato Price é recusada',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'S-bad', 1, 1010, 1000, date '2026-01-20',
         '{"amortization_system": "price", "interest_rate": 0.01, "rate_period": "monthly"}'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001"}]',
       '[{"number": 1, "due_date": "2026-01-20", "principal_amount": 1000, "interest_amount": 10, "total_amount": 1010, "composition_source": "computed_sac"}]')$q$,
  '22023');

-- ---------------------------------------------------------------------------
-- 3. Veículos do contrato
-- ---------------------------------------------------------------------------

select pg_temp.expect_error('3.1 veículo de outra empresa é recusado',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'X-veh', 1, 1000, 1000, date '2026-01-10'),
       '[{"vehicle_id": "fd000000-0000-4000-8000-000000000001"}]',
       '[{"number": 1, "due_date": "2026-01-10", "total_amount": 1000, "composition_source": "unknown"}]')$q$,
  '23503');

select pg_temp.expect_error('3.2 percentuais somando 90 são recusados',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'S-90', 1, 1000, 1000, date '2026-01-10',
         '{"vehicle_split_mode": "percent"}'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001", "share_percent": 60, "start_date": "2026-01-01"},
         {"vehicle_id": "fc000000-0000-4000-8000-000000000002", "share_percent": 30, "start_date": "2026-01-01"}]',
       '[{"number": 1, "due_date": "2026-01-10", "total_amount": 1000, "composition_source": "unknown"}]')$q$,
  '23514');

select pg_temp.expect_error('3.3 contrato de um veículo com dois veículos vigentes é recusado',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'S-single', 1, 1000, 1000, date '2026-01-10'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001", "share_percent": 50, "start_date": "2026-01-01"},
         {"vehicle_id": "fc000000-0000-4000-8000-000000000002", "share_percent": 50, "start_date": "2026-01-01"}]',
       '[{"number": 1, "due_date": "2026-01-10", "total_amount": 1000, "composition_source": "unknown"}]')$q$,
  '23514');

select pg_temp.expect_error('3.4 mesmo veículo com períodos sobrepostos é recusado',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'S-overlap', 1, 1000, 1000, date '2026-01-10',
         '{"vehicle_split_mode": "percent"}'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001", "share_percent": 50, "start_date": "2026-01-01"},
         {"vehicle_id": "fc000000-0000-4000-8000-000000000001", "share_percent": 50, "start_date": "2026-01-05"}]',
       '[{"number": 1, "due_date": "2026-01-10", "total_amount": 1000, "composition_source": "unknown"}]')$q$,
  '23P01');

-- M: dois veículos, 60/40, juros, principal e encargos informados pelo credor.
insert into pg_temp._vf_ids values ('M', public.create_vehicle_financing(
  pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'M', 1, 1000, 850, date '2026-01-10',
    '{"vehicle_split_mode": "percent"}'),
  '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001", "share_percent": 60, "start_date": "2026-01-01"},
    {"vehicle_id": "fc000000-0000-4000-8000-000000000002", "share_percent": 40, "start_date": "2026-01-01"}]',
  '[{"number": 1, "due_date": "2026-01-10", "principal_amount": 850, "interest_amount": 100, "charges_amount": 50, "total_amount": 1000, "composition_source": "informed"}]'));
set constraints all immediate;
set constraints all deferred;

select pg_temp.expect('3.5 contrato 60/40 criado', pg_temp.fid('M') is not null);

select pg_temp.expect_unchanged('3.6 alterar percentual direto na tabela não tem efeito',
  $q$update public.vehicle_financing_vehicles set share_percent = 50 where vehicle_id = 'fc000000-0000-4000-8000-000000000001' and financing_id = pg_temp.fid('M')$q$,
  $q$select share_percent = 60 from public.vehicle_financing_vehicles where vehicle_id = 'fc000000-0000-4000-8000-000000000001' and financing_id = pg_temp.fid('M')$q$);

select pg_temp.expect_error('3.7 troca de veículos pela RPC com soma 90 é recusada',
  $q$select public.replace_vehicle_financing_links(pg_temp.fid('S'), date '2026-03-01',
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000002", "share_percent": 90}]')$q$,
  '23514');

select public.replace_vehicle_financing_links(pg_temp.fid('S'), date '2026-03-01',
  '[{"vehicle_id": "fc000000-0000-4000-8000-000000000002", "share_percent": 100}]');
set constraints all immediate;
set constraints all deferred;

select pg_temp.expect('3.8 troca pela RPC: veículo 1 até fevereiro, veículo 2 a partir de março',
  (select vehicle_id = 'fc000000-0000-4000-8000-000000000001' from public.vehicle_financing_monthly_cost
   where financing_id = pg_temp.fid('S') and month = date '2026-02-01')
  and (select vehicle_id = 'fc000000-0000-4000-8000-000000000002' from public.vehicle_financing_monthly_cost
   where financing_id = pg_temp.fid('S') and month = date '2026-03-01')
  and (select end_date = date '2026-02-28' from public.vehicle_financing_vehicles
   where financing_id = pg_temp.fid('S') and vehicle_id = 'fc000000-0000-4000-8000-000000000001'));

select pg_temp.expect_error('3.9 troca com data anterior ao vínculo vigente é recusada',
  $q$select public.replace_vehicle_financing_links(pg_temp.fid('S'), date '2026-02-01',
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001", "share_percent": 100}]')$q$,
  '22023');

select pg_temp.act_as_owner();
select pg_temp.expect_error('3.10 nem o dono do banco altera veículo/percentual de vínculo existente',
  $q$update public.vehicle_financing_vehicles set share_percent = 50
     where vehicle_id = 'fc000000-0000-4000-8000-000000000001' and financing_id = pg_temp.fid('M')$q$,
  '42501');
select pg_temp.expect_error('3.11 vínculo encerrado não pode ser reaberto',
  $q$update public.vehicle_financing_vehicles set end_date = null
     where financing_id = pg_temp.fid('S') and vehicle_id = 'fc000000-0000-4000-8000-000000000001'$q$,
  '42501');

-- ---------------------------------------------------------------------------
-- 4. Isolamento e papel Consulta
-- ---------------------------------------------------------------------------

select pg_temp.act_as('f3000000-0000-4000-8000-000000000001');
select pg_temp.expect('4.1 usuário da B não vê contratos, parcelas, custos, saldos nem histórico da A',
  (select count(*) = 0 from public.vehicle_financings)
  and (select count(*) = 0 from public.vehicle_financing_vehicles)
  and (select count(*) = 0 from public.vehicle_financing_installments)
  and (select count(*) = 0 from public.vehicle_financing_installment_status)
  and (select count(*) = 0 from public.vehicle_financing_balances)
  and (select count(*) = 0 from public.vehicle_financing_monthly_cost)
  and (select count(*) = 0 from public.vehicle_financing_history));

select pg_temp.act_as_owner();
create temp table _vf_a_ids as
  select pg_temp.fid('M') as fin_m, pg_temp.iid('S', 3) as inst_s3;
grant select on _vf_a_ids to public;

select pg_temp.act_as('f3000000-0000-4000-8000-000000000001');
select pg_temp.expect_error('4.2 usuário da B não paga parcela da A, mesmo sabendo o id',
  $q$select public.register_vehicle_financing_payment((select inst_s3 from pg_temp._vf_a_ids), date '2026-03-20', 1010, 'b-1')$q$,
  '42501');
select pg_temp.expect_error('4.3 usuário da B não altera dados de contrato da A',
  $q$select public.update_vehicle_financing_details((select fin_m from pg_temp._vf_a_ids), '{"title": "invadido"}')$q$,
  '42501');
select pg_temp.expect_error('4.4 usuário da B não troca veículos de contrato da A',
  $q$select public.replace_vehicle_financing_links((select fin_m from pg_temp._vf_a_ids), date '2026-06-01',
       '[{"vehicle_id": "fd000000-0000-4000-8000-000000000001", "share_percent": 100}]')$q$,
  '42501');

select pg_temp.act_as('f2000000-0000-4000-8000-000000000001');
select pg_temp.expect('4.5 Consulta da A lê os contratos',
  (select count(*) = 3 from public.vehicle_financings));
select pg_temp.expect_error('4.6 Consulta da A não cadastra',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'R-1', 1, 1000, 1000, date '2026-01-10'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001"}]',
       '[{"number": 1, "due_date": "2026-01-10", "total_amount": 1000, "composition_source": "unknown"}]')$q$,
  '42501');
select pg_temp.expect_error('4.7 Consulta da A não registra pagamento',
  $q$select public.register_vehicle_financing_payment(pg_temp.iid('S', 3), date '2026-03-20', 1010, 'r-pay')$q$,
  '42501');
select pg_temp.expect_error('4.8 Consulta da A não altera dados do contrato',
  $q$select public.update_vehicle_financing_details(pg_temp.fid('M'), '{"title": "x"}')$q$,
  '42501');
select pg_temp.expect_error('4.9 Consulta da A não cancela contrato',
  $q$select public.cancel_vehicle_financing(pg_temp.fid('M'), 'teste')$q$,
  '42501');

select pg_temp.act_as('f1000000-0000-4000-8000-000000000001');
select pg_temp.expect_unchanged('4.10 exclusão direta de contrato não tem efeito (sem privilégio e sem policy)',
  $q$delete from public.vehicle_financings where creation_request_id = 'P'$q$,
  $q$select count(*) = 1 from public.vehicle_financings where creation_request_id = 'P'$q$);

-- ---------------------------------------------------------------------------
-- 5. Pagamentos
-- ---------------------------------------------------------------------------

select pg_temp.expect_error('5.1 pagamento parcial recusado quando o contrato não permite',
  $q$select public.register_vehicle_financing_payment(pg_temp.iid('P', 1), date '2026-01-10', 500, 'p1-partial')$q$,
  '22023');

select pg_temp.expect_error('5.2 pagamento acima do saldo da parcela é recusado',
  $q$select public.register_vehicle_financing_payment(pg_temp.iid('P', 1), date '2026-01-10', 1500, 'p1-over')$q$,
  '22023');

create temp table _vf_pay as
select (public.register_vehicle_financing_payment(
  pg_temp.iid('P', 1), date '2026-01-12', 1030.07, 'p1-full', 10.00, null, 'pix')).*;
grant select on _vf_pay to public;

select pg_temp.expect('5.3 pagamento integral com R$ 10 de atraso: juros 30,00 antes do principal 990,07 (legal_default)',
  (select applied_interest = 30.00 and applied_principal = 990.07 and unapplied_amount = 0
          and late_charges_amount = 10.00 and allocation_source = 'legal_default' from pg_temp._vf_pay));

select pg_temp.expect('5.4 parcela 1 de P fica paga',
  (select status = 'paid' and paid_total = 1020.07 and applied_principal_total = 990.07
   from public.vehicle_financing_installments where id = (select installment_id from pg_temp._vf_pay)));

select pg_temp.expect('5.5 repetir a chave de idempotência devolve o mesmo pagamento',
  (public.register_vehicle_financing_payment(
     (select installment_id from pg_temp._vf_pay), date '2026-01-12', 1030.07, 'p1-full', 10.00)).id
  = (select id from pg_temp._vf_pay)
  and (select count(*) = 1 from public.vehicle_financing_payments where idempotency_key = 'p1-full'));

select pg_temp.expect_unchanged('5.6 pagamento não muda por UPDATE direto do usuário',
  $q$update public.vehicle_financing_payments set amount = 1 where idempotency_key = 'p1-full'$q$,
  $q$select amount = 1030.07 from public.vehicle_financing_payments where idempotency_key = 'p1-full'$q$);

select pg_temp.expect_unchanged('5.7 valores pagos da parcela não mudam por UPDATE direto do usuário',
  $q$update public.vehicle_financing_installments set paid_total = 0 where id = (select installment_id from pg_temp._vf_pay)$q$,
  $q$select paid_total = 1020.07 from public.vehicle_financing_installments where id = (select installment_id from pg_temp._vf_pay)$q$);

select pg_temp.expect_error('5.8 parcela com pagamento válido não pode ser cancelada (RPC)',
  $q$select public.cancel_vehicle_financing_installment((select installment_id from pg_temp._vf_pay), 'teste')$q$,
  '42501');

select pg_temp.expect_error('5.9 composição de parcela com pagamento válido não pode ser alterada (RPC)',
  $q$select public.set_vehicle_financing_installment_composition((select installment_id from pg_temp._vf_pay), 1000, 20.07)$q$,
  '42501');

-- Mesmo o dono do banco esbarra nas travas de parcela paga e de pagamento.
select pg_temp.act_as_owner();
select pg_temp.expect_error('5.10 dono do banco não altera pagamento (só inclusão)',
  $q$update public.vehicle_financing_payments set amount = 1 where idempotency_key = 'p1-full'$q$, '42501');
select pg_temp.expect_error('5.11 dono do banco não altera juros de parcela paga',
  $q$update public.vehicle_financing_installments set interest_amount = 10, principal_amount = 1010.07
     where id = (select installment_id from pg_temp._vf_pay)$q$, '42501');
select pg_temp.expect_error('5.12 flag de sessão fleetcontrol.vf_recompute não libera a trava (profundidade de trigger)',
  $q$select set_config('fleetcontrol.vf_recompute', 'on', true);
     update public.vehicle_financing_installments set paid_total = 0 where id = (select installment_id from pg_temp._vf_pay)$q$,
  '42501');
select pg_temp.expect_error('5.13 vencimento de parcela não muda nem para o dono do banco',
  $q$update public.vehicle_financing_installments set due_date = '2026-06-20' where id = pg_temp.iid('S', 3)$q$, '42501');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001');

-- Estorno.
select public.reverse_vehicle_financing_payment((select id from pg_temp._vf_pay), 'lançado em duplicidade', 'p1-rev');
select pg_temp.expect('5.14 estorno devolve a parcela a pendente e zera o principal aplicado',
  (select status = 'pending' and paid_total = 0 and applied_principal_total = 0
   from public.vehicle_financing_installments where id = (select installment_id from pg_temp._vf_pay)));

select pg_temp.expect_error('5.15 segundo estorno do mesmo pagamento é recusado',
  $q$select public.reverse_vehicle_financing_payment((select id from pg_temp._vf_pay), 'de novo', 'p1-rev-2')$q$,
  '23505');

-- Chamada e conferência em comandos separados: um mesmo comando não enxerga o
-- que uma função chamada nele acabou de gravar (snapshot do comando).
select public.set_vehicle_financing_installment_composition((select installment_id from pg_temp._vf_pay), 990.07, 30.00);
select pg_temp.expect('5.16 depois do estorno, a composição pode ser corrigida pela RPC',
  (select composition_source = 'informed' from public.vehicle_financing_installments where id = (select installment_id from pg_temp._vf_pay)));

-- M (encargos de R$ 50 sem discriminação: sem prioridade presumida).
select pg_temp.expect('5.17 sem discriminação, encargos não recebem prioridade: 50,00 ficam não aplicados',
  (select applied_interest = 100 and applied_principal = 850 and applied_charges = 0 and unapplied_amount = 50
   from public.register_vehicle_financing_payment(pg_temp.iid('M', 1), date '2026-01-10', 1000, 'm1-full')));

-- Q: parcial permitido, composição informada (exemplo do documento).
insert into pg_temp._vf_ids values ('Q', public.create_vehicle_financing(
  pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'Q', 1, 3525, 1725, date '2026-02-10',
    '{"allows_partial_payment": true}'),
  '[{"vehicle_id": "fc000000-0000-4000-8000-000000000002", "start_date": "2026-02-01"}]',
  '[{"number": 1, "due_date": "2026-02-10", "principal_amount": 1725, "interest_amount": 1800, "total_amount": 3525, "composition_source": "informed"}]'));
set constraints all immediate;
set constraints all deferred;

select pg_temp.expect('5.18 parcial de R$ 2.000,00: R$ 1.800,00 aos juros e R$ 200,00 ao capital',
  (select applied_interest = 1800 and applied_principal = 200 and unapplied_amount = 0
   from public.register_vehicle_financing_payment(pg_temp.iid('Q', 1), date '2026-02-10', 2000, 'q1-a')));

select pg_temp.expect('5.19 parcela Q fica parcialmente paga com R$ 1.525,00 em aberto',
  (select status = 'partially_paid' and open_amount = 1525
   from public.vehicle_financing_installment_status where financing_id = pg_temp.fid('Q')));

select pg_temp.expect('5.20 discriminação do credor prevalece sobre a regra legal',
  (select allocation_source = 'creditor_statement' and applied_principal = 1525 and applied_interest = 0
   from public.register_vehicle_financing_payment(pg_temp.iid('Q', 1), date '2026-02-20', 1525, 'q1-b', 0, '{"principal": 1525}')));

-- U: composição desconhecida.
insert into pg_temp._vf_ids values ('U', public.create_vehicle_financing(
  pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'U', 2, 3000, 5000, date '2026-01-15'),
  '[{"vehicle_id": "fc000000-0000-4000-8000-000000000002", "start_date": "2026-01-01"}]',
  '[{"number": 1, "due_date": "2026-01-15", "total_amount": 3000, "composition_source": "unknown"},
    {"number": 2, "due_date": "2026-02-15", "total_amount": 3000, "composition_source": "unknown"}]'));
set constraints all immediate;
set constraints all deferred;

select pg_temp.expect('5.21 composição desconhecida: pagamento sem aplicação a juros ou principal',
  (select allocation_source = 'unknown_composition' and applied_interest = 0 and applied_principal = 0 and unapplied_amount = 3000
   from public.register_vehicle_financing_payment(pg_temp.iid('U', 1), date '2026-01-15', 3000, 'u1')));

select pg_temp.expect_error('5.22 discriminação do credor exige composição informada antes',
  $q$select public.register_vehicle_financing_payment(pg_temp.iid('U', 2), date '2026-02-15', 3000, 'u2', 0, '{"interest": 100, "principal": 2900}')$q$,
  '22023');

select public.set_vehicle_financing_installment_composition(pg_temp.iid('U', 2), 2900, 100);
select pg_temp.expect('5.23 composição informada depois (sem pagamento) passa a gerar custo',
  (select financial_cost_amount = 100 from public.vehicle_financing_monthly_cost
       where financing_id = pg_temp.fid('U') and month = date '2026-02-01'));

-- SAC: pagamento integral da parcela 2 pela regra legal.
select pg_temp.expect('5.24 SAC: parcela 2 paga com juros 20 e amortização 1.000',
  (select applied_interest = 20 and applied_principal = 1000 and unapplied_amount = 0
   from public.register_vehicle_financing_payment(pg_temp.iid('S', 2), date '2026-02-20', 1020, 's2')));

-- C: ordem definida em cláusula contratual.
insert into pg_temp._vf_ids values ('C', public.create_vehicle_financing(
  pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'C', 1, 1000, 900, date '2026-04-10',
    '{"payment_allocation_rule": "contract_clause", "allocation_clause_text": "Cláusula 7: encargos, juros e depois principal"}'),
  '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001", "start_date": "2026-04-01"}]',
  '[{"number": 1, "due_date": "2026-04-10", "principal_amount": 900, "interest_amount": 50, "charges_amount": 50, "total_amount": 1000, "composition_source": "informed"}]'));
set constraints all immediate;
set constraints all deferred;

select pg_temp.expect_error('5.25 cláusula contratual: pagamento sem a aplicação informada é recusado',
  $q$select public.register_vehicle_financing_payment(pg_temp.iid('C', 1), date '2026-04-10', 1000, 'c1-no')$q$,
  '22023');

select pg_temp.expect('5.26 cláusula contratual: aplicação informada conforme a cláusula é aceita',
  (select allocation_source = 'creditor_statement' and applied_charges = 50 and applied_interest = 50 and applied_principal = 900
   from public.register_vehicle_financing_payment(pg_temp.iid('C', 1), date '2026-04-10', 1000, 'c1', 0,
     '{"charges": 50, "interest": 50, "principal": 900}')));

-- ---------------------------------------------------------------------------
-- 6. Views de custo e saldo
-- ---------------------------------------------------------------------------

select pg_temp.expect('6.1 custo mensal de M dividido 60/40: juros + encargos = 90,00 e 60,00',
  (select array_agg(financial_cost_amount order by share_percent desc) = array[90.00, 60.00]::numeric[]
   from public.vehicle_financing_monthly_cost where financing_id = pg_temp.fid('M')));

select pg_temp.expect('6.2 amortização de M fica separada do custo: 510,00 e 340,00',
  (select array_agg(principal_amount order by share_percent desc) = array[510.00, 340.00]::numeric[]
   from public.vehicle_financing_monthly_cost where financing_id = pg_temp.fid('M')));

select pg_temp.expect('6.3 composição desconhecida não gera custo financeiro, só valor não informado',
  (select financial_cost_amount = 0 and principal_amount = 0 and unknown_composition_total = 3000
   from public.vehicle_financing_monthly_cost where financing_id = pg_temp.fid('U') and month = date '2026-01-01'));

select pg_temp.expect('6.4 encargo de atraso estornado não deixa custo em janeiro para P',
  (select coalesce(sum(late_charges_amount), 0) = 0
   from public.vehicle_financing_monthly_cost
   where financing_id = pg_temp.fid('P') and month = date '2026-01-01'));

select pg_temp.expect('6.5 saldo devedor de Q zerado; de U, com composição parcial, só saldo nominal',
  (select outstanding_principal = 0 and composition_known
   from public.vehicle_financing_balances where financing_id = pg_temp.fid('Q'))
  and (select outstanding_principal is null and not composition_known and remaining_nominal = 3000
   from public.vehicle_financing_balances where financing_id = pg_temp.fid('U')));

select pg_temp.expect('6.6 parcela vencida é derivada na view (P2 vence em 10/02/2026)',
  (select is_overdue and days_overdue > 0
   from public.vehicle_financing_installment_status
   where financing_id = pg_temp.fid('P') and number = 2));

-- Contrato excluído some de todas as views.
select pg_temp.act_as_owner();
update public.vehicle_financings set deleted_at = now() where id = pg_temp.fid('Q');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001');
select pg_temp.expect('6.7 contrato excluído não aparece em status de parcelas, saldos nem custos',
  (select count(*) = 0 from public.vehicle_financing_installment_status where financing_id = pg_temp.fid('Q'))
  and (select count(*) = 0 from public.vehicle_financing_balances where financing_id = pg_temp.fid('Q'))
  and (select count(*) = 0 from public.vehicle_financing_monthly_cost where financing_id = pg_temp.fid('Q')));

-- ---------------------------------------------------------------------------
-- 7. Nenhuma escrita estrutural fora das RPCs
-- ---------------------------------------------------------------------------

select pg_temp.expect_error('7.1 inserir parcela direto (ex.: nº 4 num contrato de 3) é recusado',
  $q$insert into public.vehicle_financing_installments (company_id, financing_id, number, due_date, total_amount, composition_source)
     values ('fa000000-0000-4000-8000-000000000001', pg_temp.fid('P'), 4, '2026-04-10', 1000, 'unknown')$q$,
  '42501');
select pg_temp.expect_error('7.2 inserir vínculo de veículo direto é recusado',
  $q$insert into public.vehicle_financing_vehicles (company_id, financing_id, vehicle_id, share_percent, start_date)
     values ('fa000000-0000-4000-8000-000000000001', pg_temp.fid('P'), 'fc000000-0000-4000-8000-000000000002', 100, '2026-05-01')$q$,
  '42501');
select pg_temp.expect_error('7.3 inserir pagamento direto (sem RPC) é recusado',
  $q$insert into public.vehicle_financing_payments (company_id, installment_id, kind, payment_date, amount, applied_principal, allocation_source, idempotency_key)
     values ('fa000000-0000-4000-8000-000000000001', pg_temp.iid('P', 3), 'payment', '2026-03-10', 1020.06, 1020.06, 'legal_default', 'direct')$q$,
  '42501');
select pg_temp.expect_error('7.4 gravar no histórico direto é recusado',
  $q$insert into public.vehicle_financing_history (company_id, entity, entity_id, action)
     values ('fa000000-0000-4000-8000-000000000001', 'financing', gen_random_uuid(), 'insert')$q$,
  '42501');
select pg_temp.expect_unchanged('7.5 mudar quantidade de parcelas e valor financiado direto não tem efeito',
  $q$update public.vehicle_financings set installment_count = 48, financed_amount = 1 where id = pg_temp.fid('P')$q$,
  $q$select installment_count = 3 and financed_amount = 3000 from public.vehicle_financings where id = pg_temp.fid('P')$q$);
select pg_temp.expect_unchanged('7.6 trocar contrato 60/40 para "um veículo" direto não tem efeito',
  $q$update public.vehicle_financings set vehicle_split_mode = 'single' where id = pg_temp.fid('M')$q$,
  $q$select vehicle_split_mode = 'percent' from public.vehicle_financings where id = pg_temp.fid('M')$q$);
select pg_temp.expect_unchanged('7.7 alterar juros de parcela paga direto não tem efeito',
  $q$update public.vehicle_financing_installments set interest_amount = 10, principal_amount = 940 where id = pg_temp.iid('M', 1)$q$,
  $q$select interest_amount = 100 from public.vehicle_financing_installments where id = pg_temp.iid('M', 1)$q$);
select pg_temp.expect_unchanged('7.8 excluir parcela direto não tem efeito',
  $q$delete from public.vehicle_financing_installments where id = pg_temp.iid('P', 3)$q$,
  $q$select count(*) = 1 from public.vehicle_financing_installments where id = pg_temp.iid('P', 3)$q$);

-- RPC de dados descritivos aceita só a lista fechada.
select public.update_vehicle_financing_details(pg_temp.fid('P'), '{"title": "Contrato P revisado"}');
select pg_temp.expect('7.9 RPC de dados descritivos altera o título',
  (select title = 'Contrato P revisado' from public.vehicle_financings where id = pg_temp.fid('P')));
select pg_temp.expect_error('7.10 RPC de dados descritivos recusa campo estrutural',
  $q$select public.update_vehicle_financing_details(pg_temp.fid('P'), '{"installment_count": 48}')$q$,
  '22023');

-- O dono do banco também esbarra na trava estrutural do contrato.
select pg_temp.act_as_owner();
select pg_temp.expect_error('7.11 nem o dono do banco altera dado estrutural de contrato',
  $q$update public.vehicle_financings set installment_count = 48 where id = pg_temp.fid('P')$q$, '42501');
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001');

-- Cancelamento de contrato.
insert into pg_temp._vf_ids values ('X', public.create_vehicle_financing(
  pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'X', 2, 500, 1000, date '2026-05-10'),
  '[{"vehicle_id": "fc000000-0000-4000-8000-000000000002", "start_date": "2026-05-01"}]',
  '[{"number": 1, "due_date": "2026-05-10", "total_amount": 500, "composition_source": "unknown"},
    {"number": 2, "due_date": "2026-06-10", "total_amount": 500, "composition_source": "unknown"}]'));
set constraints all immediate;
set constraints all deferred;

select public.cancel_vehicle_financing(pg_temp.fid('X'), 'cadastro em duplicidade');
select pg_temp.expect('7.12 contrato sem pagamento é cancelado com todas as parcelas',
  (select status = 'cancelled' from public.vehicle_financings where id = pg_temp.fid('X'))
  and (select bool_and(status = 'cancelled') from public.vehicle_financing_installments where financing_id = pg_temp.fid('X')));
select pg_temp.expect_error('7.13 contrato com pagamento válido não é cancelado',
  $q$select public.cancel_vehicle_financing(pg_temp.fid('M'), 'teste')$q$, '22023');

select pg_temp.act_as_owner();
select pg_temp.expect_error('7.14 contrato cancelado não volta a ativo',
  $q$update public.vehicle_financings set status = 'active' where id = pg_temp.fid('X')$q$, '42501');

-- ---------------------------------------------------------------------------
-- 8. Histórico, isolamento do DRE e desligamento
-- ---------------------------------------------------------------------------

select pg_temp.expect('8.1 histórico registra contrato, vínculos, parcelas e pagamentos',
  (select count(distinct entity) = 4 from public.vehicle_financing_history));

select pg_temp.expect('8.2 nenhuma operação do módulo grava em financial_entries',
  (select count(*) from public.financial_entries) = (select n from pg_temp._vf_entries_before));

-- Desligar a empresa esconde tudo de novo.
delete from public.company_enabled_modules where company_id = 'fa000000-0000-4000-8000-000000000001';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001');
select pg_temp.expect('8.3 desligar a empresa esconde contratos, parcelas e custos',
  (select count(*) = 0 from public.vehicle_financings)
  and (select count(*) = 0 from public.vehicle_financing_monthly_cost));
select pg_temp.expect_error('8.4 empresa desligada não registra pagamento nem com todas as permissões',
  $q$select public.register_vehicle_financing_payment((select inst_s3 from pg_temp._vf_a_ids), date '2026-03-20', 1010, 'off-pay')$q$,
  '42501');

-- ---------------------------------------------------------------------------
-- Resultado
-- ---------------------------------------------------------------------------

select pg_temp.act_as_owner();
select seq, ok, name, detail from pg_temp._vf_results order by seq;

do $$
declare
  v_fail int;
  v_total int;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_total from pg_temp._vf_results;
  raise notice 'vehicle-financing: % casos, % falhas', v_total, v_fail;
  if v_fail > 0 then
    raise exception '% caso(s) falharam', v_fail using errcode = 'P0A35';
  end if;
end;
$$;

rollback;
