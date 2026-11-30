-- FleetControl — teste comportamental da migration 115 (Financiamento de Veículos)
-- Rodar SOMENTE em PostgreSQL local e isolado, com as migrations aplicadas
-- (database/tests/support/local-supabase-shim.sql + 001..115), como superusuário:
--   psql -v ON_ERROR_STOP=1 -f database/tests/vehicle-financing.sql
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

-- ---------------------------------------------------------------------------
-- Cenário
-- ---------------------------------------------------------------------------
-- Empresa A e B. uAdm: Super Admin da A (todas as permissões do módulo).
-- uRead: Consulta da A (só leitura). uB: Super Admin da B.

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
-- 1. Catálogo e módulo desligado
-- ---------------------------------------------------------------------------

select pg_temp.expect('1.1 catálogo tem as 4 permissões financiamentos:*',
  (select count(*) = 4 from public.permissions where code like 'financiamentos:%'));

select pg_temp.expect('1.2 módulo começa desligado para a empresa A',
  not public.company_module_enabled('fa000000-0000-4000-8000-000000000001', 'vehicle_financing'));

select pg_temp.act_as('f1000000-0000-4000-8000-000000000001');

select pg_temp.expect_error('1.3 desligado: Super Admin com todas as permissões não cadastra',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'off-1', 1, 1000, 1000, date '2026-01-10'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001"}]',
       '[{"number": 1, "due_date": "2026-01-10", "total_amount": 1000, "composition_source": "unknown"}]')$q$,
  '42501');

select pg_temp.expect_error('1.4 desligado: inserção direta também é recusada pela RLS',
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

-- ---------------------------------------------------------------------------
-- 2. Cadastro de contratos
-- ---------------------------------------------------------------------------

select pg_temp.act_as('f1000000-0000-4000-8000-000000000001');

-- Contrato P: Price calculado, 3 parcelas, R$ 3.000,00 a 1% a.m.
create temp table _vf_ids (name text primary key, id uuid);
grant all on _vf_ids to public;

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
  (select count(*) = 3 from public.vehicle_financing_installments where financing_id = (select id from pg_temp._vf_ids where name = 'P'))
  and (select expected_end_date = date '2026-03-10' from public.vehicle_financings where id = (select id from pg_temp._vf_ids where name = 'P')));

select pg_temp.expect('2.2 mesma creation_request_id devolve o mesmo contrato (idempotente)',
  public.create_vehicle_financing(
    pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'P', 3, 1020.07, 3000, date '2026-01-10',
      '{"amortization_system": "price", "interest_rate": 0.01, "rate_period": "monthly"}'),
    '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001"}]', '[]')
  = (select id from pg_temp._vf_ids where name = 'P')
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

-- Contrato M: dois veículos, 60/40, juros e principal informados pelo credor.
insert into pg_temp._vf_ids values ('M', public.create_vehicle_financing(
  pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'M', 1, 1000, 850, date '2026-01-10',
    '{"vehicle_split_mode": "percent"}'),
  '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001", "share_percent": 60, "start_date": "2026-01-01"},
    {"vehicle_id": "fc000000-0000-4000-8000-000000000002", "share_percent": 40, "start_date": "2026-01-01"}]',
  '[{"number": 1, "due_date": "2026-01-10", "principal_amount": 850, "interest_amount": 100, "charges_amount": 50, "total_amount": 1000, "composition_source": "informed"}]'));
set constraints all immediate;
set constraints all deferred;

select pg_temp.expect('3.5 contrato 60/40 criado', (select id from pg_temp._vf_ids where name = 'M') is not null);

-- ---------------------------------------------------------------------------
-- 4. Isolamento e permissões
-- ---------------------------------------------------------------------------

select pg_temp.act_as('f3000000-0000-4000-8000-000000000001');
select pg_temp.expect('4.1 usuário da B não vê contratos da A',
  (select count(*) = 0 from public.vehicle_financings)
  and (select count(*) = 0 from public.vehicle_financing_installments)
  and (select count(*) = 0 from public.vehicle_financing_monthly_cost));

select pg_temp.expect_error('4.2 usuário da B não paga parcela da A',
  $q$select public.register_vehicle_financing_payment(
       (select id from public.vehicle_financing_installments i where false), date '2026-01-10', 1, 'b-1')$q$,
  'P0002');

select pg_temp.act_as('f2000000-0000-4000-8000-000000000001');
select pg_temp.expect('4.3 Consulta da A lê os contratos',
  (select count(*) = 2 from public.vehicle_financings));
select pg_temp.expect_error('4.4 Consulta da A não cadastra',
  $q$select public.create_vehicle_financing(
       pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'R-1', 1, 1000, 1000, date '2026-01-10'),
       '[{"vehicle_id": "fc000000-0000-4000-8000-000000000001"}]',
       '[{"number": 1, "due_date": "2026-01-10", "total_amount": 1000, "composition_source": "unknown"}]')$q$,
  '42501');

select pg_temp.act_as('f1000000-0000-4000-8000-000000000001');
select pg_temp.expect_error('4.5 não há exclusão física de contrato',
  $q$delete from public.vehicle_financings where creation_request_id = 'P'$q$, '42501');

