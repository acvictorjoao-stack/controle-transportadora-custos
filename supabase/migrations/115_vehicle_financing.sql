-- FleetControl — Módulo de Financiamento de Veículos, etapa 2 (banco)
--
-- Planejamento aprovado em 2026-11-30 (10 decisões). Esta migration é só
-- aditiva: cria objetos novos e NÃO altera nenhuma tabela, view ou função
-- existente.
--
-- Regras que ela garante no banco:
--   - Nada do módulo é gravado em financial_entries (decisão 7): o DRE, Contas a
--     Pagar e o Fluxo de Caixa atuais não enxergam o financiamento.
--   - Juros, encargos, amortização e pagamento ficam em colunas separadas.
--   - Composição desconhecida = juros e principal nulos; nenhuma estimativa
--     (decisão 2).
--   - Pagamento parcial só quando o contrato permite; aplicação: o que o credor
--     discriminar, senão a cláusula do contrato, senão juros vencidos antes do
--     capital (art. 354 do Código Civil). Encargos sem prioridade presumida
--     (decisão 4).
--   - Módulo desligado por padrão: as policies exigem a habilitação da empresa
--     em company_enabled_modules, que só o service_role grava (decisão 8).
--   - authenticated só LÊ as tabelas do módulo. Toda gravação passa pelas RPCs
--     (security definer, com checagem explícita de habilitação + permissão e
--     escopo pela empresa do registro). Triggers protegem o que é estrutural
--     mesmo contra o dono do banco: contrato e vínculos não mudam depois de
--     criados (exceto campos descritivos e encerramento de vínculo), e parcela
--     com pagamento registrado não muda.
--
-- Dependências conhecidas (revisão da auditoria do PR #24):
--   - Ferramentas de reset/hard delete das migrations 102, 103 e 104 usam
--     listas fixas de tabelas e NÃO conhecem as tabelas deste módulo. Com o
--     módulo vazio nada muda. Com dados do módulo numa empresa, a exclusão de
--     vehicles, suppliers ou companies dessas ferramentas falha nas FKs
--     RESTRICT daqui e a transação inteira é desfeita (falha segura, sem perda
--     parcial). Antes de habilitar o módulo para uma empresa que passe por
--     reset, essas ferramentas precisam incluir as tabelas novas (migration
--     própria, com autorização).
--   - Tipos TypeScript (supabase/types/database.ts) só depois de aplicada.
--
-- Reversão: database/rollback/financiamentos-115.sql.

-- ---------------------------------------------------------------------------
-- 1. Habilitação por empresa
-- ---------------------------------------------------------------------------

create table public.company_enabled_modules (
  company_id   uuid not null references public.companies (id) on delete restrict,
  module_code  text not null,
  enabled_at   timestamptz not null default timezone('utc', now()),
  enabled_by   uuid references public.profiles (id) on delete set null,
  notes        text,
  primary key (company_id, module_code),
  constraint company_enabled_modules_code_check
    check (module_code in ('vehicle_financing'))
);

comment on table public.company_enabled_modules is
  'Módulos liberados por empresa. Sem linha = desligado. Gravação só pelo service_role.';

alter table public.company_enabled_modules enable row level security;
-- Sem policies: authenticated e anon não leem nem gravam a tabela.

-- Só responde "habilitado" para membro da empresa (ou dono da plataforma
-- atuando por ela) e para chamadas de servidor sem usuário (service_role).
-- Não revela a habilitação de uma empresa a usuários de outra.
create or replace function public.company_module_enabled(
  p_company_id uuid,
  p_module_code text
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
      select 1
      from public.company_enabled_modules m
      where m.company_id = p_company_id
        and m.module_code = p_module_code
    )
    and (auth.uid() is null or public.is_company_member(p_company_id));
$$;

comment on function public.company_module_enabled(uuid, text) is
  'true quando o módulo foi habilitado para a empresa e quem pergunta é membro dela (ou servidor)';

-- Regra única de acesso do módulo: empresa habilitada E permissão do usuário.
create or replace function public.vehicle_financing_allowed(
  p_company_id uuid,
  p_action text
)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select public.company_module_enabled(p_company_id, 'vehicle_financing')
     and public.has_company_permission(p_company_id, 'financiamentos:' || p_action);
$$;

-- ---------------------------------------------------------------------------
-- 2. Permissões (catálogo + papéis existentes)
-- ---------------------------------------------------------------------------
-- Só têm efeito nas empresas habilitadas. Super Admin e Administrador já
-- recebem o catálogo inteiro em empresas novas (migration 089); aqui também
-- recebem nas empresas existentes, junto com Financeiro. Consulta: leitura.

insert into public.permissions (code, resource, action, description)
values
  ('financiamentos:read',   'financiamentos', 'read',   'Ver contratos, parcelas e custos de financiamento'),
  ('financiamentos:create', 'financiamentos', 'create', 'Cadastrar contratos e registrar pagamentos de financiamento'),
  ('financiamentos:update', 'financiamentos', 'update', 'Editar dados descritivos, composição, parcelas e veículos de financiamento'),
  ('financiamentos:delete', 'financiamentos', 'delete', 'Cancelar contratos de financiamento sem pagamento')
on conflict (code) do nothing;

insert into public.role_permissions (role_id, permission_id, company_id, created_by)
select r.id, p.id, r.company_id, null
from public.roles r
cross join public.permissions p
where r.deleted_at is null
  and r.name in ('Super Admin', 'Administrador', 'Financeiro')
  and p.code like 'financiamentos:%'
on conflict do nothing;

insert into public.role_permissions (role_id, permission_id, company_id, created_by)
select r.id, p.id, r.company_id, null
from public.roles r
cross join public.permissions p
where r.deleted_at is null
  and r.name = 'Consulta'
  and p.code = 'financiamentos:read'
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 3. Contratos
-- ---------------------------------------------------------------------------

create table public.vehicle_financings (
  id                       uuid primary key default gen_random_uuid(),
  company_id               uuid not null references public.companies (id) on delete restrict,
  creditor_name            text not null,
  supplier_id              uuid references public.suppliers (id) on delete restrict,
  contract_number          text,
  title                    text not null,
  contract_date            date not null,
  first_due_date           date not null,
  expected_end_date        date not null,
  financed_amount          numeric(14, 2) not null,
  down_payment             numeric(14, 2) not null default 0,
  installment_count        integer not null,
  installment_amount       numeric(12, 2) not null,
  interest_rate            numeric(9, 6),
  rate_period              text,
  amortization_system      text not null default 'unknown',
  allows_partial_payment   boolean not null default false,
  payment_allocation_rule  text not null default 'legal_default',
  allocation_clause_text   text,
  vehicle_split_mode       text not null default 'single',
  status                   text not null default 'active',
  renegotiated_from_id     uuid,
  creation_request_id      text not null,
  notes                    text,
  created_at               timestamptz not null default timezone('utc', now()),
  updated_at               timestamptz not null default timezone('utc', now()),
  created_by               uuid references public.profiles (id) on delete set null,
  updated_by               uuid references public.profiles (id) on delete set null,
  deleted_at               timestamptz,

  constraint vehicle_financings_company_id_key unique (company_id, id),
  constraint vehicle_financings_request_key unique (company_id, creation_request_id),
  constraint vehicle_financings_renegotiated_from_fkey
    foreign key (company_id, renegotiated_from_id)
    references public.vehicle_financings (company_id, id) on delete restrict,
  constraint vehicle_financings_creditor_check check (btrim(creditor_name) <> ''),
  constraint vehicle_financings_title_check check (btrim(title) <> ''),
  constraint vehicle_financings_request_check check (btrim(creation_request_id) <> ''),
  constraint vehicle_financings_amounts_check
    check (financed_amount >= 0 and down_payment >= 0 and installment_amount > 0),
  constraint vehicle_financings_count_check check (installment_count between 1 and 360),
  constraint vehicle_financings_dates_check check (expected_end_date >= first_due_date),
  constraint vehicle_financings_rate_check
    check (
      (interest_rate is null and rate_period is null)
      or (interest_rate >= 0 and rate_period in ('monthly', 'yearly'))
    ),
  constraint vehicle_financings_system_check
    check (amortization_system in ('price', 'sac', 'other', 'unknown')),
  constraint vehicle_financings_computed_needs_rate_check
    check (amortization_system not in ('price', 'sac') or interest_rate is not null),
  constraint vehicle_financings_allocation_rule_check
    check (payment_allocation_rule in ('contract_clause', 'legal_default')),
  constraint vehicle_financings_clause_text_check
    check (
      payment_allocation_rule <> 'contract_clause'
      or nullif(btrim(allocation_clause_text), '') is not null
    ),
  constraint vehicle_financings_split_mode_check
    check (vehicle_split_mode in ('single', 'percent')),
  constraint vehicle_financings_status_check
    check (status in ('active', 'settled', 'renegotiated', 'cancelled')),
  constraint vehicle_financings_not_self_check check (renegotiated_from_id is distinct from id)
);

create unique index idx_vehicle_financings_contract_number
  on public.vehicle_financings (company_id, upper(btrim(creditor_name)), upper(btrim(contract_number)))
  where contract_number is not null
    and btrim(contract_number) <> ''
    and deleted_at is null
    and status <> 'cancelled';

create index idx_vehicle_financings_company_status
  on public.vehicle_financings (company_id, status)
  where deleted_at is null;

create trigger vehicle_financings_set_updated_at
  before update on public.vehicle_financings
  for each row execute function public.set_updated_at();

comment on table public.vehicle_financings is
  'Contratos de financiamento de veículos. Fora de financial_entries (decisão 7).';

-- ---------------------------------------------------------------------------
-- 4. Veículos do contrato
-- ---------------------------------------------------------------------------

create table public.vehicle_financing_vehicles (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies (id) on delete restrict,
  financing_id   uuid not null,
  vehicle_id     uuid not null references public.vehicles (id) on delete restrict,
  share_percent  numeric(7, 4) not null,
  start_date     date not null,
  end_date       date,
  notes          text,
  created_at     timestamptz not null default timezone('utc', now()),
  updated_at     timestamptz not null default timezone('utc', now()),
  created_by     uuid references public.profiles (id) on delete set null,
  updated_by     uuid references public.profiles (id) on delete set null,

  constraint vehicle_financing_vehicles_company_id_key unique (company_id, id),
  constraint vehicle_financing_vehicles_financing_fkey
    foreign key (company_id, financing_id)
    references public.vehicle_financings (company_id, id) on delete restrict,
  constraint vehicle_financing_vehicles_share_check
    check (share_percent > 0 and share_percent <= 100),
  constraint vehicle_financing_vehicles_period_check
    check (end_date is null or end_date >= start_date)
);

create index idx_vehicle_financing_vehicles_financing
  on public.vehicle_financing_vehicles (company_id, financing_id);
create index idx_vehicle_financing_vehicles_vehicle
  on public.vehicle_financing_vehicles (company_id, vehicle_id);

create trigger vehicle_financing_vehicles_set_updated_at
  before update on public.vehicle_financing_vehicles
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 5. Parcelas
-- ---------------------------------------------------------------------------

create table public.vehicle_financing_installments (
  id                       uuid primary key default gen_random_uuid(),
  company_id               uuid not null references public.companies (id) on delete restrict,
  financing_id             uuid not null,
  number                   integer not null,
  due_date                 date not null,
  competence_month         date generated always as ((date_trunc('month', due_date::timestamp))::date) stored,
  principal_amount         numeric(12, 2),
  interest_amount          numeric(12, 2),
  charges_amount           numeric(12, 2) not null default 0,
  total_amount             numeric(12, 2) not null,
  composition_source       text not null,
  status                   text not null default 'pending',
  paid_total               numeric(12, 2) not null default 0,
  applied_interest_total   numeric(12, 2) not null default 0,
  applied_principal_total  numeric(12, 2) not null default 0,
  applied_charges_total    numeric(12, 2) not null default 0,
  cancelled_at             timestamptz,
  notes                    text,
  created_at               timestamptz not null default timezone('utc', now()),
  updated_at               timestamptz not null default timezone('utc', now()),
  created_by               uuid references public.profiles (id) on delete set null,
  updated_by               uuid references public.profiles (id) on delete set null,

  constraint vehicle_financing_installments_company_id_key unique (company_id, id),
  constraint vehicle_financing_installments_number_key unique (financing_id, number),
  constraint vehicle_financing_installments_financing_fkey
    foreign key (company_id, financing_id)
    references public.vehicle_financings (company_id, id) on delete restrict,
  constraint vehicle_financing_installments_number_check check (number > 0),
  constraint vehicle_financing_installments_amounts_check
    check (
      total_amount > 0
      and charges_amount >= 0
      and (principal_amount is null or principal_amount >= 0)
      and (interest_amount is null or interest_amount >= 0)
    ),
  constraint vehicle_financing_installments_source_check
    check (composition_source in ('informed', 'computed_price', 'computed_sac', 'unknown')),
  -- Decisão 2: composição desconhecida não tem juros nem principal, nunca estimados.
  constraint vehicle_financing_installments_composition_check
    check (
      (composition_source = 'unknown'
        and principal_amount is null
        and interest_amount is null)
      or (composition_source <> 'unknown'
        and principal_amount is not null
        and interest_amount is not null
        and principal_amount + interest_amount + charges_amount = total_amount)
    ),
  constraint vehicle_financing_installments_status_check
    check (status in ('pending', 'partially_paid', 'paid', 'cancelled')),
  constraint vehicle_financing_installments_paid_check
    check (
      paid_total >= 0
      and applied_interest_total >= 0
      and applied_principal_total >= 0
      and applied_charges_total >= 0
      and paid_total <= total_amount
    ),
  constraint vehicle_financing_installments_cancel_check
    check ((status = 'cancelled') = (cancelled_at is not null))
);

create index idx_vehicle_financing_installments_competence
  on public.vehicle_financing_installments (company_id, competence_month);
create index idx_vehicle_financing_installments_open_due
  on public.vehicle_financing_installments (company_id, due_date)
  where status in ('pending', 'partially_paid');

create trigger vehicle_financing_installments_set_updated_at
  before update on public.vehicle_financing_installments
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 6. Pagamentos (só inclusão)
-- ---------------------------------------------------------------------------

create table public.vehicle_financing_payments (
  id                   uuid primary key default gen_random_uuid(),
  company_id           uuid not null references public.companies (id) on delete restrict,
  installment_id       uuid not null,
  kind                 text not null,
  reverses_payment_id  uuid,
  payment_date         date not null,
  amount               numeric(12, 2) not null,
  late_charges_amount  numeric(12, 2) not null default 0,
  applied_interest     numeric(12, 2) not null default 0,
  applied_principal    numeric(12, 2) not null default 0,
  applied_charges      numeric(12, 2) not null default 0,
  unapplied_amount     numeric(12, 2) not null default 0,
  allocation_source    text not null,
  payment_method       text,
  receipt_path         text,
  reason               text,
  notes                text,
  idempotency_key      text not null,
  created_at           timestamptz not null default timezone('utc', now()),
  created_by           uuid references public.profiles (id) on delete set null,

  constraint vehicle_financing_payments_company_id_key unique (company_id, id),
  constraint vehicle_financing_payments_installment_fkey
    foreign key (company_id, installment_id)
    references public.vehicle_financing_installments (company_id, id) on delete restrict,
  constraint vehicle_financing_payments_reverses_fkey
    foreign key (company_id, reverses_payment_id)
    references public.vehicle_financing_payments (company_id, id) on delete restrict,
  constraint vehicle_financing_payments_kind_check check (kind in ('payment', 'reversal')),
  constraint vehicle_financing_payments_reversal_target_check
    check ((kind = 'reversal') = (reverses_payment_id is not null)),
  constraint vehicle_financing_payments_reversal_reason_check
    check (kind = 'payment' or nullif(btrim(reason), '') is not null),
  constraint vehicle_financing_payments_amounts_check
    check (
      amount > 0
      and late_charges_amount >= 0
      and applied_interest >= 0
      and applied_principal >= 0
      and applied_charges >= 0
      and unapplied_amount >= 0
      and applied_interest + applied_principal + applied_charges + unapplied_amount + late_charges_amount = amount
    ),
  constraint vehicle_financing_payments_source_check
    check (allocation_source in ('creditor_statement', 'contract_clause', 'legal_default', 'unknown_composition')),
  constraint vehicle_financing_payments_method_check
    check (
      payment_method is null
      or payment_method in ('pix', 'bank_transfer', 'boleto', 'cash', 'card', 'debit_account', 'other')
    ),
  constraint vehicle_financing_payments_idempotency_check
    check (btrim(idempotency_key) <> '')
);

create unique index idx_vehicle_financing_payments_idempotency
  on public.vehicle_financing_payments (company_id, idempotency_key);

create unique index idx_vehicle_financing_payments_single_reversal
  on public.vehicle_financing_payments (reverses_payment_id)
  where reverses_payment_id is not null;

create index idx_vehicle_financing_payments_installment
  on public.vehicle_financing_payments (company_id, installment_id);
create index idx_vehicle_financing_payments_date
  on public.vehicle_financing_payments (company_id, payment_date);

-- ---------------------------------------------------------------------------
-- 7. Histórico
-- ---------------------------------------------------------------------------

create table public.vehicle_financing_history (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies (id) on delete restrict,
  financing_id  uuid,
  entity        text not null,
  entity_id     uuid not null,
  action        text not null,
  changes       jsonb not null default '{}'::jsonb,
  actor_id      uuid,
  created_at    timestamptz not null default timezone('utc', now()),

  constraint vehicle_financing_history_entity_check
    check (entity in ('financing', 'vehicle_link', 'installment', 'payment')),
  constraint vehicle_financing_history_action_check
    check (action in ('insert', 'update'))
);

create index idx_vehicle_financing_history_financing
  on public.vehicle_financing_history (company_id, financing_id, created_at);

-- ---------------------------------------------------------------------------
-- 8. Triggers de integridade
-- ---------------------------------------------------------------------------

-- Pai sem (company_id, id) único (vehicles, suppliers): mesma empresa por trigger,
-- sem alterar as tabelas existentes.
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
    if not exists (
      select 1 from public.vehicles v
      where v.id = new.vehicle_id
        and v.company_id = new.company_id
        and v.deleted_at is null
    ) then
      raise exception 'Veículo não pertence à empresa do contrato'
        using errcode = '23503';
    end if;
  end if;
  return new;
end;
$$;

create trigger vehicle_financings_check_parent_company
  before insert or update of supplier_id, company_id on public.vehicle_financings
  for each row execute function public.vehicle_financing_check_parent_company();

create trigger vehicle_financing_vehicles_check_parent_company
  before insert or update of vehicle_id, company_id on public.vehicle_financing_vehicles
  for each row execute function public.vehicle_financing_check_parent_company();

-- Contrato: depois de criado, só mudam os campos descritivos, o status (a
-- partir de 'active') e a exclusão lógica. Vale até para o dono do banco.
create or replace function public.vehicle_financing_guard_contract()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  c_mutable constant text[] := array[
    'creditor_name', 'supplier_id', 'contract_number', 'title', 'notes',
    'allocation_clause_text', 'status', 'deleted_at', 'updated_at', 'updated_by'
  ];
begin
  if (to_jsonb(new) - c_mutable) is distinct from (to_jsonb(old) - c_mutable) then
    raise exception 'Dados estruturais do contrato não podem ser alterados depois de criado'
      using errcode = '42501';
  end if;
  if new.status is distinct from old.status and old.status <> 'active' then
    raise exception 'Contrato % não pode mudar de status', old.status
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger vehicle_financings_guard
  before update on public.vehicle_financings
  for each row execute function public.vehicle_financing_guard_contract();

-- Vínculo: depois de criado, só pode ser encerrado (end_date, uma vez) e
-- receber observação. Troca de veículo/percentual = vínculo novo.
create or replace function public.vehicle_financing_guard_link()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  c_mutable constant text[] := array['end_date', 'notes', 'updated_at', 'updated_by'];
begin
  if (to_jsonb(new) - c_mutable) is distinct from (to_jsonb(old) - c_mutable) then
    raise exception 'Veículo, percentual e início do vínculo não podem ser alterados; encerre e crie outro vínculo'
      using errcode = '42501';
  end if;
  if new.end_date is distinct from old.end_date and old.end_date is not null then
    raise exception 'Vínculo já encerrado não pode ser alterado' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger vehicle_financing_vehicles_guard
  before update on public.vehicle_financing_vehicles
  for each row execute function public.vehicle_financing_guard_link();

-- Vínculos: sem sobreposição do mesmo veículo no contrato e percentuais
-- somando 100 em toda data em que algum vínculo começa (ou 0, sem vínculo).
create or replace function public.vehicle_financing_validate_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := coalesce(new.company_id, old.company_id);
  v_financing uuid := coalesce(new.financing_id, old.financing_id);
  v_mode text;
  v_bad record;
begin
  select f.vehicle_split_mode into v_mode
  from public.vehicle_financings f
  where f.company_id = v_company and f.id = v_financing;

  select a.vehicle_id into v_bad
  from public.vehicle_financing_vehicles a
  join public.vehicle_financing_vehicles b
    on b.company_id = a.company_id
   and b.financing_id = a.financing_id
   and b.vehicle_id = a.vehicle_id
   and b.id <> a.id
   and a.start_date <= coalesce(b.end_date, 'infinity'::date)
   and b.start_date <= coalesce(a.end_date, 'infinity'::date)
  where a.company_id = v_company and a.financing_id = v_financing
  limit 1;
  if found then
    raise exception 'O mesmo veículo aparece duas vezes no contrato com períodos sobrepostos'
      using errcode = '23P01';
  end if;

  for v_bad in
    select d.day, sum(l.share_percent) as total, count(*) as links
    from (
      select distinct start_date as day
      from public.vehicle_financing_vehicles
      where company_id = v_company and financing_id = v_financing
    ) d
    join public.vehicle_financing_vehicles l
      on l.company_id = v_company
     and l.financing_id = v_financing
     and l.start_date <= d.day
     and (l.end_date is null or l.end_date >= d.day)
    group by d.day
  loop
    if v_bad.total <> 100 then
      raise exception 'Os percentuais dos veículos somam % em %; precisam somar 100',
        v_bad.total, v_bad.day
        using errcode = '23514';
    end if;
    if v_mode = 'single' and v_bad.links <> 1 then
      raise exception 'Contrato de um veículo só tem % veículos vigentes em %', v_bad.links, v_bad.day
        using errcode = '23514';
    end if;
  end loop;

  return null;
end;
$$;

create constraint trigger vehicle_financing_vehicles_validate
  after insert or update on public.vehicle_financing_vehicles
  deferrable initially deferred
  for each row execute function public.vehicle_financing_validate_links();

-- Parcelas.
-- * Recálculo a partir dos pagamentos: só o trigger de pagamentos (profundidade
--   de trigger > 1, padrão da migration 106) muda valores pagos e status de
--   pagamento — não há flag de sessão que um usuário possa ligar.
-- * Número, contrato, vencimento e total nunca mudam.
-- * Com pagamento válido (registrado e não estornado), a parcela não muda (nem
--   composição nem cancelamento): corrige-se estornando primeiro.
-- * Sem pagamento válido: a composição pode ser informada e a parcela cancelada.
create or replace function public.vehicle_financing_guard_installment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  -- competence_month é coluna gerada: num BEFORE trigger ela ainda não está
  -- calculada em NEW, então fica fora das comparações (deriva de due_date,
  -- que é comparado).
  c_paid constant text[] := array[
    'paid_total', 'applied_interest_total', 'applied_principal_total',
    'applied_charges_total', 'status', 'updated_at', 'updated_by', 'competence_month'
  ];
  c_editable constant text[] := array[
    'principal_amount', 'interest_amount', 'charges_amount', 'composition_source',
    'status', 'cancelled_at', 'notes', 'updated_at', 'updated_by', 'competence_month'
  ];
  v_has_payments boolean;
begin
  if pg_trigger_depth() > 1 then
    if (to_jsonb(new) - c_paid) is distinct from (to_jsonb(old) - c_paid) then
      raise exception 'Recálculo de pagamento só altera valores pagos e status'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if (to_jsonb(new) - c_editable) is distinct from (to_jsonb(old) - c_editable) then
    raise exception 'Número, contrato, vencimento, total e valores pagos da parcela não podem ser alterados'
      using errcode = '42501';
  end if;

  if old.status = 'cancelled' then
    raise exception 'Parcela cancelada não pode ser alterada' using errcode = '42501';
  end if;

  if new.status is distinct from old.status and new.status <> 'cancelled' then
    raise exception 'O status de pagamento da parcela só muda por pagamento ou estorno'
      using errcode = '42501';
  end if;

  -- Pagamento válido = registrado e não estornado.
  select exists (
    select 1 from public.vehicle_financing_payments p
    where p.company_id = old.company_id
      and p.installment_id = old.id
      and p.kind = 'payment'
      and not exists (
        select 1 from public.vehicle_financing_payments r
        where r.company_id = p.company_id and r.reverses_payment_id = p.id
      )
  ) into v_has_payments;

  if v_has_payments
     and ((to_jsonb(new) - array['notes', 'updated_at', 'updated_by', 'competence_month'])
          is distinct from (to_jsonb(old) - array['notes', 'updated_at', 'updated_by', 'competence_month'])) then
    raise exception 'Parcela com pagamento válido não pode ser alterada; estorne o pagamento antes'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

create trigger vehicle_financing_installments_guard
  before update on public.vehicle_financing_installments
  for each row execute function public.vehicle_financing_guard_installment();

-- Pagamentos: só inclusão, como financial_entry_movements.
create or replace function public.vehicle_financing_payments_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Pagamentos de financiamento não podem ser alterados nem excluídos; registre um estorno'
    using errcode = '42501';
end;
$$;

create trigger vehicle_financing_payments_append_only
  before update or delete on public.vehicle_financing_payments
  for each row execute function public.vehicle_financing_payments_append_only();

-- Recálculo da parcela a partir dos pagamentos. SECURITY DEFINER restrito à
-- empresa do pagamento (regra da migration 101).
create or replace function public.vehicle_financing_recompute_installment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_paid numeric(12, 2);
  v_int numeric(12, 2);
  v_pri numeric(12, 2);
  v_chg numeric(12, 2);
  v_total numeric(12, 2);
begin
  select
    coalesce(sum(case when p.kind = 'payment' then 1 else -1 end * (p.amount - p.late_charges_amount)), 0),
    coalesce(sum(case when p.kind = 'payment' then 1 else -1 end * p.applied_interest), 0),
    coalesce(sum(case when p.kind = 'payment' then 1 else -1 end * p.applied_principal), 0),
    coalesce(sum(case when p.kind = 'payment' then 1 else -1 end * p.applied_charges), 0)
  into v_paid, v_int, v_pri, v_chg
  from public.vehicle_financing_payments p
  where p.company_id = new.company_id
    and p.installment_id = new.installment_id;

  select i.total_amount into v_total
  from public.vehicle_financing_installments i
  where i.company_id = new.company_id and i.id = new.installment_id;

  update public.vehicle_financing_installments i
  set paid_total = v_paid,
      applied_interest_total = v_int,
      applied_principal_total = v_pri,
      applied_charges_total = v_chg,
      status = case
        when i.status = 'cancelled' then 'cancelled'
        when v_paid >= v_total then 'paid'
        when v_paid > 0 then 'partially_paid'
        else 'pending'
      end
  where i.company_id = new.company_id and i.id = new.installment_id;

  return null;
end;
$$;

create trigger vehicle_financing_payments_recompute
  after insert on public.vehicle_financing_payments
  for each row execute function public.vehicle_financing_recompute_installment();

-- Histórico de todas as tabelas do módulo.
create or replace function public.vehicle_financing_log_history()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity text;
  v_financing uuid;
  v_changes jsonb;
begin
  v_entity := case tg_table_name
    when 'vehicle_financings' then 'financing'
    when 'vehicle_financing_vehicles' then 'vehicle_link'
    when 'vehicle_financing_installments' then 'installment'
    else 'payment'
  end;

  if tg_table_name = 'vehicle_financings' then
    v_financing := new.id;
  elsif tg_table_name = 'vehicle_financing_payments' then
    select i.financing_id into v_financing
    from public.vehicle_financing_installments i
    where i.company_id = new.company_id and i.id = new.installment_id;
  else
    v_financing := (to_jsonb(new) ->> 'financing_id')::uuid;
  end if;

  if tg_op = 'INSERT' then
    v_changes := to_jsonb(new);
  else
    select coalesce(jsonb_object_agg(n.key, jsonb_build_object('from', o.value, 'to', n.value)), '{}'::jsonb)
    into v_changes
    from jsonb_each(to_jsonb(new)) n
    join jsonb_each(to_jsonb(old)) o on o.key = n.key
    where n.value is distinct from o.value
      and n.key not in ('updated_at');
    if v_changes = '{}'::jsonb then
      return null;
    end if;
  end if;

  insert into public.vehicle_financing_history
    (company_id, financing_id, entity, entity_id, action, changes, actor_id)
  values
    (new.company_id, v_financing, v_entity, new.id, lower(tg_op), v_changes, auth.uid());

  return null;
end;
$$;

create trigger vehicle_financings_log_history
  after insert or update on public.vehicle_financings
  for each row execute function public.vehicle_financing_log_history();
create trigger vehicle_financing_vehicles_log_history
  after insert or update on public.vehicle_financing_vehicles
  for each row execute function public.vehicle_financing_log_history();
create trigger vehicle_financing_installments_log_history
  after insert or update on public.vehicle_financing_installments
  for each row execute function public.vehicle_financing_log_history();
create trigger vehicle_financing_payments_log_history
  after insert on public.vehicle_financing_payments
  for each row execute function public.vehicle_financing_log_history();

-- ---------------------------------------------------------------------------
-- 9. RPCs — únicas portas de gravação do módulo
-- ---------------------------------------------------------------------------
-- Todas: SECURITY DEFINER, search_path fixo, sessão obrigatória, checagem de
-- vehicle_financing_allowed(empresa do registro, ação) antes de qualquer
-- leitura ou escrita, e toda consulta filtrada por essa empresa.

-- 9.1 Criar contrato com veículos e parcelas numa transação.
-- O cronograma (inclusive Price/SAC) vem do motor da etapa 3 e é conferido
-- aqui. Idempotente por (company_id, creation_request_id).
create or replace function public.create_vehicle_financing(
  p_financing jsonb,
  p_vehicles jsonb,
  p_installments jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := (p_financing ->> 'company_id')::uuid;
  v_request text := p_financing ->> 'creation_request_id';
  v_id uuid;
  v_count int;
  v_system text := coalesce(p_financing ->> 'amortization_system', 'unknown');
  v_financed numeric(14, 2) := (p_financing ->> 'financed_amount')::numeric;
  v_first date := (p_financing ->> 'first_due_date')::date;
  v_last date;
  v_rows int;
  v_principal_sum numeric;
  v_bad int;
begin
  if auth.uid() is null then
    raise exception 'Sessão obrigatória' using errcode = '42501';
  end if;
  if v_company is null or not public.vehicle_financing_allowed(v_company, 'create') then
    raise exception 'Sem permissão para cadastrar financiamentos nesta empresa'
      using errcode = '42501';
  end if;

  select f.id into v_id
  from public.vehicle_financings f
  where f.company_id = v_company and f.creation_request_id = v_request;
  if found then
    return v_id;
  end if;

  v_count := (p_financing ->> 'installment_count')::int;
  v_rows := jsonb_array_length(coalesce(p_installments, '[]'::jsonb));
  if v_count is null or v_rows <> v_count then
    raise exception 'O cronograma tem % parcelas; o contrato informa %', v_rows, v_count
      using errcode = '22023';
  end if;

  -- Números 1..n, vencimentos crescentes, primeiro = first_due_date.
  select count(*) into v_bad
  from (
    select (e ->> 'number')::int as n,
           (e ->> 'due_date')::date as d,
           row_number() over (order by (e ->> 'number')::int) as rn,
           lag((e ->> 'due_date')::date) over (order by (e ->> 'number')::int) as prev_d
    from jsonb_array_elements(p_installments) e
  ) s
  where s.n <> s.rn or (s.prev_d is not null and s.d <= s.prev_d);
  if v_bad > 0 then
    raise exception 'Parcelas precisam ser numeradas de 1 a n com vencimentos crescentes'
      using errcode = '22023';
  end if;

  select (e ->> 'due_date')::date into v_last
  from jsonb_array_elements(p_installments) e
  order by (e ->> 'number')::int desc
  limit 1;

  if (select (e ->> 'due_date')::date from jsonb_array_elements(p_installments) e
      where (e ->> 'number')::int = 1) is distinct from v_first then
    raise exception 'A primeira parcela precisa vencer em first_due_date' using errcode = '22023';
  end if;

  -- Composição calculada só com o sistema correspondente; nunca estimada.
  select count(*) into v_bad
  from jsonb_array_elements(p_installments) e
  where (e ->> 'composition_source') = 'computed_price' and v_system <> 'price'
     or (e ->> 'composition_source') = 'computed_sac' and v_system <> 'sac';
  if v_bad > 0 then
    raise exception 'Composição calculada exige o sistema de amortização correspondente no contrato'
      using errcode = '22023';
  end if;

  if v_system in ('price', 'sac') then
    select sum((e ->> 'principal_amount')::numeric) into v_principal_sum
    from jsonb_array_elements(p_installments) e
    where (e ->> 'composition_source') in ('computed_price', 'computed_sac');
    if v_principal_sum is not null and v_principal_sum <> v_financed then
      raise exception 'A soma das amortizações (%) precisa ser igual ao valor financiado (%)',
        v_principal_sum, v_financed
        using errcode = '22023';
    end if;
  end if;

  insert into public.vehicle_financings (
    company_id, creditor_name, supplier_id, contract_number, title,
    contract_date, first_due_date, expected_end_date,
    financed_amount, down_payment, installment_count, installment_amount,
    interest_rate, rate_period, amortization_system,
    allows_partial_payment, payment_allocation_rule, allocation_clause_text,
    vehicle_split_mode, renegotiated_from_id, creation_request_id, notes,
    created_by, updated_by
  )
  values (
    v_company,
    p_financing ->> 'creditor_name',
    nullif(p_financing ->> 'supplier_id', '')::uuid,
    p_financing ->> 'contract_number',
    p_financing ->> 'title',
    (p_financing ->> 'contract_date')::date,
    v_first,
    v_last,
    v_financed,
    coalesce((p_financing ->> 'down_payment')::numeric, 0),
    v_count,
    (p_financing ->> 'installment_amount')::numeric,
    nullif(p_financing ->> 'interest_rate', '')::numeric,
    nullif(p_financing ->> 'rate_period', ''),
    v_system,
    coalesce((p_financing ->> 'allows_partial_payment')::boolean, false),
    coalesce(p_financing ->> 'payment_allocation_rule', 'legal_default'),
    p_financing ->> 'allocation_clause_text',
    coalesce(p_financing ->> 'vehicle_split_mode', 'single'),
    nullif(p_financing ->> 'renegotiated_from_id', '')::uuid,
    v_request,
    p_financing ->> 'notes',
    auth.uid(),
    auth.uid()
  )
  returning id into v_id;

  insert into public.vehicle_financing_vehicles (
    company_id, financing_id, vehicle_id, share_percent, start_date, end_date, notes, created_by, updated_by
  )
  select v_company, v_id, (e ->> 'vehicle_id')::uuid,
         coalesce((e ->> 'share_percent')::numeric, 100),
         coalesce((e ->> 'start_date')::date, (p_financing ->> 'contract_date')::date),
         nullif(e ->> 'end_date', '')::date,
         e ->> 'notes', auth.uid(), auth.uid()
  from jsonb_array_elements(coalesce(p_vehicles, '[]'::jsonb)) e;

  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'Informe ao menos um veículo' using errcode = '22023';
  end if;

  insert into public.vehicle_financing_installments (
    company_id, financing_id, number, due_date,
    principal_amount, interest_amount, charges_amount, total_amount,
    composition_source, notes, created_by, updated_by
  )
  select v_company, v_id, (e ->> 'number')::int, (e ->> 'due_date')::date,
         nullif(e ->> 'principal_amount', '')::numeric,
         nullif(e ->> 'interest_amount', '')::numeric,
         coalesce(nullif(e ->> 'charges_amount', '')::numeric, 0),
         (e ->> 'total_amount')::numeric,
         coalesce(e ->> 'composition_source', 'unknown'),
         e ->> 'notes', auth.uid(), auth.uid()
  from jsonb_array_elements(p_installments) e;

  return v_id;
end;
$$;

-- 9.2 Dados descritivos do contrato (lista fechada de campos).
create or replace function public.update_vehicle_financing_details(
  p_financing_id uuid,
  p_changes jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_fin public.vehicle_financings;
  v_unknown text;
begin
  if auth.uid() is null then
    raise exception 'Sessão obrigatória' using errcode = '42501';
  end if;

  select * into v_fin from public.vehicle_financings where id = p_financing_id for update;
  if not found or not public.vehicle_financing_allowed(v_fin.company_id, 'update') then
    raise exception 'Contrato não encontrado ou sem permissão' using errcode = '42501';
  end if;

  select k into v_unknown
  from jsonb_object_keys(coalesce(p_changes, '{}'::jsonb)) k
  where k not in ('creditor_name', 'supplier_id', 'contract_number', 'title', 'notes', 'allocation_clause_text')
  limit 1;
  if v_unknown is not null then
    raise exception 'Campo % não pode ser alterado por esta operação', v_unknown using errcode = '22023';
  end if;

  update public.vehicle_financings f
  set creditor_name = case when p_changes ? 'creditor_name' then p_changes ->> 'creditor_name' else f.creditor_name end,
      supplier_id = case when p_changes ? 'supplier_id' then nullif(p_changes ->> 'supplier_id', '')::uuid else f.supplier_id end,
      contract_number = case when p_changes ? 'contract_number' then p_changes ->> 'contract_number' else f.contract_number end,
      title = case when p_changes ? 'title' then p_changes ->> 'title' else f.title end,
      notes = case when p_changes ? 'notes' then p_changes ->> 'notes' else f.notes end,
      allocation_clause_text = case when p_changes ? 'allocation_clause_text' then p_changes ->> 'allocation_clause_text' else f.allocation_clause_text end,
      updated_by = auth.uid()
  where f.company_id = v_fin.company_id and f.id = v_fin.id;

  return v_fin.id;
end;
$$;

-- 9.3 Informar a composição de uma parcela (só antes de qualquer pagamento).
create or replace function public.set_vehicle_financing_installment_composition(
  p_installment_id uuid,
  p_principal_amount numeric,
  p_interest_amount numeric,
  p_charges_amount numeric default 0
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inst public.vehicle_financing_installments;
begin
  if auth.uid() is null then
    raise exception 'Sessão obrigatória' using errcode = '42501';
  end if;

  select * into v_inst from public.vehicle_financing_installments where id = p_installment_id for update;
  if not found or not public.vehicle_financing_allowed(v_inst.company_id, 'update') then
    raise exception 'Parcela não encontrada ou sem permissão' using errcode = '42501';
  end if;

  if p_principal_amount is null or p_interest_amount is null then
    raise exception 'Informe juros e principal como discriminados pelo credor' using errcode = '22023';
  end if;

  update public.vehicle_financing_installments i
  set principal_amount = p_principal_amount,
      interest_amount = p_interest_amount,
      charges_amount = coalesce(p_charges_amount, 0),
      composition_source = 'informed',
      updated_by = auth.uid()
  where i.company_id = v_inst.company_id and i.id = v_inst.id;

  return v_inst.id;
end;
$$;

-- 9.4 Cancelar uma parcela sem pagamento.
create or replace function public.cancel_vehicle_financing_installment(
  p_installment_id uuid,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inst public.vehicle_financing_installments;
begin
  if auth.uid() is null then
    raise exception 'Sessão obrigatória' using errcode = '42501';
  end if;

  select * into v_inst from public.vehicle_financing_installments where id = p_installment_id for update;
  if not found or not public.vehicle_financing_allowed(v_inst.company_id, 'update') then
    raise exception 'Parcela não encontrada ou sem permissão' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'Informe o motivo do cancelamento' using errcode = '22023';
  end if;

  update public.vehicle_financing_installments i
  set status = 'cancelled',
      cancelled_at = timezone('utc', now()),
      notes = concat_ws(E'\n', i.notes, 'Cancelada: ' || p_reason),
      updated_by = auth.uid()
  where i.company_id = v_inst.company_id and i.id = v_inst.id;

  return v_inst.id;
end;
$$;

-- 9.5 Trocar os veículos do contrato a partir de uma data: encerra os vínculos
-- vigentes no dia anterior e cria os novos. Percentuais validados no commit.
create or replace function public.replace_vehicle_financing_links(
  p_financing_id uuid,
  p_effective_date date,
  p_vehicles jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_fin public.vehicle_financings;
  v_rows int;
begin
  if auth.uid() is null then
    raise exception 'Sessão obrigatória' using errcode = '42501';
  end if;

  select * into v_fin from public.vehicle_financings where id = p_financing_id for update;
  if not found or not public.vehicle_financing_allowed(v_fin.company_id, 'update') then
    raise exception 'Contrato não encontrado ou sem permissão' using errcode = '42501';
  end if;
  if v_fin.status <> 'active' or v_fin.deleted_at is not null then
    raise exception 'Só contratos ativos podem trocar de veículo' using errcode = '22023';
  end if;
  if p_effective_date is null or exists (
    select 1 from public.vehicle_financing_vehicles l
    where l.company_id = v_fin.company_id
      and l.financing_id = v_fin.id
      and l.end_date is null
      and l.start_date >= p_effective_date
  ) then
    raise exception 'A data da troca precisa ser posterior ao início dos vínculos vigentes'
      using errcode = '22023';
  end if;

  update public.vehicle_financing_vehicles l
  set end_date = p_effective_date - 1,
      updated_by = auth.uid()
  where l.company_id = v_fin.company_id
    and l.financing_id = v_fin.id
    and l.end_date is null;

  insert into public.vehicle_financing_vehicles (
    company_id, financing_id, vehicle_id, share_percent, start_date, notes, created_by, updated_by
  )
  select v_fin.company_id, v_fin.id, (e ->> 'vehicle_id')::uuid,
         coalesce((e ->> 'share_percent')::numeric, 100),
         p_effective_date, e ->> 'notes', auth.uid(), auth.uid()
  from jsonb_array_elements(coalesce(p_vehicles, '[]'::jsonb)) e;

  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'Informe ao menos um veículo' using errcode = '22023';
  end if;

  return v_fin.id;
end;
$$;

-- 9.6 Cancelar contrato sem nenhum pagamento registrado (exige :delete).
create or replace function public.cancel_vehicle_financing(
  p_financing_id uuid,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_fin public.vehicle_financings;
begin
  if auth.uid() is null then
    raise exception 'Sessão obrigatória' using errcode = '42501';
  end if;

  select * into v_fin from public.vehicle_financings where id = p_financing_id for update;
  if not found or not public.vehicle_financing_allowed(v_fin.company_id, 'delete') then
    raise exception 'Contrato não encontrado ou sem permissão' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'Informe o motivo do cancelamento' using errcode = '22023';
  end if;
  if exists (
    select 1
    from public.vehicle_financing_payments p
    join public.vehicle_financing_installments i
      on i.company_id = p.company_id and i.id = p.installment_id
    where i.company_id = v_fin.company_id
      and i.financing_id = v_fin.id
      and p.kind = 'payment'
      and not exists (
        select 1 from public.vehicle_financing_payments r
        where r.company_id = p.company_id and r.reverses_payment_id = p.id
      )
  ) then
    raise exception 'Contrato com pagamento válido não pode ser cancelado; estorne os pagamentos antes' using errcode = '22023';
  end if;

  update public.vehicle_financing_installments i
  set status = 'cancelled',
      cancelled_at = timezone('utc', now()),
      notes = concat_ws(E'\n', i.notes, 'Contrato cancelado: ' || p_reason),
      updated_by = auth.uid()
  where i.company_id = v_fin.company_id
    and i.financing_id = v_fin.id
    and i.status <> 'cancelled';

  update public.vehicle_financings f
  set status = 'cancelled',
      notes = concat_ws(E'\n', f.notes, 'Cancelado: ' || p_reason),
      updated_by = auth.uid()
  where f.company_id = v_fin.company_id and f.id = v_fin.id;

  return v_fin.id;
end;
$$;

-- 9.7 Registrar pagamento.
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

-- 9.8 Estornar pagamento.
create or replace function public.reverse_vehicle_financing_payment(
  p_payment_id uuid,
  p_reason text,
  p_idempotency_key text,
  p_reversal_date date default current_date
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

  insert into public.vehicle_financing_payments (
    company_id, installment_id, kind, reverses_payment_id, payment_date, amount, late_charges_amount,
    applied_interest, applied_principal, applied_charges, unapplied_amount,
    allocation_source, payment_method, reason, idempotency_key, created_by
  )
  values (
    v_pay.company_id, v_pay.installment_id, 'reversal', v_pay.id, coalesce(p_reversal_date, current_date), v_pay.amount,
    v_pay.late_charges_amount, v_pay.applied_interest, v_pay.applied_principal, v_pay.applied_charges,
    v_pay.unapplied_amount, v_pay.allocation_source, v_pay.payment_method, p_reason,
    p_idempotency_key, auth.uid()
  )
  returning * into v_result;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Views (security_invoker: valem as policies de quem consulta)
-- ---------------------------------------------------------------------------
-- Contratos excluídos (deleted_at) não aparecem em nenhuma view.

create view public.vehicle_financing_installment_status
with (security_invoker = true)
as
select
  i.*,
  case when i.status = 'cancelled' then 0 else i.total_amount - i.paid_total end as open_amount,
  (i.status in ('pending', 'partially_paid') and i.due_date < current_date) as is_overdue,
  case
    when i.status in ('pending', 'partially_paid') and i.due_date < current_date
      then current_date - i.due_date
    else 0
  end as days_overdue
from public.vehicle_financing_installments i
join public.vehicle_financings f
  on f.company_id = i.company_id and f.id = i.financing_id
where f.deleted_at is null;

-- Saldo devedor só quando toda parcela ativa tem composição; senão, saldo
-- nominal de parcelas a vencer (decisão 6).
create view public.vehicle_financing_balances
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
  count(*) filter (where i.status in ('pending', 'partially_paid') and i.due_date < current_date)
    as overdue_count,
  coalesce(sum(i.total_amount - i.paid_total)
    filter (where i.status in ('pending', 'partially_paid') and i.due_date < current_date), 0)
    as overdue_amount
from public.vehicle_financings f
left join public.vehicle_financing_installments i
  on i.company_id = f.company_id and i.financing_id = f.id
where f.deleted_at is null
group by f.company_id, f.id, f.status, f.financed_amount;

-- Custo mensal por contrato e veículo, já com o percentual do vínculo vigente
-- no último dia do mês. Valores sem arredondamento: o motor da etapa 3
-- distribui os centavos (maior resto). Juros/encargos/principal de parcelas
-- sem composição NÃO entram: aparecem só em unknown_composition_total.
create view public.vehicle_financing_monthly_cost
with (security_invoker = true)
as
with base as (
  select
    i.company_id,
    i.financing_id,
    i.competence_month as month,
    case when i.composition_source <> 'unknown' then i.interest_amount else 0 end as interest_amount,
    case when i.composition_source <> 'unknown' then i.charges_amount else 0 end as charges_amount,
    case when i.composition_source <> 'unknown' then i.principal_amount else 0 end as principal_amount,
    i.total_amount as installment_total,
    case when i.composition_source = 'unknown' then i.total_amount else 0 end as unknown_composition_total,
    0::numeric as late_charges_amount
  from public.vehicle_financing_installments i
  join public.vehicle_financings f
    on f.company_id = i.company_id and f.id = i.financing_id
  where i.status <> 'cancelled'
    and f.deleted_at is null
    and f.status <> 'cancelled'

  union all

  -- Encargo de atraso: custo no mês do pagamento. O estorno corrige o mesmo
  -- mês do pagamento estornado (não cria custo negativo em outro mês); a saída
  -- de caixa do estorno, essa sim, fica na data do estorno.
  select
    p.company_id,
    i.financing_id,
    (date_trunc('month', coalesce(orig.payment_date, p.payment_date)::timestamp))::date,
    0, 0, 0, 0, 0,
    case when p.kind = 'payment' then p.late_charges_amount else -p.late_charges_amount end
  from public.vehicle_financing_payments p
  join public.vehicle_financing_installments i
    on i.company_id = p.company_id and i.id = p.installment_id
  join public.vehicle_financings f
    on f.company_id = i.company_id and f.id = i.financing_id
  left join public.vehicle_financing_payments orig
    on orig.company_id = p.company_id and orig.id = p.reverses_payment_id
  where p.late_charges_amount <> 0
    and f.deleted_at is null
),
monthly as (
  select company_id, financing_id, month,
         sum(interest_amount) as interest_amount,
         sum(charges_amount) as charges_amount,
         sum(principal_amount) as principal_amount,
         sum(installment_total) as installment_total,
         sum(unknown_composition_total) as unknown_composition_total,
         sum(late_charges_amount) as late_charges_amount
  from base
  group by company_id, financing_id, month
)
select
  m.company_id,
  m.financing_id,
  l.vehicle_id,
  m.month,
  coalesce(l.share_percent, 100) as share_percent,
  m.interest_amount * coalesce(l.share_percent, 100) / 100 as interest_amount,
  m.charges_amount * coalesce(l.share_percent, 100) / 100 as charges_amount,
  m.late_charges_amount * coalesce(l.share_percent, 100) / 100 as late_charges_amount,
  (m.interest_amount + m.charges_amount + m.late_charges_amount) * coalesce(l.share_percent, 100) / 100
    as financial_cost_amount,
  m.principal_amount * coalesce(l.share_percent, 100) / 100 as principal_amount,
  m.installment_total * coalesce(l.share_percent, 100) / 100 as installment_total,
  m.unknown_composition_total * coalesce(l.share_percent, 100) / 100 as unknown_composition_total
from monthly m
left join public.vehicle_financing_vehicles l
  on l.company_id = m.company_id
 and l.financing_id = m.financing_id
 and l.start_date <= (m.month + interval '1 month - 1 day')::date
 and (l.end_date is null or l.end_date >= (m.month + interval '1 month - 1 day')::date);

comment on view public.vehicle_financing_monthly_cost is
  'Custo financeiro (juros + encargos + atraso), amortização e parcela por contrato, veículo e mês. vehicle_id nulo = sem veículo vigente no fim do mês.';

-- ---------------------------------------------------------------------------
-- 11. RLS: authenticated só lê, e só na empresa habilitada com permissão.
-- ---------------------------------------------------------------------------
-- Não há policies de INSERT/UPDATE/DELETE: mesmo que um grant de escrita
-- reapareça (ex.: privilégios padrão do projeto), a RLS recusa.

alter table public.vehicle_financings enable row level security;
alter table public.vehicle_financing_vehicles enable row level security;
alter table public.vehicle_financing_installments enable row level security;
alter table public.vehicle_financing_payments enable row level security;
alter table public.vehicle_financing_history enable row level security;

create policy vehicle_financings_select on public.vehicle_financings
  for select to authenticated
  using (public.vehicle_financing_allowed(company_id, 'read'));

create policy vehicle_financing_vehicles_select on public.vehicle_financing_vehicles
  for select to authenticated
  using (public.vehicle_financing_allowed(company_id, 'read'));

create policy vehicle_financing_installments_select on public.vehicle_financing_installments
  for select to authenticated
  using (public.vehicle_financing_allowed(company_id, 'read'));

create policy vehicle_financing_payments_select on public.vehicle_financing_payments
  for select to authenticated
  using (public.vehicle_financing_allowed(company_id, 'read'));

create policy vehicle_financing_history_select on public.vehicle_financing_history
  for select to authenticated
  using (public.vehicle_financing_allowed(company_id, 'read'));

-- ---------------------------------------------------------------------------
-- 12. Grants: revogar tudo de todos e conceder só o necessário.
-- ---------------------------------------------------------------------------
-- Revoga também de authenticated e service_role: num projeto Supabase,
-- objetos novos em public podem nascer com ALL para esses papéis (privilégios
-- padrão). Padrão das migrations 106 e 108.

revoke all on table
  public.company_enabled_modules,
  public.vehicle_financings,
  public.vehicle_financing_vehicles,
  public.vehicle_financing_installments,
  public.vehicle_financing_payments,
  public.vehicle_financing_history,
  public.vehicle_financing_installment_status,
  public.vehicle_financing_balances,
  public.vehicle_financing_monthly_cost
from public, anon, authenticated, service_role;

-- Habilitação: só o service_role (procedimento autorizado) liga e desliga.
grant select, insert, delete on table public.company_enabled_modules to service_role;

-- Módulo: somente leitura para authenticated (RLS decide as linhas) e para o
-- service_role (relatórios/rotinas de servidor). Gravação só pelas RPCs.
grant select on table
  public.vehicle_financings,
  public.vehicle_financing_vehicles,
  public.vehicle_financing_installments,
  public.vehicle_financing_payments,
  public.vehicle_financing_history,
  public.vehicle_financing_installment_status,
  public.vehicle_financing_balances,
  public.vehicle_financing_monthly_cost
to authenticated, service_role;

revoke all on function
  public.company_module_enabled(uuid, text),
  public.vehicle_financing_allowed(uuid, text),
  public.create_vehicle_financing(jsonb, jsonb, jsonb),
  public.update_vehicle_financing_details(uuid, jsonb),
  public.set_vehicle_financing_installment_composition(uuid, numeric, numeric, numeric),
  public.cancel_vehicle_financing_installment(uuid, text),
  public.replace_vehicle_financing_links(uuid, date, jsonb),
  public.cancel_vehicle_financing(uuid, text),
  public.register_vehicle_financing_payment(uuid, date, numeric, text, numeric, jsonb, text, text, text),
  public.reverse_vehicle_financing_payment(uuid, text, text, date),
  public.vehicle_financing_check_parent_company(),
  public.vehicle_financing_guard_contract(),
  public.vehicle_financing_guard_link(),
  public.vehicle_financing_validate_links(),
  public.vehicle_financing_guard_installment(),
  public.vehicle_financing_payments_append_only(),
  public.vehicle_financing_recompute_installment(),
  public.vehicle_financing_log_history()
from public, anon, authenticated, service_role;

-- Usadas nas policies (avaliadas como authenticated).
grant execute on function public.company_module_enabled(uuid, text) to authenticated, service_role;
grant execute on function public.vehicle_financing_allowed(uuid, text) to authenticated, service_role;

-- RPCs: só usuários logados (exigem auth.uid()).
grant execute on function public.create_vehicle_financing(jsonb, jsonb, jsonb) to authenticated;
grant execute on function public.update_vehicle_financing_details(uuid, jsonb) to authenticated;
grant execute on function public.set_vehicle_financing_installment_composition(uuid, numeric, numeric, numeric) to authenticated;
grant execute on function public.cancel_vehicle_financing_installment(uuid, text) to authenticated;
grant execute on function public.replace_vehicle_financing_links(uuid, date, jsonb) to authenticated;
grant execute on function public.cancel_vehicle_financing(uuid, text) to authenticated;
grant execute on function public.register_vehicle_financing_payment(uuid, date, numeric, text, numeric, jsonb, text, text, text) to authenticated;
grant execute on function public.reverse_vehicle_financing_payment(uuid, text, text, date) to authenticated;
