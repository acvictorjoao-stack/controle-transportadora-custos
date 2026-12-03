-- FleetControl — Reversão da migration 117 (exclusão lógica de veículo fora
-- de READ COMMITTED). NÃO é migration: fica fora de supabase/migrations e só
-- roda por decisão explícita.
--
-- Volta exatamente à função da 116 (sem a recusa por isolamento). Não apaga
-- dados. Perda desta reversão: em REPEATABLE READ ou SERIALIZABLE, a exclusão
-- de veículo volta a poder passar com um vínculo criado em paralelo (achado B1
-- da etapa 5). O código da aplicação não depende da 117.

begin;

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

revoke all on function public.vehicle_financing_guard_vehicle_soft_delete()
from public, anon, authenticated, service_role;

commit;
