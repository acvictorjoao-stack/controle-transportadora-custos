-- FleetControl — Reversão da migration 119 (integridade do odômetro das viagens)
-- NÃO é migration: fica fora de supabase/migrations e só roda por decisão explícita.
--
-- Antes de executar: reverta o código publicado junto com a 119. A conclusão
-- da viagem e a correção de odômetro chamam objetos criados por ela.
--
-- Não apaga dados de viagem. Remove:
--   - o gatilho trips_guard_odometer e suas funções auxiliares;
--   - a RPC correct_trip_odometer;
--   - a permissão trips:odometer_correct (e seus vínculos com papéis).
--
-- Auditoria: a tabela trip_odometer_corrections só é removida se estiver
-- VAZIA. Com registros, ela fica (somente leitura) para não perder o
-- histórico das correções; a 119 pode ser reaplicada depois sem duplicar nada.
--
-- Perdas desta reversão: o banco volta a aceitar viagem concluída sem
-- odômetro, odômetro negativo e alteração/remoção do odômetro de viagem
-- concluída por qualquer caminho de gravação.

begin;

drop trigger if exists trips_guard_odometer on public.trips;
drop function if exists public.guard_trip_odometer();
drop function if exists public.trip_odometer_correction_authorized(public.trips);
drop function if exists public.assert_trip_odometer_complete(public.trips);
drop function if exists public.correct_trip_odometer(uuid, numeric, numeric, text);
drop function if exists public.format_odometer_km(numeric);

delete from public.role_permissions rp
using public.permissions p
where rp.permission_id = p.id
  and p.code = 'trips:odometer_correct';
delete from public.permissions where code = 'trips:odometer_correct';

do $$
begin
  if to_regclass('public.trip_odometer_corrections') is null then
    return;
  end if;
  if exists (select 1 from public.trip_odometer_corrections) then
    raise notice 'trip_odometer_corrections tem registros: mantida (somente leitura).';
  else
    drop table public.trip_odometer_corrections;
    drop function if exists public.guard_trip_odometer_correction_row();
  end if;
end $$;

commit;
