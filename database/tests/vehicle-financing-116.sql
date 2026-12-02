-- FleetControl — teste comportamental da migration 116 (financiamentos, etapa 5:
-- Fluxo de Caixa, duplicidades para a Conciliação e proteções de exclusão)
-- Rodar SOMENTE em PostgreSQL local e isolado, com as migrations aplicadas
-- (database/tests/support/local-supabase-shim.sql + 001..116), como superusuário:
--   psql -v ON_ERROR_STOP=1 -f database/tests/vehicle-financing-116.sql
-- Deve passar nos dois modos: sem e com os privilégios padrão de um projeto
-- Supabase. A concorrência (duas sessões) fica em
-- database/tests/vehicle-financing-116-concurrency.sh.
-- Tudo roda numa transação desfeita no fim; nenhum dado permanece.

begin;

create temp table _t_results (
  seq     serial,
  name    text not null,
  ok      boolean not null,
  detail  text
);
grant all on _t_results to public;
grant all on sequence _t_results_seq_seq to public;

create function pg_temp.expect(p_name text, p_ok boolean, p_detail text default null)
returns void
language sql
as $$
  insert into pg_temp._t_results (name, ok, detail)
  values (p_name, coalesce(p_ok, false), p_detail);
$$;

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

-- Executa p_sql e exige sucesso (sem erro).
create function pg_temp.expect_ok(p_name text, p_sql text)
returns void
language plpgsql
as $$
begin
  begin
    execute p_sql;
    perform pg_temp.expect(p_name, true);
  exception when others then
    perform pg_temp.expect(p_name, false, sqlstate || ': ' || sqlerrm);
  end;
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

-- Contrato com n parcelas mensais de composição desconhecida, num veículo.
create function pg_temp.new_contract(
  p_company uuid, p_request text, p_vehicle uuid, p_first date, p_count int, p_amount numeric,
  p_link_start date default null
)
returns uuid
language plpgsql
as $$
declare
  v_inst jsonb := '[]'::jsonb;
  v_id uuid;
begin
  for k in 1..p_count loop
    v_inst := v_inst || jsonb_build_object(
      'number', k,
      'due_date', (p_first + make_interval(months => k - 1))::date,
      'total_amount', p_amount,
      'composition_source', 'unknown');
  end loop;
  v_id := public.create_vehicle_financing(
    jsonb_build_object(
      'company_id', p_company, 'creation_request_id', p_request,
      'creditor_name', 'Banco Teste', 'contract_number', p_request, 'title', 'Contrato ' || p_request,
      'contract_date', p_first - 30, 'first_due_date', p_first,
      'installment_count', p_count, 'installment_amount', p_amount,
      'financed_amount', p_amount * p_count),
    jsonb_build_array(
      jsonb_build_object('vehicle_id', p_vehicle)
      || case when p_link_start is null then '{}'::jsonb
              else jsonb_build_object('start_date', p_link_start) end),
    v_inst);
  insert into pg_temp._t_ids values (p_request, v_id);
  return v_id;
end;
$$;

create temp table _t_ids (name text primary key, id uuid);
grant all on _t_ids to public;

create function pg_temp.fid(p_name text) returns uuid language sql as $$
  select id from pg_temp._t_ids where name = p_name;
$$;
create function pg_temp.iid(p_name text, p_number int) returns uuid language sql as $$
  select i.id from public.vehicle_financing_installments i
  where i.financing_id = (select id from pg_temp._t_ids where name = p_name) and i.number = p_number;
$$;

-- Fluxo de Caixa como a 108 definia (referência de paridade).
create temp view _cf108 as
with moved as (
  select distinct m.financial_entry_id
  from public.financial_entry_movements m
)
select
  fe.id::text as line_id, fe.id as financial_entry_id, null::uuid as movement_id, fe.company_id,
  fe.entry_type, fe.entry_status as line_status, fe.source_module, fe.description, fe.supplier,
  fe.client, fe.due_date, fe.deleted_at,
  case
    when fe.entry_status = 'paid' and fe.paid_at is not null then (fe.paid_at)::date
    else coalesce(fe.due_date, fe.entry_date)
  end as movement_date,
  case
    when fe.entry_status = 'paid' and fe.paid_amount is not null then fe.paid_amount
    else fe.amount
  end as line_amount
from public.financial_entries fe
where not exists (select 1 from moved where moved.financial_entry_id = fe.id)
union all
select m.id::text, fe.id, m.id, fe.company_id, fe.entry_type, 'paid'::public.financial_entry_status,
  fe.source_module, fe.description, fe.supplier, fe.client, fe.due_date, fe.deleted_at, m.movement_date,
  case when m.kind = 'receipt' then m.amount else -m.amount end
from public.financial_entry_movements m
inner join public.financial_entries fe on fe.id = m.financial_entry_id and fe.company_id = m.company_id
where m.kind in ('receipt', 'receipt_reversal')
union all
select fe.id::text || ':open', fe.id, null::uuid, fe.company_id, fe.entry_type, fe.entry_status,
  fe.source_module, fe.description, fe.supplier, fe.client, fe.due_date, fe.deleted_at,
  coalesce(fe.due_date, fe.entry_date), fe.amount + fe.adjustment_total - coalesce(fe.paid_amount, 0)
