-- FleetControl — Financiamentos: conferência ANTES de habilitar o módulo
-- (etapa 8, ponto M2 da auditoria da etapa 5).
--
-- SOMENTE LEITURA. Roda inteiro dentro de "begin transaction read only" e
-- termina em rollback: o PostgreSQL recusa qualquer gravação. Não altera
-- dados, não habilita o módulo, não depende da migration 116 nem da 117.
--
-- Como usar (SQL Editor do Supabase ou psql):
--   1. Troque 00000000-0000-0000-0000-000000000000 pelo id da empresa
--      (uma única ocorrência, na linha do set_config).
--   2. Rode o arquivo inteiro. Cada consulta devolve um resultado.
--   3. Guarde os resultados com a data: são a base do procedimento
--      docs/financiamentos/procedimento-duplicidades.md.
--
-- O que mostra:
--   1. situação do módulo na empresa (habilitado? quantos contratos?);
--   2. contas a pagar manuais com cara de financiamento (palavras-chave);
--   3. contas a pagar manuais recorrentes: mesmo veículo e mesmo valor em
--      3 meses ou mais (parcela fixa típica);
--   4. contas a pagar manuais parceladas (installment_total >= 6);
--   5. se já houver contratos cadastrados: os pares conta × parcela (mesmo
--      veículo, valor e mês), mesma regra da tela de Conciliação;
--   6. resumo por situação (pendente × paga), para estimar o efeito no DRE.
-- As consultas 2 a 4 só apontam candidatos: a decisão é sempre de quem
-- conhece os lançamentos.

begin transaction read only;

select set_config('fc.company_id', '00000000-0000-0000-0000-000000000000', true);

-- 1. Situação do módulo --------------------------------------------------------
select
  c.id as empresa_id,
  c.legal_name as empresa,
  exists (
    select 1 from public.company_enabled_modules m
    where m.company_id = c.id and m.module_code = 'vehicle_financing'
  ) as modulo_habilitado,
  (select count(*) from public.vehicle_financings f
    where f.company_id = c.id and f.deleted_at is null) as contratos,
  (select count(*) from public.vehicle_financing_installments i
    where i.company_id = c.id) as parcelas,
  (select count(*) from public.vehicle_financing_payments p
    where p.company_id = c.id) as pagamentos
from public.companies c
where c.id = current_setting('fc.company_id')::uuid;

-- 2. Palavras-chave em contas a pagar manuais -----------------------------------
select
  fe.id as conta_id,
  coalesce(fe.due_date, fe.entry_date) as vencimento,
  fe.entry_status::text as situacao,
  fe.amount as valor,
  fe.description as descricao,
  fe.supplier as fornecedor,
  v.plate as placa,
  fe.installment_number as parcela,
  fe.installment_total as de
from public.financial_entries fe
left join public.vehicles v on v.id = fe.vehicle_id and v.company_id = fe.company_id
where fe.company_id = current_setting('fc.company_id')::uuid
  and fe.source_module = 'accounts_payable'
  and fe.entry_type = 'expense'
  and fe.is_system_generated = false
  and fe.deleted_at is null
  and fe.entry_status not in ('cancelled', 'reversed')
  and concat_ws(' ', fe.description, fe.supplier, fe.notes) ~*
      '(financ|parcela|presta[cç][aã]o|cons[oó]rcio|leasing|arrendamento|cdc|finame|bndes|cr[eé]dito|banco)'
order by vencimento, fe.id;

-- 3. Mesmo veículo e mesmo valor em 3 meses ou mais -----------------------------
select
  v.plate as placa,
  fe.amount as valor,
  count(distinct date_trunc('month', coalesce(fe.due_date, fe.entry_date)::timestamp)) as meses,
  min(coalesce(fe.due_date, fe.entry_date)) as primeiro,
  max(coalesce(fe.due_date, fe.entry_date)) as ultimo,
  count(*) filter (where fe.entry_status = 'paid') as pagas,
  count(*) filter (where fe.entry_status in ('pending', 'overdue')) as em_aberto,
  string_agg(distinct coalesce(fe.description, '(sem descrição)'), ' | ') as descricoes
