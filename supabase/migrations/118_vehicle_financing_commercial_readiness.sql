-- FleetControl — Módulo de Financiamento de Veículos: prontidão comercial
-- (auditoria de 07/12/2026). Três correções, sem alterar dados de movimento:
--
-- A1. Papel Financeiro em empresa nova nascia sem financiamentos:* (a lista
--     fechada da 089 é anterior ao módulo; a 115 só cobriu os papéis que já
--     existiam). Agora nasce com read, create e update (sem delete). Os papéis
--     Financeiro existentes ficam com exatamente read, create e update do
--     módulo: recebem as que faltam e perdem financiamentos:delete (dado pela
--     115). Nenhuma permissão de fora do módulo é tocada.
-- A2. P4: pagamento com data futura e estorno futuro ou anterior ao pagamento
--     eram aceitos. As RPCs passam a recusar, com "hoje" na data de São Paulo
--     (a mesma do app). O padrão da data do estorno também passa a ser São Paulo.
-- P5. As views de parcelas e saldos calculavam "vencida" com current_date
--     (UTC no Supabase): das 21h à meia-noite de São Paulo a parcela do dia
--     aparecia vencida. Agora usam a data de São Paulo. O app já usava.
--
-- Não habilita o módulo. Não altera contratos, parcelas nem pagamentos.
-- Reversão: database/rollback/financiamentos-118.sql.
-- Rodar a 118 só depois da 115, 116 e 117.

-- ---------------------------------------------------------------------------
-- A1. Papéis padrão de empresa nova (corpo da 089 + financiamentos no Financeiro)
-- ---------------------------------------------------------------------------