from public.financial_entries fe
where exists (select 1 from moved where moved.financial_entry_id = fe.id)
  and fe.entry_status in ('pending', 'overdue')
  and fe.amount + fe.adjustment_total - coalesce(fe.paid_amount, 0) > 0;

create function pg_temp.cash_flow_matches_108() returns boolean language sql as $$
  select not exists (
      (select * from public.financial_cash_flow_lines where source_module is distinct from 'vehicle_financing')
      except all
      (select * from pg_temp._cf108))
    and not exists (
      (select * from pg_temp._cf108)
      except all
      (select * from public.financial_cash_flow_lines where source_module is distinct from 'vehicle_financing'));
$$;

-- ---------------------------------------------------------------------------
-- 0. Estrutura e privilégios
-- ---------------------------------------------------------------------------

select pg_temp.expect('0.1 colunas da view do Fluxo de Caixa iguais às da 108',
  (select string_agg(attname || ' ' || format_type(atttypid, atttypmod), ', ' order by attnum)
   from pg_attribute where attrelid = 'public.financial_cash_flow_lines'::regclass and attnum > 0)
  = 'line_id text, financial_entry_id uuid, movement_id uuid, company_id uuid, entry_type financial_entry_type, '
    || 'line_status financial_entry_status, source_module text, description text, supplier text, client text, '
    || 'due_date date, deleted_at timestamp with time zone, movement_date date, line_amount numeric');

select pg_temp.expect('0.2 view continua security_invoker; só SELECT para authenticated e service_role; anon nada',
  (select 'security_invoker=true' = any (reloptions) from pg_class where oid = 'public.financial_cash_flow_lines'::regclass)
  and has_table_privilege('authenticated', 'public.financial_cash_flow_lines', 'select')
  and not has_table_privilege('authenticated', 'public.financial_cash_flow_lines', 'insert')
  and has_table_privilege('service_role', 'public.financial_cash_flow_lines', 'select')
  and not has_table_privilege('anon', 'public.financial_cash_flow_lines', 'select'));

select pg_temp.expect('0.3 duplicidades: EXECUTE só para authenticated',
  has_function_privilege('authenticated', 'public.vehicle_financing_duplicate_candidates(uuid, date, date, integer)', 'execute')
  and not has_function_privilege('anon', 'public.vehicle_financing_duplicate_candidates(uuid, date, date, integer)', 'execute')
  and not has_function_privilege('service_role', 'public.vehicle_financing_duplicate_candidates(uuid, date, date, integer)', 'execute'));

select pg_temp.expect('0.4 funções de gatilho sem EXECUTE para anon, authenticated e service_role',
  not exists (
    select 1
    from (values ('public.vehicle_financing_guard_vehicle_soft_delete()'),
                 ('public.vehicle_financing_check_parent_company()'),
                 ('public.vehicle_financing_payments_append_only()')) f(sig)
    cross join (values ('anon'), ('authenticated'), ('service_role')) r(role)
    where has_function_privilege(r.role, f.sig, 'execute')));

select pg_temp.expect('0.5 reset HML continua sem EXECUTE para anon, authenticated e service_role',
  not has_function_privilege('anon', 'public.hml_reset_company_business_data(uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.hml_reset_company_business_data(uuid, text)', 'execute')
  and not has_function_privilege('service_role', 'public.hml_reset_company_business_data(uuid, text)', 'execute'));

select pg_temp.expect('0.6 gatilho de exclusão lógica existe só para deleted_at, com condição',
  (select count(*) = 1 from pg_trigger
   where tgrelid = 'public.vehicles'::regclass and tgname = 'vehicles_guard_financing_soft_delete'
     and not tgisinternal and tgqual is not null and tgattr::text <> ''));

-- ---------------------------------------------------------------------------
-- Cenário
-- ---------------------------------------------------------------------------
-- Empresa A (módulo habilitado) e B (não habilitada).
-- uAdm: financiamentos:* + financeiro:read + vehicles:read/update na A.
-- uFin: financeiro:read + vehicles:read/update na A (sem financiamentos).
-- uB: financiamentos:* + financeiro:read na B.

insert into auth.users (id, email, raw_user_meta_data) values
  ('e5100000-0000-4000-8000-000000000001', 'adm@e5.test', '{"full_name": "Adm A"}'),
  ('e5200000-0000-4000-8000-000000000001', 'fin@e5.test', '{"full_name": "Fin A"}'),
  ('e5300000-0000-4000-8000-000000000001', 'b@e5.test',   '{"full_name": "Adm B"}');