-- ---------------------------------------------------------------------------
-- 5. Pagamentos
-- ---------------------------------------------------------------------------

-- P (Price, parcial NÃO permitido).
select pg_temp.expect_error('5.1 pagamento parcial recusado quando o contrato não permite',
  $q$select public.register_vehicle_financing_payment(
       (select id from public.vehicle_financing_installments where financing_id = (select id from pg_temp._vf_ids where name = 'P') and number = 1),
       date '2026-01-10', 500, 'p1-partial')$q$,
  '22023');

select pg_temp.expect_error('5.2 pagamento acima do saldo da parcela é recusado',
  $q$select public.register_vehicle_financing_payment(
       (select id from public.vehicle_financing_installments where financing_id = (select id from pg_temp._vf_ids where name = 'P') and number = 1),
       date '2026-01-10', 1500, 'p1-over')$q$,
  '22023');

create temp table _vf_pay as
select (public.register_vehicle_financing_payment(
  (select id from public.vehicle_financing_installments where financing_id = (select id from pg_temp._vf_ids where name = 'P') and number = 1),
  date '2026-01-12', 1030.07, 'p1-full', 10.00, null, 'pix')).*;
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

select pg_temp.expect_error('5.6 pagamento não pode ser alterado',
  $q$update public.vehicle_financing_payments set amount = 1 where idempotency_key = 'p1-full'$q$, '42501');

select pg_temp.expect_error('5.7 valores pagos da parcela não mudam por UPDATE direto',
  $q$update public.vehicle_financing_installments set paid_total = 0
     where id = (select installment_id from pg_temp._vf_pay)$q$, '42501');

select pg_temp.expect_error('5.8 parcela com valor pago não pode ser cancelada',
  $q$update public.vehicle_financing_installments set status = 'cancelled', cancelled_at = now()
     where id = (select installment_id from pg_temp._vf_pay)$q$, '42501');

-- Estorno.
select public.reverse_vehicle_financing_payment((select id from pg_temp._vf_pay), 'lançado em duplicidade', 'p1-rev');
select pg_temp.expect('5.9 estorno devolve a parcela a pendente e zera o principal aplicado',
  (select status = 'pending' and paid_total = 0 and applied_principal_total = 0
   from public.vehicle_financing_installments where id = (select installment_id from pg_temp._vf_pay)));

select pg_temp.expect_error('5.10 segundo estorno do mesmo pagamento é recusado',
  $q$select public.reverse_vehicle_financing_payment((select id from pg_temp._vf_pay), 'de novo', 'p1-rev-2')$q$,
  '23505');

-- M (encargos de R$ 50 sem discriminação: sem prioridade presumida).
select pg_temp.expect('5.11 sem discriminação, encargos não recebem prioridade: 50,00 ficam não aplicados',
  (select applied_interest = 100 and applied_principal = 850 and applied_charges = 0 and unapplied_amount = 50
   from public.register_vehicle_financing_payment(
     (select id from public.vehicle_financing_installments where financing_id = (select id from pg_temp._vf_ids where name = 'M')),
     date '2026-01-10', 1000, 'm1-full')));

-- Contrato Q: parcial permitido, composição informada (exemplo do documento).
insert into pg_temp._vf_ids values ('Q', public.create_vehicle_financing(
  pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'Q', 1, 3525, 1725, date '2026-02-10',
    '{"allows_partial_payment": true}'),
  '[{"vehicle_id": "fc000000-0000-4000-8000-000000000002", "start_date": "2026-02-01"}]',
  '[{"number": 1, "due_date": "2026-02-10", "principal_amount": 1725, "interest_amount": 1800, "total_amount": 3525, "composition_source": "informed"}]'));
set constraints all immediate;
set constraints all deferred;

select pg_temp.expect('5.12 parcial de R$ 2.000,00: R$ 1.800,00 aos juros e R$ 200,00 ao capital',
  (select applied_interest = 1800 and applied_principal = 200 and unapplied_amount = 0
   from public.register_vehicle_financing_payment(
     (select id from public.vehicle_financing_installments where financing_id = (select id from pg_temp._vf_ids where name = 'Q')),
     date '2026-02-10', 2000, 'q1-a')));

select pg_temp.expect('5.13 parcela Q fica parcialmente paga com R$ 1.525,00 em aberto',
  (select status = 'partially_paid' and open_amount = 1525
   from public.vehicle_financing_installment_status where financing_id = (select id from pg_temp._vf_ids where name = 'Q')));

select pg_temp.expect('5.14 discriminação do credor prevalece sobre a regra legal',
  (select allocation_source = 'creditor_statement' and applied_principal = 1525 and applied_interest = 0
   from public.register_vehicle_financing_payment(
     (select id from public.vehicle_financing_installments where financing_id = (select id from pg_temp._vf_ids where name = 'Q')),
     date '2026-02-20', 1525, 'q1-b', 0, '{"principal": 1525}')));

