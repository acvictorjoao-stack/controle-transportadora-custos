-- FleetControl — Módulo de Financiamento de Veículos, etapa 5
-- Fluxo de Caixa, aviso de duplicidade para a Conciliação e proteções de
-- exclusão (pendências obrigatórias registradas em 2026-12-02).
--
-- O que muda:
--   1. Veículo com vínculo vigente ou futuro a contrato ativo não pode ser
--      excluído (exclusão lógica por deleted_at) — agora também no banco, para
--      qualquer caminho e independentemente da habilitação do módulo.
--   2. Concorrência exclusão × vínculo: a criação de vínculo trava a linha do
--      veículo (FOR SHARE) e só aceita veículo não excluído. Exclusão e vínculo
--      ficam serializados; o que chegar depois enxerga o que o outro gravou.
--   3. financial_cash_flow_lines ganha dois braços (origem 'vehicle_financing',
--      financial_entry_id nulo): pagamentos/estornos na data do pagamento e
--      parcelas em aberto na data de vencimento. As colunas não mudam. Os
--      consumidores atuais filtram source_module por listas que NÃO incluem
--      'vehicle_financing' (Fluxo de Caixa, Dashboard financeiro, conciliação),
--      então os valores deles não mudam. A RLS das tabelas do módulo
--      (security_invoker) só mostra essas linhas em empresa habilitada para
--      quem tem financiamentos:read.
--   4. vehicle_financing_duplicate_candidates: contas a pagar manuais que
--      parecem parcela de veículo financiado (mesmo veículo, valor igual ao da
--      parcela, vencimento no mesmo mês). Só aponta; nada é corrigido.
--   5. Reset de empresa HML (hml_reset_company_business_data, 103/104): passa
--      a apagar os dados do módulo da empresa HML, na mesma transação, antes de
--      vehicles e suppliers. O corpo é o da 104 sem nenhuma outra mudança
--      (conferido por teste); company_enabled_modules é configuração e fica
--      preservada. O hard delete do manifesto de 43 IDs (102/104) não muda: é
--      uma lista fixa da carga HML de 21/10, sem dado do módulo, e um vínculo
--      com esses veículos faz a transação inteira falhar pelo RESTRICT.
--
-- Não altera dados. Não habilita o módulo.
-- Reversão: database/rollback/financiamentos-116.sql.

-- ---------------------------------------------------------------------------
-- 1. Exclusão lógica de veículo com financiamento vinculado
-- ---------------------------------------------------------------------------
-- SECURITY DEFINER: a checagem não pode depender da RLS de quem exclui (sem
-- financiamentos:read a RLS esconderia os vínculos e a exclusão passaria).
-- A mensagem não revela o contrato a quem talvez não tenha acesso ao módulo.

create or replace function public.vehicle_financing_guard_vehicle_soft_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1
    from public.vehicle_financing_vehicles l
    join public.vehicle_financings f
      on f.company_id = l.company_id and f.id = l.financing_id
    where l.company_id = old.company_id
      and l.vehicle_id = old.id
      and (l.end_date is null or l.end_date >= (timezone('America/Sao_Paulo', now()))::date)
      and f.deleted_at is null
      and f.status = 'active'
  ) then
    raise exception 'Este veículo está vinculado a contrato de financiamento ativo. Troque o veículo do contrato ou encerre o contrato antes de excluir.'
      using errcode = '23503';
  end if;
  return new;
end;
$$;

create trigger vehicles_guard_financing_soft_delete
  before update of deleted_at on public.vehicles
  for each row
  when (old.deleted_at is null and new.deleted_at is not null)
  execute function public.vehicle_financing_guard_vehicle_soft_delete();

-- ---------------------------------------------------------------------------
-- 2. Vínculo novo trava o veículo (concorrência com a exclusão)
-- ---------------------------------------------------------------------------
-- Igual à 115, mais o FOR SHARE no veículo: conflita com o UPDATE da exclusão
-- lógica. Se a exclusão vier antes, o FOR SHARE espera e relê a linha já
-- excluída (recusa). Se o vínculo vier antes, a exclusão espera o commit e o
-- gatilho da seção 1 enxerga o vínculo (recusa).

create or replace function public.vehicle_financing_check_parent_company()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_table_name = 'vehicle_financings' then
    if new.supplier_id is not null and not exists (
      select 1 from public.suppliers s
      where s.id = new.supplier_id and s.company_id = new.company_id
    ) then
      raise exception 'Fornecedor não pertence à empresa do contrato'
        using errcode = '23503';
    end if;
  elsif tg_table_name = 'vehicle_financing_vehicles' then
    perform 1
    from public.vehicles v
    where v.id = new.vehicle_id
      and v.company_id = new.company_id
      and v.deleted_at is null
    for share;
    if not found then
      raise exception 'Veículo não pertence à empresa do contrato'
        using errcode = '23503';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Pagamentos: somente inclusão, salvo o reset da empresa HML
-- ---------------------------------------------------------------------------
-- O reset (seção 6) define as GUCs do procedimento na própria sessão; o
-- PostgREST não consegue defini-las, e authenticated/service_role não têm
-- DELETE nesta tabela (115). Vale só para DELETE e só para a empresa HML.

create or replace function public.vehicle_financing_payments_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE'
     and public.request_is_hml_company_reset()
     and old.company_id = '451a7940-a56b-425f-ae5f-e493d536591f'::uuid then
    return old;
  end if;
  raise exception 'Pagamentos de financiamento não podem ser alterados nem excluídos; registre um estorno'
    using errcode = '42501';
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Fluxo de Caixa
-- ---------------------------------------------------------------------------
-- Os três primeiros braços são os da 108, sem mudança. Os novos:
--   * pagamento/estorno: saída na payment_date; estorno com sinal oposto
--     (devolve a saída), como receipt_reversal. O valor inclui encargos de
--     atraso: é o dinheiro que saiu.
--   * parcela em aberto de contrato ativo: previsão na due_date, pelo saldo
--     (total − pago; o pago não inclui encargos de atraso). Vencida antes de
--     hoje (Brasília) = 'overdue'.
-- line_id: 'vf:<contrato>:<parcela>:payment:<pagamento>' ou
-- 'vf:<contrato>:<parcela>:open' (a tela abre o contrato).