insert into public.companies (id, legal_name, tax_id, slug, email) values
  ('e5a00000-0000-4000-8000-000000000001', 'Empresa E5 A', 'E5-TAX-A', 'e5-empresa-a', 'a@e5.test'),
  ('e5b00000-0000-4000-8000-000000000001', 'Empresa E5 B', 'E5-TAX-B', 'e5-empresa-b', 'b@e5.test');

select pg_temp.add_member('e5a00000-0000-4000-8000-000000000001', 'e5100000-0000-4000-8000-000000000001', 'E5 Adm',
  array['financiamentos:read', 'financiamentos:create', 'financiamentos:update', 'financiamentos:delete',
        'financeiro:read', 'vehicles:read', 'vehicles:update']);
select pg_temp.add_member('e5a00000-0000-4000-8000-000000000001', 'e5200000-0000-4000-8000-000000000001', 'E5 Fin',
  array['financeiro:read', 'vehicles:read', 'vehicles:update']);
select pg_temp.add_member('e5b00000-0000-4000-8000-000000000001', 'e5300000-0000-4000-8000-000000000001', 'E5 Adm',
  array['financiamentos:read', 'financiamentos:create', 'financiamentos:update', 'financiamentos:delete',
        'financeiro:read']);

insert into public.vehicles (id, company_id, plate, vehicle_type) values
  ('e5c00000-0000-4000-8000-000000000001', 'e5a00000-0000-4000-8000-000000000001', 'E5A0001', 'truck'),
  ('e5c00000-0000-4000-8000-000000000002', 'e5a00000-0000-4000-8000-000000000001', 'E5A0002', 'truck'),
  ('e5c00000-0000-4000-8000-000000000003', 'e5a00000-0000-4000-8000-000000000001', 'E5A0003', 'truck'),
  ('e5c00000-0000-4000-8000-000000000004', 'e5a00000-0000-4000-8000-000000000001', 'E5A0004', 'truck'),
  ('e5c00000-0000-4000-8000-000000000005', 'e5a00000-0000-4000-8000-000000000001', 'E5A0005', 'truck'),
  ('e5c00000-0000-4000-8000-000000000006', 'e5a00000-0000-4000-8000-000000000001', 'E5A0006', 'truck'),
  ('e5c00000-0000-4000-8000-000000000007', 'e5a00000-0000-4000-8000-000000000001', 'E5A0007', 'truck'),
  ('e5d00000-0000-4000-8000-000000000001', 'e5b00000-0000-4000-8000-000000000001', 'E5B0001', 'truck');

-- Lançamentos atuais (sem financiamento) para a paridade com a 108.
insert into public.financial_entries (company_id, entry_type, entry_status, amount, source_module, vehicle_id, due_date, description)
values
  ('e5a00000-0000-4000-8000-000000000001', 'expense', 'pending', 1000, 'accounts_payable',
   'e5c00000-0000-4000-8000-000000000001', '2026-03-15', 'Parcela do caminhão lançada à mão'),
  ('e5a00000-0000-4000-8000-000000000001', 'expense', 'pending', 999, 'accounts_payable',
   'e5c00000-0000-4000-8000-000000000001', '2026-03-15', 'Valor diferente'),
  ('e5a00000-0000-4000-8000-000000000001', 'expense', 'pending', 1000, 'accounts_payable',
   'e5c00000-0000-4000-8000-000000000002', '2026-03-15', 'Outro veículo'),
  ('e5a00000-0000-4000-8000-000000000001', 'expense', 'pending', 1000, 'accounts_payable',
   'e5c00000-0000-4000-8000-000000000001', '2026-04-15', 'Outro mês'),
  ('e5a00000-0000-4000-8000-000000000001', 'expense', 'cancelled', 1000, 'accounts_payable',
   'e5c00000-0000-4000-8000-000000000001', '2026-03-15', 'Cancelado'),
  ('e5a00000-0000-4000-8000-000000000001', 'expense', 'pending', 1000, 'fuel',
   'e5c00000-0000-4000-8000-000000000001', '2026-03-15', 'Combustível'),
  ('e5a00000-0000-4000-8000-000000000001', 'revenue', 'paid', 5000, 'accounts_receivable',
   null, '2026-03-01', 'Recebimento');

create temp table _t_cf_before as
select md5(string_agg(t::text, '|' order by t::text)) as h, count(*) as n
from public.financial_cash_flow_lines t;
grant select on _t_cf_before to public;

select pg_temp.expect('1.1 sem contratos: Fluxo de Caixa idêntico ao da 108',
  pg_temp.cash_flow_matches_108());

insert into public.company_enabled_modules (company_id, module_code, notes)
values ('e5a00000-0000-4000-8000-000000000001', 'vehicle_financing', 'teste e5');

-- ---------------------------------------------------------------------------
-- 2. Contratos, pagamentos e linhas de caixa
-- ---------------------------------------------------------------------------
-- C1: veículo 1, 3 parcelas de 1.000 (jan–mar/2026).
--   parcela 1 paga com 10 de atraso (1.010); parcela 2 paga e estornada.
-- C2: veículo 2, vínculo a partir de 2027-01-01, 1 parcela em 2027-01-10.
-- C3: veículo 5, cancelado. C4: veículo 3 até jan/2026, veículo 4 depois.
-- C5: veículo 6, contrato excluído logicamente.

