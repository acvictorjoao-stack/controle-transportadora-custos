-- FleetControl — Módulo de Financiamento de Veículos, etapa 8
-- Exclusão lógica de veículo × criação de vínculo fora de READ COMMITTED
-- (achado B1 da auditoria da etapa 5, registrado como melhoria de segurança).
--
-- O problema: a 116 serializa a exclusão e a criação de vínculo pelo lock da
-- linha do veículo. Em READ COMMITTED (o padrão, usado pelo PostgREST e pelas
-- RPCs), a exclusão espera o vínculo e o gatilho enxerga o vínculo comitado.
-- Em REPEATABLE READ ou SERIALIZABLE, o gatilho lê com a foto do início da
-- transação: não enxerga o vínculo comitado enquanto esperava e a exclusão
-- passa (confirmado em PostgreSQL 17 local, nos dois níveis — o SERIALIZABLE
-- não acusa conflito porque o vínculo é gravado em READ COMMITTED).
--
-- A correção: nesses dois níveis a foto não é confiável para esta checagem,
-- então a exclusão lógica é recusada em empresa que usa o módulo (habilitada
-- ou com contratos). Em READ COMMITTED nada muda. Em empresa que nunca usou o
-- módulo nada muda em nível nenhum. A mensagem pede para repetir a exclusão
-- no isolamento padrão.
--
-- Não altera dados. Não habilita o módulo.
-- Reversão: database/rollback/financiamentos-117.sql (volta à versão da 116).

create or replace function public.vehicle_financing_guard_vehicle_soft_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- 117: fora de READ COMMITTED a foto da transação não enxerga vínculo criado
  -- em paralelo. Em empresa que usa o módulo, recusa em vez de arriscar.
  if current_setting('transaction_isolation') in ('repeatable read', 'serializable')
     and (
       exists (
         select 1 from public.company_enabled_modules m
         where m.company_id = old.company_id
           and m.module_code = 'vehicle_financing'
       )
       or exists (
         select 1 from public.vehicle_financings f
         where f.company_id = old.company_id
       )
     ) then
    raise exception 'Exclusão de veículo em empresa com financiamentos precisa do isolamento padrão (READ COMMITTED). Repita a operação sem REPEATABLE READ ou SERIALIZABLE.'
      using errcode = '55000';
  end if;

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

-- create or replace preserva o dono e os privilégios; reafirma a revogação da 116.
revoke all on function public.vehicle_financing_guard_vehicle_soft_delete()
from public, anon, authenticated, service_role;