-- Contrato U: composição desconhecida.
insert into pg_temp._vf_ids values ('U', public.create_vehicle_financing(
  pg_temp.fin('fa000000-0000-4000-8000-000000000001', 'U', 2, 3000, 5000, date '2026-01-15'),
  '[{"vehicle_id": "fc000000-0000-4000-8000-000000000002", "start_date": "2026-01-01"}]',
  '[{"number": 1, "due_date": "2026-01-15", "total_amount": 3000, "composition_source": "unknown"},
    {"number": 2, "due_date": "2026-02-15", "total_amount": 3000, "composition_source": "unknown"}]'));
set constraints all immediate;
set constraints all deferred;

select pg_temp.expect('5.15 composição desconhecida: pagamento sem aplicação a juros ou principal',
  (select allocation_source = 'unknown_composition' and applied_interest = 0 and applied_principal = 0 and unapplied_amount = 3000
   from public.register_vehicle_financing_payment(
     (select id from public.vehicle_financing_installments where financing_id = (select id from pg_temp._vf_ids where name = 'U') and number = 1),
     date '2026-01-15', 3000, 'u1')));

select pg_temp.expect_error('5.16 discriminação do credor exige composição informada antes',
  $q$select public.register_vehicle_financing_payment(
       (select id from public.vehicle_financing_installments where financing_id = (select id from pg_temp._vf_ids where name = 'U') and number = 2),
       date '2026-02-15', 3000, 'u2', 0, '{"interest": 100, "principal": 2900}')$q$,
  '22023');

-- ---------------------------------------------------------------------------
-- 6. Views de custo e saldo
-- ---------------------------------------------------------------------------

select pg_temp.expect('6.1 custo mensal de M dividido 60/40: juros + encargos = 90,00 e 60,00',
  (select array_agg(financial_cost_amount order by share_percent desc) = array[90.00, 60.00]::numeric[]
   from public.vehicle_financing_monthly_cost where financing_id = (select id from pg_temp._vf_ids where name = 'M')));

select pg_temp.expect('6.2 amortização de M fica separada do custo: 510,00 e 340,00',
  (select array_agg(principal_amount order by share_percent desc) = array[510.00, 340.00]::numeric[]
   from public.vehicle_financing_monthly_cost where financing_id = (select id from pg_temp._vf_ids where name = 'M')));

select pg_temp.expect('6.3 composição desconhecida não gera custo financeiro, só valor não informado',
  (select bool_and(financial_cost_amount = 0 and principal_amount = 0) and sum(unknown_composition_total) = 6000
   from public.vehicle_financing_monthly_cost where financing_id = (select id from pg_temp._vf_ids where name = 'U')));

select pg_temp.expect('6.4 encargo de atraso estornado não deixa custo em janeiro para P',
  (select coalesce(sum(late_charges_amount), 0) = 0
   from public.vehicle_financing_monthly_cost
   where financing_id = (select id from pg_temp._vf_ids where name = 'P') and month = date '2026-01-01'));

select pg_temp.expect('6.5 saldo devedor de Q zerado; de U só saldo nominal a vencer (3.000,00)',
  (select outstanding_principal = 0 and composition_known
   from public.vehicle_financing_balances where financing_id = (select id from pg_temp._vf_ids where name = 'Q'))
  and (select outstanding_principal is null and not composition_known and remaining_nominal = 3000
   from public.vehicle_financing_balances where financing_id = (select id from pg_temp._vf_ids where name = 'U')));

select pg_temp.expect('6.6 parcela vencida é derivada na view (P2 vence em 10/02/2026)',
  (select is_overdue and days_overdue > 0
   from public.vehicle_financing_installment_status
   where financing_id = (select id from pg_temp._vf_ids where name = 'P') and number = 2));

-- ---------------------------------------------------------------------------
-- 7. Histórico e isolamento do DRE
-- ---------------------------------------------------------------------------

select pg_temp.expect('7.1 histórico registra contrato, vínculos, parcelas e pagamentos',
  (select count(distinct entity) = 4 from public.vehicle_financing_history));

select pg_temp.act_as_owner();
select pg_temp.expect('7.2 nenhuma operação do módulo grava em financial_entries',
  (select count(*) from public.financial_entries) = (select n from pg_temp._vf_entries_before));

-- Desligar a empresa esconde tudo de novo.
delete from public.company_enabled_modules where company_id = 'fa000000-0000-4000-8000-000000000001';
select pg_temp.act_as('f1000000-0000-4000-8000-000000000001');
select pg_temp.expect('7.3 desligar a empresa esconde contratos, parcelas e custos',
  (select count(*) = 0 from public.vehicle_financings)
  and (select count(*) = 0 from public.vehicle_financing_monthly_cost));

-- ---------------------------------------------------------------------------
-- Resultado
-- ---------------------------------------------------------------------------

select pg_temp.act_as_owner();
select seq, ok, name, detail from pg_temp._vf_results order by seq;

do $$
declare
  v_fail int;
begin
  select count(*) into v_fail from pg_temp._vf_results where not ok;
  if v_fail > 0 then
    raise exception '% caso(s) falharam', v_fail using errcode = 'P0A35';
  end if;
end;
$$;

rollback;