select pg_temp.act_as('e5100000-0000-4000-8000-000000000001');
select pg_temp.new_contract('e5a00000-0000-4000-8000-000000000001', 'C1', 'e5c00000-0000-4000-8000-000000000001', date '2026-01-10', 3, 1000);
select pg_temp.new_contract('e5a00000-0000-4000-8000-000000000001', 'C2', 'e5c00000-0000-4000-8000-000000000002', date '2027-01-10', 1, 700, date '2027-01-01');
select pg_temp.new_contract('e5a00000-0000-4000-8000-000000000001', 'C3', 'e5c00000-0000-4000-8000-000000000005', date '2026-01-10', 1, 300);
select pg_temp.new_contract('e5a00000-0000-4000-8000-000000000001', 'C4', 'e5c00000-0000-4000-8000-000000000003', date '2026-01-10', 2, 400, date '2025-12-01');
select pg_temp.new_contract('e5a00000-0000-4000-8000-000000000001', 'C5', 'e5c00000-0000-4000-8000-000000000006', date '2026-01-10', 1, 200);
set constraints all immediate;
set constraints all deferred;

select public.register_vehicle_financing_payment(pg_temp.iid('C1', 1), date '2026-01-12', 1010, 'e5-p1', 10);
select public.register_vehicle_financing_payment(pg_temp.iid('C1', 2), date '2026-02-10', 1000, 'e5-p2');
select public.reverse_vehicle_financing_payment(
  (select id from public.vehicle_financing_payments where idempotency_key = 'e5-p2'),
  'teste de estorno', 'e5-p2-rev', date '2026-02-20');
select public.cancel_vehicle_financing(pg_temp.fid('C3'), 'teste');
select public.replace_vehicle_financing_links(pg_temp.fid('C4'), date '2026-02-01',
  '[{"vehicle_id": "e5c00000-0000-4000-8000-000000000004", "share_percent": 100}]');
set constraints all immediate;
set constraints all deferred;

select pg_temp.act_as_owner();
update public.vehicle_financings set deleted_at = now() where id = pg_temp.fid('C5');

select pg_temp.act_as('e5100000-0000-4000-8000-000000000001');

select pg_temp.expect('2.1 linhas do financiamento: origem vehicle_financing, sem lançamento nem movimento financeiro',
  (select count(*) > 0 and bool_and(financial_entry_id is null and movement_id is null and entry_type = 'expense')
   from public.financial_cash_flow_lines where source_module = 'vehicle_financing'));

select pg_temp.expect('2.2 pagamento com atraso: saída de 1.010 na data do pagamento',
  (select count(*) = 1 and min(line_amount) = 1010 and min(movement_date) = date '2026-01-12'
     and bool_and(line_status = 'paid')
   from public.financial_cash_flow_lines
   where line_id like 'vf:' || pg_temp.fid('C1') || ':' || pg_temp.iid('C1', 1) || ':payment:%'));

select pg_temp.expect('2.3 pagamento e estorno: +1.000 em 10/02 e −1.000 em 20/02 (descrição marca o estorno)',
  (select array_agg(line_amount::text || '@' || movement_date::text order by movement_date)
     = array['1000.00@2026-02-10', '-1000.00@2026-02-20']
     and bool_or(description like '% · estorno')
   from public.financial_cash_flow_lines
   where line_id like 'vf:' || pg_temp.fid('C1') || ':' || pg_temp.iid('C1', 2) || ':payment:%'));

select pg_temp.expect('2.4 parcelas em aberto do C1: 2 e 3, 1.000 cada, na data de vencimento e vencidas',
  (select array_agg(line_id order by movement_date) = array[
       'vf:' || pg_temp.fid('C1') || ':' || pg_temp.iid('C1', 2) || ':open',
       'vf:' || pg_temp.fid('C1') || ':' || pg_temp.iid('C1', 3) || ':open']
     and bool_and(line_amount = 1000 and line_status = 'overdue')
     and min(movement_date) = date '2026-02-10'
   from public.financial_cash_flow_lines
   where line_id like 'vf:' || pg_temp.fid('C1') || ':%:open'));

select pg_temp.expect('2.5 parcela futura em aberto fica pendente (não vencida)',
  (select count(*) = 1 and min(line_status::text) = 'pending' and min(line_amount) = 700
   from public.financial_cash_flow_lines where line_id like 'vf:' || pg_temp.fid('C2') || ':%'));

select pg_temp.expect('2.6 contrato cancelado não projeta parcela em aberto',
  not exists (select 1 from public.financial_cash_flow_lines where line_id like 'vf:' || pg_temp.fid('C3') || ':%'));

select pg_temp.expect('2.7 contrato excluído logicamente: linhas com deleted_at (as telas filtram deleted_at nulo)',
  (select count(*) = 1 and bool_and(deleted_at is not null)
   from public.financial_cash_flow_lines where line_id like 'vf:' || pg_temp.fid('C5') || ':%'));