create or replace function public.seed_default_roles_for_company(
  p_company_id uuid,
  p_created_by uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_super_admin_id   uuid;
  v_administrador_id uuid;
  v_financeiro_id    uuid;
  v_operacional_id   uuid;
  v_cadastro_id      uuid;
  v_consulta_id      uuid;
begin
  if not exists (
    select 1 from public.roles
    where company_id = p_company_id and name = 'Super Admin' and deleted_at is null
  ) then
    insert into public.roles (company_id, name, description, is_system, created_by, updated_by)
    values (
      p_company_id,
      'Super Admin',
      'Acesso total à empresa (maior nível dentro do tenant)',
      true,
      p_created_by,
      p_created_by
    );
  end if;

  if not exists (
    select 1 from public.roles
    where company_id = p_company_id and name = 'Administrador' and deleted_at is null
  ) then
    insert into public.roles (company_id, name, description, is_system, created_by, updated_by)
    values (
      p_company_id,
      'Administrador',
      'Acesso administrativo amplo da empresa',
      true,
      p_created_by,
      p_created_by
    );
  end if;

  if not exists (
    select 1 from public.roles
    where company_id = p_company_id and name = 'Financeiro' and deleted_at is null
  ) then
    insert into public.roles (company_id, name, description, is_system, created_by, updated_by)
    values (
      p_company_id,
      'Financeiro',
      'Financeiro, DRE, rentabilidade e relatórios financeiros',
      true,
      p_created_by,
      p_created_by
    );
  end if;

  if not exists (
    select 1 from public.roles
    where company_id = p_company_id and name = 'Operacional' and deleted_at is null
  ) then
    insert into public.roles (company_id, name, description, is_system, created_by, updated_by)
    values (
      p_company_id,
      'Operacional',
      'Operações: viagens, abastecimentos, manutenção e pneus',
      true,
      p_created_by,
      p_created_by
    );
  end if;

  if not exists (
    select 1 from public.roles
    where company_id = p_company_id and name = 'Cadastro' and deleted_at is null
  ) then
    insert into public.roles (company_id, name, description, is_system, created_by, updated_by)
    values (
      p_company_id,
      'Cadastro',
      'Cadastros de veículos, motoristas, clientes e fornecedores',
      true,
      p_created_by,
      p_created_by
    );
  end if;

  if not exists (
    select 1 from public.roles
    where company_id = p_company_id and name = 'Consulta' and deleted_at is null
  ) then
    insert into public.roles (company_id, name, description, is_system, created_by, updated_by)
    values (
      p_company_id,
      'Consulta',
      'Somente leitura nos módulos disponíveis',
      true,
      p_created_by,
      p_created_by
    );
  end if;

  select id into v_super_admin_id
  from public.roles
  where company_id = p_company_id and name = 'Super Admin' and deleted_at is null;

  select id into v_administrador_id
  from public.roles
  where company_id = p_company_id and name = 'Administrador' and deleted_at is null;

  select id into v_financeiro_id
  from public.roles
  where company_id = p_company_id and name = 'Financeiro' and deleted_at is null;

  select id into v_operacional_id
  from public.roles
  where company_id = p_company_id and name = 'Operacional' and deleted_at is null;

  select id into v_cadastro_id
  from public.roles
  where company_id = p_company_id and name = 'Cadastro' and deleted_at is null;

  select id into v_consulta_id
  from public.roles
  where company_id = p_company_id and name = 'Consulta' and deleted_at is null;

  insert into public.role_permissions (role_id, permission_id, company_id, created_by)
  select v_super_admin_id, p.id, p_company_id, p_created_by
  from public.permissions p
  on conflict do nothing;

  insert into public.role_permissions (role_id, permission_id, company_id, created_by)
  select v_administrador_id, p.id, p_company_id, p_created_by
  from public.permissions p
  on conflict do nothing;

  insert into public.role_permissions (role_id, permission_id, company_id, created_by)
  select v_financeiro_id, p.id, p_company_id, p_created_by
  from public.permissions p
  where p.code in (
    'companies:read',
    'branches:read',
    'financeiro:read', 'financeiro:create', 'financeiro:update', 'financeiro:delete',
    'financeiro_fluxo:read',
    'financeiro_pagar:read',
    'financeiro_receber:read',
    -- 118: financiamentos sem delete (cancelar contrato fica com Administrador e Super Admin).
    'financiamentos:read', 'financiamentos:create', 'financiamentos:update',
    'customers:read',
    'suppliers:read',
    'vehicles:read',
    'drivers:read',
    'trips:read',
    'routes:read',
    'fuel:read',
    'maintenance:read',
    'tires:read'
  )
  on conflict do nothing;

  insert into public.role_permissions (role_id, permission_id, company_id, created_by)
  select v_operacional_id, p.id, p_company_id, p_created_by
  from public.permissions p
  where p.code in (
    'companies:read',
    'branches:read',
    'vehicles:read', 'vehicles:create', 'vehicles:update',
    'drivers:read', 'drivers:create', 'drivers:update',
    'trips:read', 'trips:create', 'trips:update',
    'routes:read', 'routes:create', 'routes:update',
    'fuel:read', 'fuel:create', 'fuel:update',
    'maintenance:read', 'maintenance:create', 'maintenance:update',
    'tires:read', 'tires:create', 'tires:update',
    'customers:read',
    'suppliers:read',
    'vision_providers:read', 'vision_providers:create', 'vision_providers:update'
  )
  on conflict do nothing;

  insert into public.role_permissions (role_id, permission_id, company_id, created_by)
  select v_cadastro_id, p.id, p_company_id, p_created_by
  from public.permissions p
  where p.code in (
    'companies:read',
    'branches:read',
    'profiles:read',
    'vehicles:read', 'vehicles:create', 'vehicles:update',
    'drivers:read', 'drivers:create', 'drivers:update',
    'customers:read', 'customers:create', 'customers:update',
    'suppliers:read', 'suppliers:create', 'suppliers:update',
    'routes:read', 'routes:create', 'routes:update',
    'trips:read',
    'fuel:read',
    'maintenance:read',
    'tires:read',
    'vision_providers:read', 'vision_providers:create', 'vision_providers:update'
  )
  on conflict do nothing;

  insert into public.role_permissions (role_id, permission_id, company_id, created_by)
  select v_consulta_id, p.id, p_company_id, p_created_by
  from public.permissions p
  where p.action = 'read'
  on conflict do nothing;

  perform public.seed_financial_defaults_for_company(p_company_id, p_created_by);
end;
$$;


-- ---------------------------------------------------------------------------
-- A1. Papéis Financeiro existentes: exatamente read, create e update do módulo
-- (acrescenta as que faltam aos papéis ativos e retira financiamentos:delete
-- de todo papel chamado Financeiro, inclusive excluído, para que não volte se
-- for restaurado; nada de fora do módulo e nenhum outro papel é tocado)
-- ---------------------------------------------------------------------------

insert into public.role_permissions (role_id, permission_id, company_id, created_by)
select r.id, p.id, r.company_id, null
from public.roles r
cross join public.permissions p
where r.deleted_at is null
  and r.name = 'Financeiro'
  and p.code in ('financiamentos:read', 'financiamentos:create', 'financiamentos:update')
on conflict do nothing;

delete from public.role_permissions rp
using public.roles r, public.permissions p
where rp.role_id = r.id
  and rp.permission_id = p.id
  and r.name = 'Financeiro'
  and p.code = 'financiamentos:delete';

-- ---------------------------------------------------------------------------
-- A2. Datas de pagamento e estorno (corpos da 115 + checagem de data)
-- ---------------------------------------------------------------------------

create or replace function public.register_vehicle_financing_payment(
  p_installment_id uuid,
  p_payment_date date,
  p_amount numeric,
  p_idempotency_key text,
  p_late_charges_amount numeric default 0,
  p_creditor_allocation jsonb default null,
  p_payment_method text default null,
  p_receipt_path text default null,
  p_notes text default null
)
returns public.vehicle_financing_payments
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inst public.vehicle_financing_installments;
  v_fin public.vehicle_financings;
  v_existing public.vehicle_financing_payments;
  v_result public.vehicle_financing_payments;
  v_late numeric(12, 2) := coalesce(p_late_charges_amount, 0);
  v_net numeric(12, 2);
  v_open_total numeric(12, 2);
  v_open_interest numeric(12, 2);
  v_open_principal numeric(12, 2);
  v_open_charges numeric(12, 2);
  v_int numeric(12, 2) := 0;
  v_pri numeric(12, 2) := 0;
  v_chg numeric(12, 2) := 0;
  v_source text;
begin
  if auth.uid() is null then
    raise exception 'Sessão obrigatória' using errcode = '42501';
  end if;

  select * into v_inst
  from public.vehicle_financing_installments
  where id = p_installment_id
  for update;
  if not found or not public.vehicle_financing_allowed(v_inst.company_id, 'create') then
    raise exception 'Parcela não encontrada ou sem permissão para registrar pagamento' using errcode = '42501';
  end if;

  select * into v_existing
  from public.vehicle_financing_payments
  where company_id = v_inst.company_id and idempotency_key = p_idempotency_key;
  if found then
    if v_existing.installment_id <> p_installment_id or v_existing.amount <> p_amount then
      raise exception 'Chave de idempotência já usada em outro pagamento' using errcode = '23505';
    end if;
    return v_existing;
  end if;

  select * into v_fin
  from public.vehicle_financings
  where company_id = v_inst.company_id and id = v_inst.financing_id;

  if v_inst.status = 'cancelled' or v_fin.status = 'cancelled' or v_fin.deleted_at is not null then
    raise exception 'Parcela ou contrato cancelado' using errcode = '22023';
  end if;
  if p_payment_date is null or p_amount is null or p_amount <= 0 or v_late < 0 or v_late > p_amount then
    raise exception 'Data, valor do pagamento ou encargos de atraso inválidos' using errcode = '22023';
  end if;
  -- 118 (P4): sem pagamento com data futura; "hoje" é a data de São Paulo, como no app.
  if p_payment_date > (timezone('America/Sao_Paulo', now()))::date then
    raise exception 'A data do pagamento não pode ser futura.' using errcode = '22023';
  end if;

  v_net := p_amount - v_late;
  v_open_total := v_inst.total_amount - v_inst.paid_total;
  if v_net > v_open_total then
    raise exception 'Pagamento (% sem encargos de atraso) maior que o saldo da parcela (%)', v_net, v_open_total
      using errcode = '22023';
  end if;
  if v_net < v_open_total and not v_fin.allows_partial_payment then
    raise exception 'O contrato não permite pagamento parcial; saldo da parcela: %', v_open_total
      using errcode = '22023';
  end if;

  if p_creditor_allocation is not null and v_inst.composition_source = 'unknown' then
    raise exception 'Informe primeiro juros e principal da parcela, como discriminados pelo credor'
      using errcode = '22023';
  end if;

  if p_creditor_allocation is not null then
    -- 1º: discriminação do credor.
    v_source := 'creditor_statement';
    v_int := coalesce((p_creditor_allocation ->> 'interest')::numeric, 0);
    v_pri := coalesce((p_creditor_allocation ->> 'principal')::numeric, 0);
    v_chg := coalesce((p_creditor_allocation ->> 'charges')::numeric, 0);
    if v_int < 0 or v_pri < 0 or v_chg < 0 or v_int + v_pri + v_chg > v_net then
      raise exception 'Discriminação do credor inválida para o valor pago' using errcode = '22023';
    end if;
    v_open_interest := v_inst.interest_amount - v_inst.applied_interest_total;
    v_open_principal := v_inst.principal_amount - v_inst.applied_principal_total;
    v_open_charges := v_inst.charges_amount - v_inst.applied_charges_total;
    if v_int > v_open_interest or v_pri > v_open_principal or v_chg > v_open_charges then
      raise exception 'Discriminação do credor excede juros, principal ou encargos em aberto'
        using errcode = '22023';
    end if;
  elsif v_inst.composition_source = 'unknown' then
    -- Sem composição não há o que aplicar: nada é estimado (decisão 2).
    v_source := 'unknown_composition';
  elsif v_fin.payment_allocation_rule = 'contract_clause' then
    -- 2º: cláusula contratual — o sistema não interpreta o texto da cláusula.
    raise exception 'O contrato define a ordem de aplicação em cláusula; informe a aplicação conforme ela'
      using errcode = '22023';
  else
    -- 3º: juros vencidos antes do capital (art. 354 do Código Civil).
    -- Encargos sem prioridade presumida: ficam em aberto.
    v_source := 'legal_default';
    v_open_interest := v_inst.interest_amount - v_inst.applied_interest_total;
    v_open_principal := v_inst.principal_amount - v_inst.applied_principal_total;
    v_int := least(v_net, greatest(v_open_interest, 0));
    v_pri := least(v_net - v_int, greatest(v_open_principal, 0));
  end if;

  insert into public.vehicle_financing_payments (
    company_id, installment_id, kind, payment_date, amount, late_charges_amount,
    applied_interest, applied_principal, applied_charges, unapplied_amount,
    allocation_source, payment_method, receipt_path, notes, idempotency_key, created_by
  )
  values (
    v_inst.company_id, v_inst.id, 'payment', p_payment_date, p_amount, v_late,
    v_int, v_pri, v_chg, v_net - v_int - v_pri - v_chg,
    v_source, p_payment_method, p_receipt_path, p_notes, p_idempotency_key, auth.uid()
  )
  returning * into v_result;

  return v_result;
end;
$$;


create or replace function public.reverse_vehicle_financing_payment(
  p_payment_id uuid,
  p_reason text,
  p_idempotency_key text,
  p_reversal_date date default (timezone('America/Sao_Paulo', now()))::date
)
returns public.vehicle_financing_payments
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pay public.vehicle_financing_payments;
  v_existing public.vehicle_financing_payments;
  v_result public.vehicle_financing_payments;
  v_date date := coalesce(p_reversal_date, (timezone('America/Sao_Paulo', now()))::date);
begin
  if auth.uid() is null then
    raise exception 'Sessão obrigatória' using errcode = '42501';
  end if;

  select * into v_pay from public.vehicle_financing_payments where id = p_payment_id;
  if not found or v_pay.kind <> 'payment'
     or not public.vehicle_financing_allowed(v_pay.company_id, 'create') then
    raise exception 'Pagamento não encontrado ou sem permissão para estornar' using errcode = '42501';
  end if;

  perform 1 from public.vehicle_financing_installments
  where company_id = v_pay.company_id and id = v_pay.installment_id
  for update;

  select * into v_existing
  from public.vehicle_financing_payments
  where company_id = v_pay.company_id and idempotency_key = p_idempotency_key;
  if found then
    if v_existing.reverses_payment_id is distinct from p_payment_id then
      raise exception 'Chave de idempotência já usada em outro movimento' using errcode = '23505';
    end if;
    return v_existing;
  end if;

  if nullif(btrim(p_reason), '') is null then
    raise exception 'Informe o motivo do estorno' using errcode = '22023';
  end if;
  -- 118 (P4): o estorno não pode ser futuro nem anterior ao pagamento estornado.
  if v_date > (timezone('America/Sao_Paulo', now()))::date then
    raise exception 'A data do estorno não pode ser futura.' using errcode = '22023';
  end if;
  if v_date < v_pay.payment_date then
    raise exception 'A data do estorno não pode ser anterior à do pagamento (%).', to_char(v_pay.payment_date, 'DD/MM/YYYY')
      using errcode = '22023';
  end if;

  insert into public.vehicle_financing_payments (
    company_id, installment_id, kind, reverses_payment_id, payment_date, amount, late_charges_amount,
    applied_interest, applied_principal, applied_charges, unapplied_amount,
    allocation_source, payment_method, reason, idempotency_key, created_by
  )
  values (
    v_pay.company_id, v_pay.installment_id, 'reversal', v_pay.id, v_date, v_pay.amount,
    v_pay.late_charges_amount, v_pay.applied_interest, v_pay.applied_principal, v_pay.applied_charges,
    v_pay.unapplied_amount, v_pay.allocation_source, v_pay.payment_method, p_reason,
    p_idempotency_key, auth.uid()
  )
  returning * into v_result;

  return v_result;
end;
$$;


-- ---------------------------------------------------------------------------
-- P5. Views com a data de São Paulo (mesmas colunas da 115)
-- ---------------------------------------------------------------------------

create or replace view public.vehicle_financing_installment_status
with (security_invoker = true)
as
select
  i.*,
  case when i.status = 'cancelled' then 0 else i.total_amount - i.paid_total end as open_amount,
  (i.status in ('pending', 'partially_paid') and i.due_date < (timezone('America/Sao_Paulo', now()))::date) as is_overdue,
  case
    when i.status in ('pending', 'partially_paid') and i.due_date < (timezone('America/Sao_Paulo', now()))::date
      then (timezone('America/Sao_Paulo', now()))::date - i.due_date
    else 0
  end as days_overdue
from public.vehicle_financing_installments i
join public.vehicle_financings f
  on f.company_id = i.company_id and f.id = i.financing_id
where f.deleted_at is null;


create or replace view public.vehicle_financing_balances
with (security_invoker = true)
as
select
  f.company_id,
  f.id as financing_id,
  f.status,
  f.financed_amount,
  coalesce(bool_and(i.composition_source <> 'unknown') filter (where i.status <> 'cancelled'), false)
    as composition_known,
  coalesce(sum(i.applied_principal_total), 0) as principal_paid,
  case
    when coalesce(bool_and(i.composition_source <> 'unknown') filter (where i.status <> 'cancelled'), false)
      then f.financed_amount - coalesce(sum(i.applied_principal_total), 0)
  end as outstanding_principal,
  coalesce(sum(i.total_amount - i.paid_total) filter (where i.status in ('pending', 'partially_paid')), 0)
    as remaining_nominal,
  count(*) filter (where i.status in ('pending', 'partially_paid') and i.due_date < (timezone('America/Sao_Paulo', now()))::date)
    as overdue_count,
  coalesce(sum(i.total_amount - i.paid_total)
    filter (where i.status in ('pending', 'partially_paid') and i.due_date < (timezone('America/Sao_Paulo', now()))::date), 0)
    as overdue_amount
from public.vehicle_financings f
left join public.vehicle_financing_installments i
  on i.company_id = f.company_id and i.financing_id = f.id
where f.deleted_at is null
group by f.company_id, f.id, f.status, f.financed_amount;