from public.financial_entries fe
join public.vehicles v on v.id = fe.vehicle_id and v.company_id = fe.company_id
where fe.company_id = current_setting('fc.company_id')::uuid
  and fe.source_module = 'accounts_payable'
  and fe.entry_type = 'expense'
  and fe.is_system_generated = false
  and fe.deleted_at is null
  and fe.entry_status not in ('cancelled', 'reversed')
group by v.plate, fe.amount
having count(distinct date_trunc('month', coalesce(fe.due_date, fe.entry_date)::timestamp)) >= 3
order by meses desc, placa, valor;

-- 4. Contas a pagar manuais parceladas (6 parcelas ou mais) ---------------------
select
  coalesce(fe.supplier, '(sem fornecedor)') as fornecedor,
  v.plate as placa,
  fe.installment_total as parcelas_no_lancamento,
  count(*) as linhas,
  sum(fe.amount) as total,
  count(*) filter (where fe.entry_status = 'paid') as pagas,
  count(*) filter (where fe.entry_status in ('pending', 'overdue')) as em_aberto,
  min(coalesce(fe.due_date, fe.entry_date)) as primeiro,
  max(coalesce(fe.due_date, fe.entry_date)) as ultimo
from public.financial_entries fe
left join public.vehicles v on v.id = fe.vehicle_id and v.company_id = fe.company_id
where fe.company_id = current_setting('fc.company_id')::uuid
  and fe.source_module = 'accounts_payable'
  and fe.entry_type = 'expense'
  and fe.is_system_generated = false
  and fe.deleted_at is null
  and fe.entry_status not in ('cancelled', 'reversed')
  and fe.installment_total >= 6
group by 1, 2, 3
order by total desc;

-- 5. Pares conta × parcela (só com contratos cadastrados) -----------------------
-- Mesma regra da RPC vehicle_financing_duplicate_candidates (116): mesmo
-- veículo vinculado na data da parcela, mesmo valor e mesmo mês.
select
  fe.id as conta_id,
  fe.description as descricao,
  fe.amount as valor_conta,
  coalesce(fe.due_date, fe.entry_date) as vencimento_conta,
  fe.entry_status::text as situacao_conta,
  v.plate as placa,
  f.title as contrato,
  i.number || '/' || f.installment_count as parcela,
  i.due_date as vencimento_parcela,
  i.total_amount as valor_parcela,
  i.status as situacao_parcela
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
where i.company_id = current_setting('fc.company_id')::uuid
  and i.status <> 'cancelled'
  and f.deleted_at is null
  and f.status <> 'cancelled'
  and fe.source_module = 'accounts_payable'
  and fe.entry_type = 'expense'
  and fe.is_system_generated = false
  and fe.deleted_at is null
  and fe.entry_status not in ('cancelled', 'reversed')
order by i.due_date, f.title, i.number, fe.id;

-- 6. Resumo por situação dos candidatos por palavra-chave ou recorrência ---------
with candidatos as (
  select fe.*
  from public.financial_entries fe
  where fe.company_id = current_setting('fc.company_id')::uuid
    and fe.source_module = 'accounts_payable'
    and fe.entry_type = 'expense'
    and fe.is_system_generated = false
    and fe.deleted_at is null
    and fe.entry_status not in ('cancelled', 'reversed')
    and (
      concat_ws(' ', fe.description, fe.supplier, fe.notes) ~*
        '(financ|parcela|presta[cç][aã]o|cons[oó]rcio|leasing|arrendamento|cdc|finame|bndes|cr[eé]dito|banco)'
      or (fe.vehicle_id, fe.amount) in (
        select x.vehicle_id, x.amount
        from public.financial_entries x
        where x.company_id = current_setting('fc.company_id')::uuid
          and x.source_module = 'accounts_payable'
          and x.entry_type = 'expense'
          and x.is_system_generated = false
          and x.deleted_at is null
          and x.entry_status not in ('cancelled', 'reversed')
          and x.vehicle_id is not null
        group by x.vehicle_id, x.amount
        having count(distinct date_trunc('month', coalesce(x.due_date, x.entry_date)::timestamp)) >= 3
      )
    )
)
select
  entry_status::text as situacao,
  count(*) as contas,
  sum(amount) as total,
  min(coalesce(due_date, entry_date)) as de,
  max(coalesce(due_date, entry_date)) as ate
from candidatos
group by entry_status
order by situacao;

rollback;