create or replace view public.financial_cash_flow_lines
with (security_invoker = true)
as
with moved as (
  select distinct m.financial_entry_id
  from public.financial_entry_movements m
)
select
  fe.id::text as line_id,
  fe.id as financial_entry_id,
  null::uuid as movement_id,
  fe.company_id,
  fe.entry_type,
  fe.entry_status as line_status,
  fe.source_module,
  fe.description,
  fe.supplier,
  fe.client,
  fe.due_date,
  fe.deleted_at,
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

select
  m.id::text,
  fe.id,
  m.id,
  fe.company_id,
  fe.entry_type,
  'paid'::public.financial_entry_status,
  fe.source_module,
  fe.description,
  fe.supplier,
  fe.client,
  fe.due_date,
  fe.deleted_at,
  m.movement_date,
  case when m.kind = 'receipt' then m.amount else -m.amount end
from public.financial_entry_movements m
inner join public.financial_entries fe
  on fe.id = m.financial_entry_id
  and fe.company_id = m.company_id
where m.kind in ('receipt', 'receipt_reversal')

union all

select
  fe.id::text || ':open',
  fe.id,
  null::uuid,
  fe.company_id,
  fe.entry_type,
  fe.entry_status,
  fe.source_module,
  fe.description,
  fe.supplier,
  fe.client,
  fe.due_date,
  fe.deleted_at,
  coalesce(fe.due_date, fe.entry_date),
  fe.amount + fe.adjustment_total - coalesce(fe.paid_amount, 0)
from public.financial_entries fe
where exists (select 1 from moved where moved.financial_entry_id = fe.id)
  and fe.entry_status in ('pending', 'overdue')
  and fe.amount + fe.adjustment_total - coalesce(fe.paid_amount, 0) > 0

union all

select
  'vf:' || f.id::text || ':' || i.id::text || ':payment:' || p.id::text,
  null::uuid,
  null::uuid,
  p.company_id,
  'expense'::public.financial_entry_type,
  'paid'::public.financial_entry_status,
  'vehicle_financing'::text,
  f.title || ' · parcela ' || i.number::text || '/' || f.installment_count::text
    || case when p.kind = 'reversal' then ' · estorno' else '' end,
  f.creditor_name,
  null::text,
  i.due_date,
  f.deleted_at,
  p.payment_date,
  (case when p.kind = 'payment' then p.amount else -p.amount end)::numeric
from public.vehicle_financing_payments p
inner join public.vehicle_financing_installments i
  on i.company_id = p.company_id and i.id = p.installment_id
inner join public.vehicle_financings f
  on f.company_id = i.company_id and f.id = i.financing_id

union all

select
  'vf:' || f.id::text || ':' || i.id::text || ':open',
  null::uuid,
  null::uuid,
  i.company_id,
  'expense'::public.financial_entry_type,
  case
    when i.due_date < (timezone('America/Sao_Paulo', now()))::date
      then 'overdue'::public.financial_entry_status
    else 'pending'::public.financial_entry_status
  end,
  'vehicle_financing'::text,
  f.title || ' · parcela ' || i.number::text || '/' || f.installment_count::text,
  f.creditor_name,
  null::text,
  i.due_date,
  f.deleted_at,
  i.due_date,
  (i.total_amount - i.paid_total)::numeric
from public.vehicle_financing_installments i
inner join public.vehicle_financings f
  on f.company_id = i.company_id and f.id = i.financing_id
where i.status in ('pending', 'partially_paid')
  and f.status = 'active'
  and i.total_amount - i.paid_total > 0;

comment on view public.financial_cash_flow_lines is
  'Linhas do fluxo de caixa: entrada só na data do recebimento; saldo em aberto à parte; financiamentos (origem vehicle_financing) com financial_entry_id nulo';

revoke all on table public.financial_cash_flow_lines
  from public, anon, authenticated, service_role;

grant select on public.financial_cash_flow_lines to authenticated;
grant select on public.financial_cash_flow_lines to service_role;

-- ---------------------------------------------------------------------------
-- 5. Conciliação: possível parcela lançada à mão em Contas a Pagar
-- ---------------------------------------------------------------------------
-- Conta a pagar manual (accounts_payable, não gerada pelo sistema, não
-- cancelada/estornada) do mesmo veículo vinculado na data da parcela, com valor
-- igual ao total da parcela e vencimento no mesmo mês. Período pelo vencimento
-- da parcela. Security invoker: valem a RLS de financial_entries e a do módulo;
-- além disso exige as duas permissões de forma explícita.

create or replace function public.vehicle_financing_duplicate_candidates(
  p_company_id uuid,
  p_from date default null,
  p_to date default null,
  p_limit integer default 500
)
returns table (
  financial_entry_id uuid,
  entry_description text,
  entry_amount numeric,
  entry_due_date date,
  entry_status text,
  vehicle_id uuid,
  vehicle_plate text,
  financing_id uuid,
  financing_title text,
  installment_id uuid,
  installment_number integer,
  installment_count integer,
  installment_due_date date,
  installment_total numeric
)
language plpgsql
stable
security invoker
set search_path = public
as $$
begin
  if not (
    public.vehicle_financing_allowed(p_company_id, 'read')
    and public.has_company_permission(p_company_id, 'financeiro:read')
  ) then
    raise exception 'Sem permissão para conferir duplicidades de financiamento'
      using errcode = '42501';
  end if;

  return query
  select
    fe.id,
    fe.description,
    fe.amount,
    coalesce(fe.due_date, fe.entry_date),
    fe.entry_status::text,
    l.vehicle_id,
    v.plate::text,
    f.id,
    f.title,
    i.id,
    i.number,
    f.installment_count,
    i.due_date,
    i.total_amount
  from public.vehicle_financing_installments i
  join public.vehicle_financings f
    on f.company_id = i.company_id and f.id = i.financing_id
  join public.vehicle_financing_vehicles l
    on l.company_id = i.company_id
   and l.financing_id = i.financing_id
   and l.start_date <= i.due_date
   and (l.end_date is null or l.end_date >= i.due_date)
  join public.financial_entries fe
    on fe.company_id = i.company_id
   and fe.vehicle_id = l.vehicle_id
   and fe.amount = i.total_amount
   and date_trunc('month', coalesce(fe.due_date, fe.entry_date)::timestamp)::date = i.competence_month
  left join public.vehicles v
    on v.id = l.vehicle_id and v.company_id = l.company_id
  where i.company_id = p_company_id
    and i.status <> 'cancelled'
    and f.deleted_at is null
    and f.status <> 'cancelled'
    and fe.source_module = 'accounts_payable'
    and fe.entry_type = 'expense'
    and fe.is_system_generated = false
    and fe.deleted_at is null
    and fe.entry_status not in ('cancelled', 'reversed')
    and (p_from is null or i.due_date >= p_from)
    and (p_to is null or i.due_date <= p_to)
  order by i.due_date, f.title, i.number, fe.id
  limit greatest(coalesce(p_limit, 500), 1);