select pg_temp.expect('2.8 caixa pago do C1 = pagamentos − estornos = 1.010',
  (select sum(line_amount) = 1010 from public.financial_cash_flow_lines
   where line_id like 'vf:' || pg_temp.fid('C1') || ':%' and line_status = 'paid'));

select pg_temp.expect('2.9 descrição traz contrato e parcela; fornecedor = credor; cliente nulo',
  (select bool_and(description like 'Contrato C1 · parcela _/3%' and supplier = 'Banco Teste' and client is null)
   from public.financial_cash_flow_lines where line_id like 'vf:' || pg_temp.fid('C1') || ':%'));

select pg_temp.act_as_owner();
select pg_temp.expect('2.10 com contratos: as linhas atuais continuam idênticas às da 108',
  pg_temp.cash_flow_matches_108());
select pg_temp.expect('2.11 nada do módulo em financial_entries',
  (select count(*) = 7 from public.financial_entries where company_id = 'e5a00000-0000-4000-8000-000000000001'));

-- RLS (security_invoker): só quem tem financiamentos:read na empresa habilitada.
select pg_temp.act_as('e5200000-0000-4000-8000-000000000001');
select pg_temp.expect('2.12 sem financiamentos:read: nenhuma linha do módulo, lançamentos atuais visíveis',
  not exists (select 1 from public.financial_cash_flow_lines where source_module = 'vehicle_financing')
  and exists (select 1 from public.financial_cash_flow_lines where source_module = 'accounts_payable'));

select pg_temp.act_as('e5300000-0000-4000-8000-000000000001');
select pg_temp.expect('2.13 usuário de outra empresa não vê linhas da A',
  not exists (select 1 from public.financial_cash_flow_lines
              where company_id = 'e5a00000-0000-4000-8000-000000000001'));

select pg_temp.act_as_owner();
delete from public.company_enabled_modules where company_id = 'e5a00000-0000-4000-8000-000000000001';
select pg_temp.act_as('e5100000-0000-4000-8000-000000000001');
select pg_temp.expect('2.14 módulo desabilitado: nenhuma linha do módulo, nem para quem tinha acesso',
  not exists (select 1 from public.financial_cash_flow_lines where source_module = 'vehicle_financing'));
select pg_temp.act_as_owner();
insert into public.company_enabled_modules (company_id, module_code, notes)
values ('e5a00000-0000-4000-8000-000000000001', 'vehicle_financing', 'teste e5');

-- ---------------------------------------------------------------------------
-- 3. Duplicidades (Conciliação)
-- ---------------------------------------------------------------------------

select pg_temp.act_as('e5100000-0000-4000-8000-000000000001');

select pg_temp.expect('3.1 só a conta manual do mesmo veículo, mesmo valor e mesmo mês',
  (select count(*) = 1
     and min(entry_description) = 'Parcela do caminhão lançada à mão'
     and min(installment_number) = 3
     and min(vehicle_plate) = 'E5A0001'
     and min(financing_id::text) = pg_temp.fid('C1')::text
   from public.vehicle_financing_duplicate_candidates('e5a00000-0000-4000-8000-000000000001')));

select pg_temp.expect('3.2 período pelo vencimento da parcela (fora do período: nada)',
  (select count(*) = 0 from public.vehicle_financing_duplicate_candidates(
     'e5a00000-0000-4000-8000-000000000001', date '2026-04-01', date '2026-12-31'))
  and (select count(*) = 1 from public.vehicle_financing_duplicate_candidates(
     'e5a00000-0000-4000-8000-000000000001', date '2026-03-01', date '2026-03-31')));

select pg_temp.act_as_owner();
update public.financial_entries set is_system_generated = true
where description = 'Parcela do caminhão lançada à mão';
select pg_temp.act_as('e5100000-0000-4000-8000-000000000001');
select pg_temp.expect('3.3 lançamento gerado pelo sistema não é apontado',
  (select count(*) = 0 from public.vehicle_financing_duplicate_candidates('e5a00000-0000-4000-8000-000000000001')));
select pg_temp.act_as_owner();
update public.financial_entries set is_system_generated = false
where description = 'Parcela do caminhão lançada à mão';

select pg_temp.act_as('e5200000-0000-4000-8000-000000000001');
select pg_temp.expect_error('3.4 sem financiamentos:read: recusado',
  $q$select * from public.vehicle_financing_duplicate_candidates('e5a00000-0000-4000-8000-000000000001')$q$, '42501');

select pg_temp.act_as('e5300000-0000-4000-8000-000000000001');
select pg_temp.expect_error('3.5 usuário de outra empresa: recusado',
  $q$select * from public.vehicle_financing_duplicate_candidates('e5a00000-0000-4000-8000-000000000001')$q$, '42501');
select pg_temp.expect_error('3.6 empresa sem o módulo habilitado: recusado',
  $q$select * from public.vehicle_financing_duplicate_candidates('e5b00000-0000-4000-8000-000000000001')$q$, '42501');

-- ---------------------------------------------------------------------------
-- 4. Exclusão lógica de veículo
-- ---------------------------------------------------------------------------

select pg_temp.act_as_owner();

select pg_temp.expect_error('4.1 vínculo vigente com contrato ativo: exclusão recusada até para o dono do banco',
  $q$update public.vehicles set deleted_at = now() where id = 'e5c00000-0000-4000-8000-000000000001'$q$, '23503');

select pg_temp.expect_error('4.2 vínculo futuro com contrato ativo: exclusão recusada',
  $q$update public.vehicles set deleted_at = now() where id = 'e5c00000-0000-4000-8000-000000000002'$q$, '23503');

select pg_temp.expect_error('4.3 veículo que entrou no contrato por troca: exclusão recusada',
  $q$update public.vehicles set deleted_at = now() where id = 'e5c00000-0000-4000-8000-000000000004'$q$, '23503');

select pg_temp.expect_ok('4.4 vínculo encerrado no passado: exclusão permitida',
  $q$update public.vehicles set deleted_at = now() where id = 'e5c00000-0000-4000-8000-000000000003'$q$);

select pg_temp.expect_ok('4.5 só contrato cancelado: exclusão permitida',
  $q$update public.vehicles set deleted_at = now() where id = 'e5c00000-0000-4000-8000-000000000005'$q$);

select pg_temp.expect_ok('4.6 só contrato excluído logicamente: exclusão permitida',
  $q$update public.vehicles set deleted_at = now() where id = 'e5c00000-0000-4000-8000-000000000006'$q$);

select pg_temp.expect_ok('4.7 veículo sem financiamento: exclusão permitida',
  $q$update public.vehicles set deleted_at = now() where id = 'e5c00000-0000-4000-8000-000000000007'$q$);

select pg_temp.expect_ok('4.8 outras alterações do veículo financiado continuam livres',
  $q$update public.vehicles set plate = 'E5A0X01' where id = 'e5c00000-0000-4000-8000-000000000001'$q$);

-- Quem exclui sem financiamentos:read: a RLS esconderia os vínculos, mas o
-- gatilho é SECURITY DEFINER e não depende dela.
select pg_temp.act_as('e5200000-0000-4000-8000-000000000001');
select pg_temp.expect_error('4.9 usuário sem acesso ao módulo também é barrado (sem revelar o contrato)',
  $q$update public.vehicles set deleted_at = now() where id = 'e5c00000-0000-4000-8000-000000000001'$q$, '23503');
select pg_temp.expect('4.10 mensagem sem o título do contrato',
  (select bool_and(detail not like '%Contrato C1%') from pg_temp._t_results where name like '4.9 %'));

select pg_temp.act_as_owner();
delete from public.company_enabled_modules where company_id = 'e5a00000-0000-4000-8000-000000000001';
select pg_temp.expect_error('4.11 módulo desabilitado depois: a proteção continua',
  $q$update public.vehicles set deleted_at = now() where id = 'e5c00000-0000-4000-8000-000000000001'$q$, '23503');
insert into public.company_enabled_modules (company_id, module_code, notes)
values ('e5a00000-0000-4000-8000-000000000001', 'vehicle_financing', 'teste e5');

select pg_temp.expect('4.12 veículo protegido continua ativo',
  (select deleted_at is null from public.vehicles where id = 'e5c00000-0000-4000-8000-000000000001'));

select pg_temp.act_as('e5100000-0000-4000-8000-000000000001');
select pg_temp.expect_error('4.13 vínculo novo com veículo excluído é recusado',
  $q$select public.replace_vehicle_financing_links(pg_temp.fid('C1'), date '2026-12-01',
       '[{"vehicle_id": "e5c00000-0000-4000-8000-000000000007", "share_percent": 100}]')$q$,
  '23503');

-- ---------------------------------------------------------------------------
-- 5. Pagamentos continuam somente-inclusão
-- ---------------------------------------------------------------------------

select pg_temp.act_as_owner();
select pg_temp.expect_error('5.1 DELETE direto de pagamento (dono do banco) é recusado',
  $q$delete from public.vehicle_financing_payments where idempotency_key = 'e5-p1'$q$, '42501');

select set_config('app.allow_hml_company_reset', 'HML_RESET_COMPANY_BUSINESS', true);
select set_config('app.hml_expected_project_ref', 'aobfjjaucdrwybebosxm', true);
select pg_temp.expect_error('5.2 GUCs do reset não liberam DELETE fora da empresa HML',
  $q$delete from public.vehicle_financing_payments where idempotency_key = 'e5-p1'$q$, '42501');
select pg_temp.expect_error('5.3 GUCs do reset não liberam UPDATE',
  $q$update public.vehicle_financing_payments set notes = 'x' where idempotency_key = 'e5-p1'$q$, '42501');
select set_config('app.allow_hml_company_reset', '', true);
select set_config('app.hml_expected_project_ref', '', true);