end;
$$;

comment on function public.vehicle_financing_duplicate_candidates(uuid, date, date, integer) is
  'Contas a pagar manuais que parecem parcela de financiamento (mesmo veículo, valor e mês). Só aponta.';

-- ---------------------------------------------------------------------------
-- 6. Reset de empresa HML com as tabelas do módulo
-- ---------------------------------------------------------------------------
-- Corpo da 104 sem mudança, mais os blocos marcados "financiamentos (116)":
-- lock dos contratos (antes dos pais, mesma ordem das RPCs do módulo),
-- cross-tenant, DELETE antes de vehicles/suppliers e verificação de resíduos.

create or replace function public.hml_reset_company_business_data(
  p_company_id uuid,
  p_confirm text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c_expected_company uuid := '451a7940-a56b-425f-ae5f-e493d536591f';
  c_expected_project_ref text := 'aobfjjaucdrwybebosxm';
  c_confirm text := 'HML_RESET_COMPANY_BUSINESS';
  c_guc text := 'app.allow_hml_company_reset';
  c_project_guc text := 'app.hml_expected_project_ref';
  c_scope text := 'hml_company_business_reset';

  v_actor uuid := auth.uid();
  v_guc text;
  v_project_guc text;
  v_is_membership_super_admin boolean;
  v_is_portal_master_acting boolean;
  v_hq_id uuid;
  v_hq_code text;
  v_company_slug text;
  v_count int;
  v_xt int;
  v_deleted jsonb := '{}'::jsonb;
  v_payload jsonb;

  v_branch_ids uuid[];
  v_cc_ids uuid[];
  v_pos_ids uuid[];
  v_supplier_ids uuid[];
  v_customer_ids uuid[];
  v_contract_ids uuid[];
  v_vehicle_ids uuid[];
  v_driver_ids uuid[];
  v_trip_ids uuid[];
  v_route_ids uuid[];
  v_fuel_ids uuid[];
  v_maint_ids uuid[];
  v_tire_ids uuid[];
  -- financiamentos (116)
  v_financing_ids uuid[];
  v_vf_count int;
begin
  -- ---- gates ----
  if p_company_id is distinct from c_expected_company then
    raise exception 'hml_company_reset: company_id nÃ£o autorizado'
      using errcode = '42501';
  end if;

  if p_confirm is distinct from c_confirm then
    raise exception 'hml_company_reset: confirmaÃ§Ã£o invÃ¡lida'
      using errcode = '42501';
  end if;

  v_guc := coalesce(current_setting(c_guc, true), '');
  if v_guc is distinct from c_confirm then
    raise exception 'hml_company_reset: GUC app.allow_hml_company_reset ausente ou invÃ¡lida'
      using errcode = '42501';
  end if;

  -- Defesa em profundidade: CLI deve setar apÃ³s validar host da URL.
  -- NÃ£o prova que a sessÃ£o estÃ¡ no projeto Supabase correto.
  v_project_guc := coalesce(current_setting(c_project_guc, true), '');
  if v_project_guc is distinct from c_expected_project_ref then
    raise exception
      'hml_company_reset: GUC app.hml_expected_project_ref ausente ou divergente do ref embutido'
      using errcode = '42501';
  end if;

  if v_actor is null then
    raise exception 'hml_company_reset: auth.uid() nulo'
      using errcode = '42501';
  end if;

  v_is_portal_master_acting := public.is_portal_owner_acting_for(c_expected_company);
  if v_is_portal_master_acting is true then
    raise exception
      'hml_company_reset: Portal Master acting nÃ£o autorizado'
      using errcode = '42501';
  end if;

  select exists (
    select 1
    from public.company_members cm
    inner join public.roles r on r.id = cm.role_id
    where cm.company_id = c_expected_company
      and cm.profile_id = v_actor
      and cm.deleted_at is null
      and cm.status = 'active'
      and r.company_id = cm.company_id
      and r.deleted_at is null
      and r.status = 'active'
      and r.is_system = true
      and r.name = 'Super Admin'
  ) into v_is_membership_super_admin;

  if v_is_membership_super_admin is not true then
    raise exception 'hml_company_reset: requer membership Super Admin da empresa-alvo'
      using errcode = '42501';
  end if;

  -- ---- lock â†’ revalidaÃ§Ã£o (reduz TOCTOU) ----
  -- Mesma chave que hml_hard_delete_manifest_43 (102): serializa 102âˆ¥103
  -- na empresa HML. NÃ£o cobre writers da aplicaÃ§Ã£o fora destas RPCs.
  perform pg_advisory_xact_lock(hashtextextended(c_expected_company::text, 0));

  perform 1 from public.companies
    where id = c_expected_company
    for update;

  select slug into v_company_slug
  from public.companies
  where id = c_expected_company and deleted_at is null;

  if v_company_slug is distinct from 'primeira-empresa' then
    raise exception 'hml_company_reset: slug da empresa divergente ou empresa ausente';
  end if;

  select id, code into v_hq_id, v_hq_code
  from public.branches
  where company_id = c_expected_company
    and is_headquarters = true
    and deleted_at is null
  for update;

  if v_hq_id is null or v_hq_code is distinct from 'HQ' then
    raise exception 'hml_company_reset: HQ ausente ou code != HQ';
  end if;

  select count(*) into v_count
  from public.cost_centers
  where company_id = c_expected_company
    and is_system = true
    and deleted_at is null;
  if v_count < 1 then
    raise exception 'hml_company_reset: nenhum cost_center de sistema ativo';
  end if;

  select count(*) into v_count
  from public.positions
  where company_id = c_expected_company
    and is_system = true
    and deleted_at is null;
  if v_count < 1 then
    raise exception 'hml_company_reset: nenhum position de sistema ativo';
  end if;

  select count(*) into v_count
  from public.financial_categories
  where company_id = c_expected_company
    and is_system = true
    and deleted_at is null;
  if v_count < 1 then
    raise exception 'hml_company_reset: nenhuma financial_category de sistema ativa';
  end if;

  select count(*) into v_count
  from public.company_members
  where company_id = c_expected_company
    and deleted_at is null
    and status = 'active';
  if v_count < 1 then
    raise exception 'hml_company_reset: nenhum company_member ativo';
  end if;

  -- IDs que serÃ£o removidos (incl. soft-deleted) â€” para locks + cross-tenant
  select coalesce(array_agg(id), array[]::uuid[]) into v_branch_ids
  from public.branches
  where company_id = c_expected_company and is_headquarters = false;

  select coalesce(array_agg(id), array[]::uuid[]) into v_cc_ids
  from public.cost_centers
  where company_id = c_expected_company and is_system = false;

  select coalesce(array_agg(id), array[]::uuid[]) into v_pos_ids
  from public.positions
  where company_id = c_expected_company and is_system = false;

  select coalesce(array_agg(id), array[]::uuid[]) into v_supplier_ids
  from public.suppliers where company_id = c_expected_company;

  select coalesce(array_agg(id), array[]::uuid[]) into v_customer_ids
  from public.customers where company_id = c_expected_company;

  select coalesce(array_agg(id), array[]::uuid[]) into v_contract_ids
  from public.customer_contracts where company_id = c_expected_company;

  select coalesce(array_agg(id), array[]::uuid[]) into v_vehicle_ids
  from public.vehicles where company_id = c_expected_company;

  select coalesce(array_agg(id), array[]::uuid[]) into v_driver_ids
  from public.drivers where company_id = c_expected_company;

  select coalesce(array_agg(id), array[]::uuid[]) into v_trip_ids
  from public.trips where company_id = c_expected_company;

  select coalesce(array_agg(id), array[]::uuid[]) into v_route_ids
  from public.routes where company_id = c_expected_company;

  select coalesce(array_agg(id), array[]::uuid[]) into v_fuel_ids
  from public.fuel_records where company_id = c_expected_company;

  select coalesce(array_agg(id), array[]::uuid[]) into v_maint_ids
  from public.maintenance_records where company_id = c_expected_company;

  select coalesce(array_agg(id), array[]::uuid[]) into v_tire_ids
  from public.tires where company_id = c_expected_company;

  -- ---- financiamentos (116): lock dos contratos antes dos pais ----
  -- Mesma ordem das RPCs do módulo (contrato, depois veículo), para não
  -- inverter locks com elas. Vínculos, parcelas e pagamentos ficam presos aos
  -- contratos pela FK composta (company_id, financing_id).
  select coalesce(array_agg(id), array[]::uuid[]) into v_financing_ids
  from public.vehicle_financings where company_id = c_expected_company;
  if cardinality(v_financing_ids) > 0 then
    perform 1 from public.vehicle_financings where id = any (v_financing_ids) for update;
  end if;

  -- FOR UPDATE nos pais a remover (bloqueia FOR KEY SHARE de inserts FK concorrentes)
  if cardinality(v_branch_ids) > 0 then
    perform 1 from public.branches where id = any (v_branch_ids) for update;
  end if;
  if cardinality(v_cc_ids) > 0 then
    perform 1 from public.cost_centers where id = any (v_cc_ids) for update;
  end if;
  if cardinality(v_pos_ids) > 0 then
    perform 1 from public.positions where id = any (v_pos_ids) for update;
  end if;
  if cardinality(v_supplier_ids) > 0 then
    perform 1 from public.suppliers where id = any (v_supplier_ids) for update;
  end if;
  if cardinality(v_customer_ids) > 0 then
    perform 1 from public.customers where id = any (v_customer_ids) for update;
  end if;
  if cardinality(v_contract_ids) > 0 then
    perform 1 from public.customer_contracts where id = any (v_contract_ids) for update;
  end if;
  if cardinality(v_vehicle_ids) > 0 then
    perform 1 from public.vehicles where id = any (v_vehicle_ids) for update;
  end if;
  if cardinality(v_driver_ids) > 0 then
    perform 1 from public.drivers where id = any (v_driver_ids) for update;
  end if;
  if cardinality(v_trip_ids) > 0 then
    perform 1 from public.trips where id = any (v_trip_ids) for update;
  end if;
  if cardinality(v_route_ids) > 0 then
    perform 1 from public.routes where id = any (v_route_ids) for update;
  end if;
  if cardinality(v_fuel_ids) > 0 then
    perform 1 from public.fuel_records where id = any (v_fuel_ids) for update;
  end if;
  if cardinality(v_maint_ids) > 0 then
    perform 1 from public.maintenance_records where id = any (v_maint_ids) for update;
  end if;
  if cardinality(v_tire_ids) > 0 then
    perform 1 from public.tires where id = any (v_tire_ids) for update;
  end if;

  -- Cross-tenant: ref de OUTRA empresa â†’ abort (evita SET NULL/RESTRICT remoto)
  if cardinality(v_branch_ids) > 0 then
    select count(*) into v_xt from public.company_members
    where default_branch_id = any (v_branch_ids)
      and company_id is distinct from c_expected_company;
    if v_xt > 0 then
      raise exception 'hml_company_reset: cross-tenant company_members.default_branch_id';
    end if;
    select count(*) into v_xt from public.vehicles
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant vehicles.branch_id'; end if;
    select count(*) into v_xt from public.customers
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant customers.branch_id'; end if;
    select count(*) into v_xt from public.customer_addresses
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant customer_addresses.branch_id'; end if;
    select count(*) into v_xt from public.customer_contacts
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant customer_contacts.branch_id'; end if;
    select count(*) into v_xt from public.customer_contracts
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant customer_contracts.branch_id'; end if;
    select count(*) into v_xt from public.customer_contract_items
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant customer_contract_items.branch_id'; end if;
    select count(*) into v_xt from public.customer_documents
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant customer_documents.branch_id'; end if;
    select count(*) into v_xt from public.customer_history
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant customer_history.branch_id'; end if;
    select count(*) into v_xt from public.drivers
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant drivers.branch_id'; end if;
    select count(*) into v_xt from public.employees
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant employees.branch_id'; end if;
    select count(*) into v_xt from public.payroll_expenses
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant payroll_expenses.branch_id'; end if;
    select count(*) into v_xt from public.routes
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant routes.branch_id'; end if;
    select count(*) into v_xt from public.financial_entries
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_entries.branch_id'; end if;
    select count(*) into v_xt from public.financial_categories
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_categories.branch_id'; end if;
    select count(*) into v_xt from public.financial_cost_centers
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_cost_centers.branch_id'; end if;
    select count(*) into v_xt from public.financial_documents
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_documents.branch_id'; end if;
    select count(*) into v_xt from public.financial_history
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_history.branch_id'; end if;
    select count(*) into v_xt from public.fuel_records
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_records.branch_id'; end if;
    select count(*) into v_xt from public.fuel_history
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_history.branch_id'; end if;
    select count(*) into v_xt from public.fuel_documents
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_documents.branch_id'; end if;
    select count(*) into v_xt from public.maintenance_records
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_records.branch_id'; end if;
    select count(*) into v_xt from public.maintenance_schedules
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_schedules.branch_id'; end if;
    select count(*) into v_xt from public.maintenance_history
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_history.branch_id'; end if;
    select count(*) into v_xt from public.maintenance_documents
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_documents.branch_id'; end if;
    select count(*) into v_xt from public.maintenance_parts
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_parts.branch_id'; end if;
    select count(*) into v_xt from public.maintenance_services
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_services.branch_id'; end if;
    select count(*) into v_xt from public.tires
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tires.branch_id'; end if;
    select count(*) into v_xt from public.tire_history
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tire_history.branch_id'; end if;
    select count(*) into v_xt from public.tire_movements
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tire_movements.branch_id'; end if;
    select count(*) into v_xt from public.tire_inspections
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tire_inspections.branch_id'; end if;
    select count(*) into v_xt from public.tire_recaps
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tire_recaps.branch_id'; end if;
    select count(*) into v_xt from public.tire_documents
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tire_documents.branch_id'; end if;
    select count(*) into v_xt from public.trips
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trips.branch_id'; end if;
    select count(*) into v_xt from public.trip_history
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trip_history.branch_id'; end if;
    select count(*) into v_xt from public.trip_expenses
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trip_expenses.branch_id'; end if;
    select count(*) into v_xt from public.trip_stops
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trip_stops.branch_id'; end if;
    select count(*) into v_xt from public.trip_occurrences
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trip_occurrences.branch_id'; end if;
    select count(*) into v_xt from public.trip_checklists
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trip_checklists.branch_id'; end if;
    select count(*) into v_xt from public.trip_documents
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trip_documents.branch_id'; end if;
    select count(*) into v_xt from public.trip_locations
    where branch_id = any (v_branch_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trip_locations.branch_id'; end if;
  end if;

  if cardinality(v_cc_ids) > 0 then
    select count(*) into v_xt from public.employees
    where cost_center_id = any (v_cc_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant employees.cost_center_id'; end if;
    select count(*) into v_xt from public.payroll_expenses
    where cost_center_id = any (v_cc_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant payroll_expenses.cost_center_id'; end if;
    select count(*) into v_xt from public.financial_entries
    where cost_center_id = any (v_cc_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_entries.cost_center_id'; end if;
  end if;

  if cardinality(v_pos_ids) > 0 then
    select count(*) into v_xt from public.employees
    where position_id = any (v_pos_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant employees.position_id'; end if;
    select count(*) into v_xt from public.payroll_expenses
    where position_id = any (v_pos_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant payroll_expenses.position_id'; end if;
  end if;

  if cardinality(v_supplier_ids) > 0 then
    select count(*) into v_xt from public.financial_entries
    where supplier_id = any (v_supplier_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_entries.supplier_id'; end if;
    select count(*) into v_xt from public.fuel_records
    where supplier_id = any (v_supplier_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_records.supplier_id'; end if;
    select count(*) into v_xt from public.maintenance_records
    where supplier_id = any (v_supplier_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_records.supplier_id'; end if;
    select count(*) into v_xt from public.tires
    where supplier_id = any (v_supplier_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tires.supplier_id'; end if;
    select count(*) into v_xt from public.tire_recaps
    where supplier_id = any (v_supplier_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tire_recaps.supplier_id'; end if;
  end if;

  if cardinality(v_customer_ids) > 0 then
    select count(*) into v_xt from public.financial_entries
    where customer_id = any (v_customer_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_entries.customer_id'; end if;
    select count(*) into v_xt from public.routes
    where customer_id = any (v_customer_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant routes.customer_id'; end if;
    select count(*) into v_xt from public.trips
    where customer_id = any (v_customer_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trips.customer_id'; end if;
  end if;

  if cardinality(v_contract_ids) > 0 then
    select count(*) into v_xt from public.financial_entries
    where customer_contract_id = any (v_contract_ids)
      and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_entries.customer_contract_id'; end if;
    select count(*) into v_xt from public.trips
    where customer_contract_id = any (v_contract_ids)
      and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trips.customer_contract_id'; end if;
  end if;

  if cardinality(v_vehicle_ids) > 0 then
    select count(*) into v_xt from public.trips
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trips.vehicle_id'; end if;
    select count(*) into v_xt from public.fuel_records
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_records.vehicle_id'; end if;
    select count(*) into v_xt from public.fuel_history
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_history.vehicle_id'; end if;
    select count(*) into v_xt from public.fuel_documents
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_documents.vehicle_id'; end if;
    select count(*) into v_xt from public.maintenance_records
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_records.vehicle_id'; end if;
    select count(*) into v_xt from public.maintenance_schedules
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_schedules.vehicle_id'; end if;
    select count(*) into v_xt from public.maintenance_history
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_history.vehicle_id'; end if;
    select count(*) into v_xt from public.maintenance_documents
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_documents.vehicle_id'; end if;
    select count(*) into v_xt from public.maintenance_parts
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_parts.vehicle_id'; end if;
    select count(*) into v_xt from public.maintenance_services
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_services.vehicle_id'; end if;
    select count(*) into v_xt from public.tires
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tires.vehicle_id'; end if;
    select count(*) into v_xt from public.tire_history
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tire_history.vehicle_id'; end if;
    select count(*) into v_xt from public.tire_movements
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tire_movements.vehicle_id'; end if;
    select count(*) into v_xt from public.tire_inspections
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tire_inspections.vehicle_id'; end if;
    select count(*) into v_xt from public.tire_recaps
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tire_recaps.vehicle_id'; end if;
    select count(*) into v_xt from public.tire_documents
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant tire_documents.vehicle_id'; end if;
    select count(*) into v_xt from public.financial_entries
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_entries.vehicle_id'; end if;
    select count(*) into v_xt from public.financial_categories
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_categories.vehicle_id'; end if;
    select count(*) into v_xt from public.financial_cost_centers
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_cost_centers.vehicle_id'; end if;
    select count(*) into v_xt from public.financial_documents
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_documents.vehicle_id'; end if;
    select count(*) into v_xt from public.financial_history
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_history.vehicle_id'; end if;
  end if;

  if cardinality(v_driver_ids) > 0 then
    select count(*) into v_xt from public.fuel_records
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_records.driver_id'; end if;
    select count(*) into v_xt from public.fuel_history
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_history.driver_id'; end if;
    select count(*) into v_xt from public.fuel_documents
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_documents.driver_id'; end if;
    select count(*) into v_xt from public.trips
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trips.driver_id'; end if;
    select count(*) into v_xt from public.payroll_expenses
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant payroll_expenses.driver_id'; end if;
    select count(*) into v_xt from public.financial_entries
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_entries.driver_id'; end if;
    select count(*) into v_xt from public.financial_categories
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_categories.driver_id'; end if;
    select count(*) into v_xt from public.financial_cost_centers
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_cost_centers.driver_id'; end if;
    select count(*) into v_xt from public.financial_documents
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_documents.driver_id'; end if;
    select count(*) into v_xt from public.financial_history
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_history.driver_id'; end if;
    select count(*) into v_xt from public.maintenance_records
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_records.driver_id'; end if;
    select count(*) into v_xt from public.maintenance_schedules
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_schedules.driver_id'; end if;
    select count(*) into v_xt from public.maintenance_history
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_history.driver_id'; end if;
    select count(*) into v_xt from public.maintenance_documents
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_documents.driver_id'; end if;
    select count(*) into v_xt from public.maintenance_parts
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_parts.driver_id'; end if;
    select count(*) into v_xt from public.maintenance_services
    where driver_id = any (v_driver_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_services.driver_id'; end if;
  end if;

  if cardinality(v_trip_ids) > 0 then
    select count(*) into v_xt from public.fuel_records
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_records.trip_id'; end if;
    select count(*) into v_xt from public.fuel_history
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_history.trip_id'; end if;
    select count(*) into v_xt from public.fuel_documents
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant fuel_documents.trip_id'; end if;
    select count(*) into v_xt from public.maintenance_records
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_records.trip_id'; end if;
    select count(*) into v_xt from public.maintenance_schedules
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_schedules.trip_id'; end if;
    select count(*) into v_xt from public.maintenance_history
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_history.trip_id'; end if;
    select count(*) into v_xt from public.maintenance_documents
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_documents.trip_id'; end if;
    select count(*) into v_xt from public.maintenance_parts
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_parts.trip_id'; end if;
    select count(*) into v_xt from public.maintenance_services
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant maintenance_services.trip_id'; end if;
    select count(*) into v_xt from public.financial_entries
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_entries.trip_id'; end if;
    select count(*) into v_xt from public.financial_categories
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_categories.trip_id'; end if;
    select count(*) into v_xt from public.financial_cost_centers
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_cost_centers.trip_id'; end if;
    select count(*) into v_xt from public.financial_documents
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_documents.trip_id'; end if;
    select count(*) into v_xt from public.financial_history
    where trip_id = any (v_trip_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_history.trip_id'; end if;
  end if;

  if cardinality(v_route_ids) > 0 then
    select count(*) into v_xt from public.trips
    where route_id = any (v_route_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant trips.route_id'; end if;
  end if;

  if cardinality(v_fuel_ids) > 0 then
    select count(*) into v_xt from public.financial_entries
    where fuel_record_id = any (v_fuel_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_entries.fuel_record_id'; end if;
    select count(*) into v_xt from public.financial_categories
    where fuel_record_id = any (v_fuel_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_categories.fuel_record_id'; end if;
    select count(*) into v_xt from public.financial_cost_centers
    where fuel_record_id = any (v_fuel_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_cost_centers.fuel_record_id'; end if;
    select count(*) into v_xt from public.financial_documents
    where fuel_record_id = any (v_fuel_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_documents.fuel_record_id'; end if;
    select count(*) into v_xt from public.financial_history
    where fuel_record_id = any (v_fuel_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_history.fuel_record_id'; end if;
  end if;

  if cardinality(v_maint_ids) > 0 then
    select count(*) into v_xt from public.financial_entries
    where maintenance_record_id = any (v_maint_ids)
      and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_entries.maintenance_record_id'; end if;
    select count(*) into v_xt from public.financial_categories
    where maintenance_record_id = any (v_maint_ids)
      and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_categories.maintenance_record_id'; end if;
    select count(*) into v_xt from public.financial_cost_centers
    where maintenance_record_id = any (v_maint_ids)
      and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_cost_centers.maintenance_record_id'; end if;
    select count(*) into v_xt from public.financial_documents
    where maintenance_record_id = any (v_maint_ids)
      and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_documents.maintenance_record_id'; end if;
    select count(*) into v_xt from public.financial_history
    where maintenance_record_id = any (v_maint_ids)
      and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_history.maintenance_record_id'; end if;
  end if;

  if cardinality(v_tire_ids) > 0 then
    select count(*) into v_xt from public.financial_entries
    where tire_id = any (v_tire_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_entries.tire_id'; end if;
    select count(*) into v_xt from public.financial_categories
    where tire_id = any (v_tire_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_categories.tire_id'; end if;
    select count(*) into v_xt from public.financial_cost_centers
    where tire_id = any (v_tire_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_cost_centers.tire_id'; end if;
    select count(*) into v_xt from public.financial_documents
    where tire_id = any (v_tire_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_documents.tire_id'; end if;
    select count(*) into v_xt from public.financial_history
    where tire_id = any (v_tire_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant financial_history.tire_id'; end if;
  end if;

  -- ---- financiamentos (116): cross-tenant ----
  if cardinality(v_vehicle_ids) > 0 then
    select count(*) into v_xt from public.vehicle_financing_vehicles
    where vehicle_id = any (v_vehicle_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant vehicle_financing_vehicles.vehicle_id'; end if;
  end if;
  if cardinality(v_supplier_ids) > 0 then
    select count(*) into v_xt from public.vehicle_financings
    where supplier_id = any (v_supplier_ids) and company_id is distinct from c_expected_company;
    if v_xt > 0 then raise exception 'hml_company_reset: cross-tenant vehicle_financings.supplier_id'; end if;
  end if;

  -- Liberar hard-delete de payroll na mesma tx (migration 091). NÃƒO Ã© autenticaÃ§Ã£o.
  perform set_config('app.allow_payroll_hard_delete', 'on', true);

  -- MutaÃ§Ã£o mÃ­nima e intencional em company_members (tabela preservada):
  -- sÃ³ default_branch_id apontando para filial nÃ£o-HQ â†’ HQ, para nÃ£o bloquear DELETE.
  update public.company_members
  set default_branch_id = v_hq_id,
      updated_at = now()
  where company_id = c_expected_company
    and default_branch_id is not null
    and default_branch_id = any (v_branch_ids);
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('members_default_branch_reassigned', v_count);

  -- ---- financiamentos (116): DELETE antes de vehicles e suppliers ----
  -- Pagamentos são somente-inclusão: o gatilho libera DELETE só com as GUCs
  -- deste reset (validadas acima) e só na empresa HML. Estornos antes dos
  -- pagamentos estornados; contratos renegociados antes dos de origem.
  -- company_enabled_modules é configuração da empresa: preservada.
  delete from public.vehicle_financing_history where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('vehicle_financing_history', v_count);

  delete from public.vehicle_financing_payments
  where company_id = c_expected_company and reverses_payment_id is not null;
  get diagnostics v_vf_count = row_count;
  delete from public.vehicle_financing_payments where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('vehicle_financing_payments', v_vf_count + v_count);

  delete from public.vehicle_financing_installments where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('vehicle_financing_installments', v_count);

  delete from public.vehicle_financing_vehicles where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('vehicle_financing_vehicles', v_count);

  v_vf_count := 0;
  loop
    delete from public.vehicle_financings f
    where f.company_id = c_expected_company
      and not exists (
        select 1 from public.vehicle_financings r
        where r.company_id = f.company_id and r.renegotiated_from_id = f.id
      );
    get diagnostics v_count = row_count;
    exit when v_count = 0;
    v_vf_count := v_vf_count + v_count;
  end loop;
  v_deleted := v_deleted || jsonb_build_object('vehicle_financings', v_vf_count);

  -- ---- DELETE full (company_id) na ordem de dependÃªncia ----
  delete from public.financial_history where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('financial_history', v_count);

  delete from public.financial_documents where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('financial_documents', v_count);

  delete from public.financial_entries where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('financial_entries', v_count);

  delete from public.payroll_expenses where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('payroll_expenses', v_count);

  delete from public.employees where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('employees', v_count);

  delete from public.fuel_history where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('fuel_history', v_count);

  delete from public.fuel_documents where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('fuel_documents', v_count);

  delete from public.fuel_records where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('fuel_records', v_count);

  delete from public.maintenance_parts where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('maintenance_parts', v_count);

  delete from public.maintenance_services where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('maintenance_services', v_count);

  delete from public.maintenance_schedules where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('maintenance_schedules', v_count);

  delete from public.maintenance_documents where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('maintenance_documents', v_count);

  delete from public.maintenance_history where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('maintenance_history', v_count);

  delete from public.maintenance_records where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('maintenance_records', v_count);

  delete from public.tire_documents where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('tire_documents', v_count);

  delete from public.tire_recaps where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('tire_recaps', v_count);

  delete from public.tire_inspections where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('tire_inspections', v_count);

  delete from public.tire_movements where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('tire_movements', v_count);

  delete from public.tire_history where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('tire_history', v_count);

  delete from public.tires where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('tires', v_count);

  delete from public.trip_locations where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('trip_locations', v_count);

  delete from public.trip_stops where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('trip_stops', v_count);

  delete from public.trip_expenses where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('trip_expenses', v_count);

  delete from public.trip_checklists where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('trip_checklists', v_count);

  delete from public.trip_occurrences where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('trip_occurrences', v_count);

  delete from public.trip_documents where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('trip_documents', v_count);

  delete from public.trip_history where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('trip_history', v_count);

  delete from public.trips where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('trips', v_count);

  delete from public.route_documents where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('route_documents', v_count);

  delete from public.route_history where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('route_history', v_count);

  delete from public.routes where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('routes', v_count);

  delete from public.customer_history where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('customer_history', v_count);

  delete from public.customer_documents where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('customer_documents', v_count);

  delete from public.customer_contract_items where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('customer_contract_items', v_count);

  delete from public.customer_contracts where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('customer_contracts', v_count);

  delete from public.customer_contacts where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('customer_contacts', v_count);

  delete from public.customer_addresses where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('customer_addresses', v_count);

  delete from public.customers where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('customers', v_count);

  delete from public.suppliers where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('suppliers', v_count);

  delete from public.driver_documents where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('driver_documents', v_count);

  delete from public.driver_history where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('driver_history', v_count);

  delete from public.drivers where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('drivers', v_count);

  delete from public.vehicle_documents where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('vehicle_documents', v_count);

  delete from public.vehicle_history where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('vehicle_history', v_count);

  delete from public.vehicles where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('vehicles', v_count);

  delete from public.vision_providers where company_id = c_expected_company;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('vision_providers', v_count);

  -- ---- DELETE seletivo (preserva sistema / HQ) ----
  delete from public.positions
  where company_id = c_expected_company and is_system = false;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('positions_custom', v_count);

  delete from public.cost_centers
  where company_id = c_expected_company and is_system = false;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('cost_centers_custom', v_count);

  delete from public.financial_cost_centers
  where company_id = c_expected_company and is_system = false;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('financial_cost_centers_custom', v_count);

  delete from public.financial_categories
  where company_id = c_expected_company and is_system = false;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('financial_categories_custom', v_count);

  delete from public.branches
  where company_id = c_expected_company
    and is_headquarters = false
    and id = any (v_branch_ids);
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('branches_non_hq', v_count);

  -- ---- pÃ³s-condiÃ§Ãµes (empty-guards do seed) ----
  select count(*) into v_count from public.branches
  where company_id = c_expected_company
    and is_headquarters = true
    and deleted_at is null
    and code = 'HQ'
    and id = v_hq_id;
  if v_count <> 1 then
    raise exception 'hml_company_reset: HQ nÃ£o preservada';
  end if;

  select count(*) into v_count from public.branches
  where company_id = c_expected_company and is_headquarters = false;
  if v_count > 0 then
    raise exception 'hml_company_reset: filiais nÃ£o-HQ residuais';
  end if;

  select count(*) into v_count from public.cost_centers
  where company_id = c_expected_company and is_system = false;
  if v_count > 0 then
    raise exception 'hml_company_reset: cost_centers custom residuais';
  end if;

  select count(*) into v_count from public.positions
  where company_id = c_expected_company and is_system = false;
  if v_count > 0 then
    raise exception 'hml_company_reset: positions custom residuais';
  end if;

  select count(*) into v_count from public.vehicles where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: vehicles residuais'; end if;
  select count(*) into v_count from public.drivers where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: drivers residuais'; end if;
  select count(*) into v_count from public.customers where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: customers residuais'; end if;
  select count(*) into v_count from public.suppliers where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: suppliers residuais'; end if;
  select count(*) into v_count from public.routes where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: routes residuais'; end if;
  select count(*) into v_count from public.trips where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: trips residuais'; end if;
  select count(*) into v_count from public.fuel_records where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: fuel_records residuais'; end if;
  select count(*) into v_count from public.maintenance_records where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: maintenance_records residuais'; end if;
  select count(*) into v_count from public.tires where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: tires residuais'; end if;
  select count(*) into v_count from public.employees where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: employees residuais'; end if;
  select count(*) into v_count from public.payroll_expenses where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: payroll_expenses residuais'; end if;
  select count(*) into v_count from public.financial_entries where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: financial_entries residuais'; end if;
  select count(*) into v_count from public.customer_contracts where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: customer_contracts residuais'; end if;
  select count(*) into v_count from public.vision_providers where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: vision_providers residuais'; end if;
  select count(*) into v_count from public.customer_history where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: customer_history residual'; end if;
  select count(*) into v_count from public.vehicle_history where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: vehicle_history residual'; end if;
  -- financiamentos (116)
  select count(*) into v_count from public.vehicle_financings where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: vehicle_financings residuais'; end if;
  select count(*) into v_count from public.vehicle_financing_vehicles where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: vehicle_financing_vehicles residuais'; end if;
  select count(*) into v_count from public.vehicle_financing_installments where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: vehicle_financing_installments residuais'; end if;
  select count(*) into v_count from public.vehicle_financing_payments where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: vehicle_financing_payments residuais'; end if;
  select count(*) into v_count from public.vehicle_financing_history where company_id = c_expected_company;
  if v_count > 0 then raise exception 'hml_company_reset: vehicle_financing_history residual'; end if;
  select count(*) into v_count from public.roles
  where company_id = c_expected_company and deleted_at is null;
  if v_count < 1 then raise exception 'hml_company_reset: roles de sistema ausentes'; end if;

  select count(*) into v_count from public.companies where id = c_expected_company;
  if v_count <> 1 then
    raise exception 'hml_company_reset: empresa-alvo ausente apÃ³s reset';
  end if;

  select count(*) into v_count from public.company_members
  where company_id = c_expected_company and deleted_at is null and status = 'active';
  if v_count < 1 then
    raise exception 'hml_company_reset: members ativos perdidos';
  end if;

  insert into public.hml_company_reset_audit_events (
    company_id, actor_profile_id, scope, result, counts, metadata
  ) values (
    c_expected_company,
    v_actor,
    c_scope,
    'reset_ok',
    v_deleted,
    jsonb_build_object(
      'companyIdPrefix', left(c_expected_company::text, 8),
      'actorPrefix', left(v_actor::text, 8),
      'hqPreserved', true,
      'slug', v_company_slug
    )
  );

  v_payload := jsonb_build_object(
    'status', 'reset_ok',
    'companyIdPrefix', left(c_expected_company::text, 8),
    'deleted', v_deleted,
    'actorPrefix', left(v_actor::text, 8),
    'hqPreserved', true,
    'audited', true
  );
  return v_payload;
end;
$$;

comment on function public.hml_reset_company_business_data(uuid, text) is
  'Reset transacional dos dados de negÃ³cio fictÃ­cios da empresa HML (preserva empresa/HQ/sistema/auth/roles/members). NÃƒO invocar sem autorizaÃ§Ã£o humana. Desativar com DROP FUNCTION apÃ³s o uso.';

-- Mitiga pg_default_acl (supabase_admin concede EXECUTE a anon/authenticated/service_role).
revoke all on function public.hml_reset_company_business_data(uuid, text) from public;
revoke all on function public.hml_reset_company_business_data(uuid, text) from anon;
revoke all on function public.hml_reset_company_business_data(uuid, text) from authenticated;
revoke all on function public.hml_reset_company_business_data(uuid, text) from service_role;

-- Sem GRANT EXECUTE.

-- ---------------------------------------------------------------------------
-- 7. Grants
-- ---------------------------------------------------------------------------

revoke all on function
  public.vehicle_financing_guard_vehicle_soft_delete(),
  public.vehicle_financing_check_parent_company(),
  public.vehicle_financing_payments_append_only(),
  public.vehicle_financing_duplicate_candidates(uuid, date, date, integer)
from public, anon, authenticated, service_role;

grant execute on function public.vehicle_financing_duplicate_candidates(uuid, date, date, integer)
  to authenticated;