-- ---------------------------------------------------------------------------
-- 6. Reset da empresa HML com dados do módulo
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_user_meta_data) values
  ('e5900000-0000-4000-8000-000000000001', 'hml@e5.test', '{"full_name": "HML"}');
insert into public.companies (id, legal_name, tax_id, slug, email)
values ('451a7940-a56b-425f-ae5f-e493d536591f', 'Primeira Empresa', 'E5-TAX-P', 'primeira-empresa', 'p@e5.test');
insert into public.branches (company_id, name, code, is_headquarters)
select '451a7940-a56b-425f-ae5f-e493d536591f', 'Matriz', 'HQ', true
where not exists (
  select 1 from public.branches
  where company_id = '451a7940-a56b-425f-ae5f-e493d536591f' and is_headquarters
);
select public.seed_cost_centers_for_company('451a7940-a56b-425f-ae5f-e493d536591f');
select public.seed_positions_for_company('451a7940-a56b-425f-ae5f-e493d536591f');
select public.seed_financial_defaults_for_company('451a7940-a56b-425f-ae5f-e493d536591f', null);
insert into public.roles (company_id, name, is_system)
select '451a7940-a56b-425f-ae5f-e493d536591f', 'Super Admin', true
where not exists (
  select 1 from public.roles
  where company_id = '451a7940-a56b-425f-ae5f-e493d536591f' and name = 'Super Admin'
);
insert into public.role_permissions (role_id, permission_id, company_id)
select r.id, p.id, r.company_id
from public.roles r cross join public.permissions p
where r.company_id = '451a7940-a56b-425f-ae5f-e493d536591f' and r.name = 'Super Admin'
  and p.code like 'financiamentos:%'
on conflict do nothing;
insert into public.company_members (company_id, profile_id, role_id)
select r.company_id, 'e5900000-0000-4000-8000-000000000001', r.id
from public.roles r
where r.company_id = '451a7940-a56b-425f-ae5f-e493d536591f' and r.name = 'Super Admin';
insert into public.suppliers (id, company_id, corporate_name)
values ('e5f00000-0000-4000-8000-000000000001', '451a7940-a56b-425f-ae5f-e493d536591f', 'Banco HML');
insert into public.vehicles (id, company_id, plate, vehicle_type) values
  ('e5e00000-0000-4000-8000-000000000001', '451a7940-a56b-425f-ae5f-e493d536591f', 'HML0001', 'truck'),
  ('e5e00000-0000-4000-8000-000000000002', '451a7940-a56b-425f-ae5f-e493d536591f', 'HML0002', 'truck');
insert into public.company_enabled_modules (company_id, module_code, notes)
values ('451a7940-a56b-425f-ae5f-e493d536591f', 'vehicle_financing', 'teste e5');

select pg_temp.act_as('e5900000-0000-4000-8000-000000000001');
select pg_temp.new_contract('451a7940-a56b-425f-ae5f-e493d536591f', 'H1', 'e5e00000-0000-4000-8000-000000000001', date '2026-01-10', 2, 500);
select pg_temp.new_contract('451a7940-a56b-425f-ae5f-e493d536591f', 'H2', 'e5e00000-0000-4000-8000-000000000002', date '2026-01-10', 1, 800);
set constraints all immediate;
set constraints all deferred;
select public.update_vehicle_financing_details(pg_temp.fid('H1'),
  '{"supplier_id": "e5f00000-0000-4000-8000-000000000001"}');
select public.register_vehicle_financing_payment(pg_temp.iid('H1', 1), date '2026-01-10', 500, 'h-p1');
select public.register_vehicle_financing_payment(pg_temp.iid('H1', 2), date '2026-02-10', 500, 'h-p2');
select public.reverse_vehicle_financing_payment(
  (select id from public.vehicle_financing_payments where idempotency_key = 'h-p2'), 'teste', 'h-p2-rev', date '2026-02-11');

-- Renegociação (ainda sem RPC): contrato derivado do H2, gravado como dono.
select pg_temp.act_as_owner();
insert into public.vehicle_financings (company_id, creditor_name, title, contract_date, first_due_date,
  expected_end_date, financed_amount, installment_count, installment_amount, creation_request_id, renegotiated_from_id)
values ('451a7940-a56b-425f-ae5f-e493d536591f', 'Banco HML', 'H2 renegociado', '2026-02-01', '2026-03-10',
  '2026-03-10', 800, 1, 800, 'H2-reneg', pg_temp.fid('H2'));

create temp table _t_other_before as
select
  (select count(*) from public.vehicle_financings where company_id = 'e5a00000-0000-4000-8000-000000000001') as fin,
  (select count(*) from public.vehicle_financing_payments where company_id = 'e5a00000-0000-4000-8000-000000000001') as pay,
  (select count(*) from public.vehicle_financing_history where company_id = 'e5a00000-0000-4000-8000-000000000001') as hist;

select pg_temp.expect('6.1 cenário HML: contratos, vínculos, parcelas, pagamentos, estorno e histórico',
  (select count(*) = 3 from public.vehicle_financings where company_id = '451a7940-a56b-425f-ae5f-e493d536591f')
  and (select count(*) = 3 from public.vehicle_financing_payments where company_id = '451a7940-a56b-425f-ae5f-e493d536591f')
  and (select count(*) > 0 from public.vehicle_financing_history where company_id = '451a7940-a56b-425f-ae5f-e493d536591f'));

select set_config('request.jwt.claims',
  json_build_object('sub', 'e5900000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);

select pg_temp.expect_error('6.2 sem as GUCs, o reset continua recusado',
  $q$select public.hml_reset_company_business_data('451a7940-a56b-425f-ae5f-e493d536591f', 'HML_RESET_COMPANY_BUSINESS')$q$,
  '42501');

select set_config('app.allow_hml_company_reset', 'HML_RESET_COMPANY_BUSINESS', true);
select set_config('app.hml_expected_project_ref', 'aobfjjaucdrwybebosxm', true);

create temp table _t_reset (payload jsonb);
select pg_temp.expect_ok('6.3 reset da empresa HML com dados do módulo conclui',
  $q$insert into pg_temp._t_reset select public.hml_reset_company_business_data('451a7940-a56b-425f-ae5f-e493d536591f', 'HML_RESET_COMPANY_BUSINESS')$q$);

select set_config('app.allow_hml_company_reset', '', true);
select set_config('app.hml_expected_project_ref', '', true);
select pg_temp.act_as_owner();

select pg_temp.expect('6.4 nenhum dado do módulo sobra na empresa HML',
  not exists (select 1 from public.vehicle_financings where company_id = '451a7940-a56b-425f-ae5f-e493d536591f')
  and not exists (select 1 from public.vehicle_financing_vehicles where company_id = '451a7940-a56b-425f-ae5f-e493d536591f')
  and not exists (select 1 from public.vehicle_financing_installments where company_id = '451a7940-a56b-425f-ae5f-e493d536591f')
  and not exists (select 1 from public.vehicle_financing_payments where company_id = '451a7940-a56b-425f-ae5f-e493d536591f')
  and not exists (select 1 from public.vehicle_financing_history where company_id = '451a7940-a56b-425f-ae5f-e493d536591f')
  and not exists (select 1 from public.vehicles where company_id = '451a7940-a56b-425f-ae5f-e493d536591f')
  and not exists (select 1 from public.suppliers where company_id = '451a7940-a56b-425f-ae5f-e493d536591f'));

select pg_temp.expect('6.5 contagens no retorno do reset',
  (select (payload->'deleted'->>'vehicle_financings')::int = 3
      and (payload->'deleted'->>'vehicle_financing_vehicles')::int = 2
      and (payload->'deleted'->>'vehicle_financing_installments')::int = 3
      and (payload->'deleted'->>'vehicle_financing_payments')::int = 3
      and (payload->'deleted'->>'vehicle_financing_history')::int > 0
      and payload->>'status' = 'reset_ok'
   from pg_temp._t_reset), (select payload::text from pg_temp._t_reset));

select pg_temp.expect('6.6 habilitação do módulo (configuração) preservada na empresa HML',
  exists (select 1 from public.company_enabled_modules where company_id = '451a7940-a56b-425f-ae5f-e493d536591f'));

select pg_temp.expect('6.7 reset não toca os dados do módulo de outra empresa',
  (select fin = (select count(*) from public.vehicle_financings where company_id = 'e5a00000-0000-4000-8000-000000000001')
      and pay = (select count(*) from public.vehicle_financing_payments where company_id = 'e5a00000-0000-4000-8000-000000000001')
      and hist = (select count(*) from public.vehicle_financing_history where company_id = 'e5a00000-0000-4000-8000-000000000001')
   from pg_temp._t_other_before));

select pg_temp.expect('6.8 empresa, HQ e membro preservados',
  exists (select 1 from public.companies where id = '451a7940-a56b-425f-ae5f-e493d536591f')
  and exists (select 1 from public.branches where company_id = '451a7940-a56b-425f-ae5f-e493d536591f' and is_headquarters)
  and exists (select 1 from public.company_members where company_id = '451a7940-a56b-425f-ae5f-e493d536591f'));

select pg_temp.expect('6.9 Fluxo de Caixa atual segue idêntico ao da 108 depois de tudo',
  pg_temp.cash_flow_matches_108());

-- ---------------------------------------------------------------------------
-- Resultado
-- ---------------------------------------------------------------------------

select seq, name, ok, detail from _t_results order by seq;

do $$
declare
  v_failed int;
  v_total int;
begin
  select count(*) filter (where not ok), count(*) into v_failed, v_total from pg_temp._t_results;
  if v_failed > 0 then
    raise exception '% de % casos falharam', v_failed, v_total;
  end if;
  raise notice 'vehicle-financing-116: % casos, todos passaram', v_total;
end;
$$;

rollback;
