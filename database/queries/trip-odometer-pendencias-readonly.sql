-- FleetControl — Pendências de quilometragem das viagens concluídas
-- (migration 119) e fontes de leitura de odômetro disponíveis no sistema.
--
-- SOMENTE LEITURA. Roda inteiro dentro de "begin transaction read only" e
-- termina em rollback: o PostgreSQL recusa qualquer gravação. Funciona com ou
-- sem a migration 119 aplicada.
--
-- Como usar (SQL Editor do Supabase ou psql):
--   1. Troque 00000000-0000-0000-0000-000000000000 pelo id da empresa
--      (uma única ocorrência, na linha do set_config).
--   2. Rode o arquivo inteiro. Cada consulta devolve um resultado.
--
-- O que mostra:
--   1. viagens concluídas sem KM real válido (sem inicial/final, final <=
--      inicial ou leitura inválida), com o KM planejado só como referência;
--   2. por viagem pendente, as leituras de odômetro que existem em OUTRAS
--      tabelas do próprio sistema — candidatas, nunca aplicadas:
--        a. checklist da viagem (trip_checklists.odometer_reading);
--        b. abastecimentos vinculados à viagem (fuel_records.odometer_km);
--        c. histórico do veículo gravado na conclusão
--           (vehicle_history.changes->>'final_odometer_km');
--        d. vizinhas do mesmo veículo: final da viagem concluída anterior
--           (limite inferior do inicial) e inicial da próxima (limite
--           superior do final);
--        e. abastecimentos do veículo sem viagem, entre a saída e a chegada.
--   3. resumo.
-- O filtro das pendências (_pendentes) se repete em cada consulta: transação
-- somente leitura não permite criar view temporária.
-- Nenhuma leitura candidata vira KM automaticamente: quem conhece a operação
-- confere e, se confirmar, registra pela ação "Corrigir KM" (auditada).

begin transaction read only;

select set_config('fc.company_id', '00000000-0000-0000-0000-000000000000', true);


-- 1. Viagens pendentes ---------------------------------------------------------
with _pendentes as (
  select
    t.id,
    t.trip_number,
    t.vehicle_id,
    v.plate,
    t.started_at,
    t.departed_at,
    t.arrived_at,
    t.completed_at,
    t.initial_odometer_km,
    t.final_odometer_km,
    coalesce(t.planned_distance_km, r.planned_distance_km) as km_planejado_referencia,
    case
      when t.initial_odometer_km is null and t.final_odometer_km is null then 'sem inicial e final'
      when t.initial_odometer_km is null then 'sem inicial'
      when t.final_odometer_km is null then 'sem final'
      when t.initial_odometer_km < 0 or t.final_odometer_km < 0 then 'leitura inválida'
      when t.final_odometer_km <= t.initial_odometer_km then 'final <= inicial'
      when t.vehicle_id is null then 'sem veículo'
    end as situacao
  from public.trips t
  left join public.vehicles v on v.id = t.vehicle_id
  left join public.routes r on r.id = t.route_id
  where t.company_id = current_setting('fc.company_id')::uuid
    and t.trip_status = 'completed'
    and t.deleted_at is null
    and (
      t.initial_odometer_km is null
      or t.final_odometer_km is null
      or t.initial_odometer_km < 0
      or t.final_odometer_km < 0
      or t.final_odometer_km <= t.initial_odometer_km
      or t.vehicle_id is null
    )
)
select trip_number as viagem, plate as veiculo, completed_at as concluida_em,
       situacao, initial_odometer_km as km_inicial, final_odometer_km as km_final,
       km_planejado_referencia
from _pendentes
order by completed_at desc nulls last, trip_number;

-- 2. Fontes de leitura candidatas por viagem pendente -------------------------
with _pendentes as (
  select
    t.id,
    t.trip_number,
    t.vehicle_id,
    v.plate,
    t.started_at,
    t.departed_at,
    t.arrived_at,
    t.completed_at,
    t.initial_odometer_km,
    t.final_odometer_km,
    coalesce(t.planned_distance_km, r.planned_distance_km) as km_planejado_referencia,
    case
      when t.initial_odometer_km is null and t.final_odometer_km is null then 'sem inicial e final'
      when t.initial_odometer_km is null then 'sem inicial'
      when t.final_odometer_km is null then 'sem final'
      when t.initial_odometer_km < 0 or t.final_odometer_km < 0 then 'leitura inválida'
      when t.final_odometer_km <= t.initial_odometer_km then 'final <= inicial'
      when t.vehicle_id is null then 'sem veículo'
    end as situacao
  from public.trips t
  left join public.vehicles v on v.id = t.vehicle_id
  left join public.routes r on r.id = t.route_id
  where t.company_id = current_setting('fc.company_id')::uuid
    and t.trip_status = 'completed'
    and t.deleted_at is null
    and (
      t.initial_odometer_km is null
      or t.final_odometer_km is null
      or t.initial_odometer_km < 0
      or t.final_odometer_km < 0
      or t.final_odometer_km <= t.initial_odometer_km
      or t.vehicle_id is null
    )
)
select p.trip_number as viagem, p.plate as veiculo, x.fonte, x.lido_em, x.odometro_km, x.observacao
from _pendentes p
cross join lateral (
  select 'a. checklist da viagem'::text as fonte, c.completed_at as lido_em,
         c.odometer_reading as odometro_km, 'leitura registrada no checklist'::text as observacao
  from public.trip_checklists c
  where c.trip_id = p.id and c.odometer_reading is not null
  union all
  select 'b. abastecimento da viagem', f.fueled_at, f.odometer_km, 'abastecimento vinculado à viagem'
  from public.fuel_records f
  where f.trip_id = p.id and f.deleted_at is null and f.odometer_km is not null
  union all
  select 'c. histórico do veículo na conclusão', h.created_at,
         (h.changes ->> 'final_odometer_km')::numeric, 'gravado ao liberar o veículo'
  from public.vehicle_history h
  where h.vehicle_id = p.vehicle_id
    and h.changes ->> 'trip_id' = p.id::text
    and h.changes ? 'final_odometer_km'
  union all
  select 'd. final da viagem anterior do veículo', o.completed_at, o.final_odometer_km,
         'limite inferior do inicial: viagem ' || o.trip_number
  from (
    select o.* from public.trips o
    where o.vehicle_id = p.vehicle_id and o.id <> p.id and o.deleted_at is null
      and o.trip_status = 'completed' and o.final_odometer_km is not null
      and o.completed_at < coalesce(p.departed_at, p.started_at, p.completed_at)
    order by o.completed_at desc limit 1
  ) o
  union all
  select 'd. inicial da próxima viagem do veículo', coalesce(o.departed_at, o.started_at), o.initial_odometer_km,
         'limite superior do final: viagem ' || o.trip_number
  from (
    select o.* from public.trips o
    where o.vehicle_id = p.vehicle_id and o.id <> p.id and o.deleted_at is null
      and o.initial_odometer_km is not null
      and coalesce(o.departed_at, o.started_at, o.created_at) > p.completed_at
    order by coalesce(o.departed_at, o.started_at, o.created_at) asc limit 1
  ) o
  union all
  select 'e. abastecimento do veículo no período', f.fueled_at, f.odometer_km,
         'sem vínculo com a viagem: confirmar antes de usar'
  from public.fuel_records f
  where f.vehicle_id = p.vehicle_id and f.trip_id is null and f.deleted_at is null
    and f.odometer_km is not null
    and f.fueled_at between coalesce(p.departed_at, p.started_at, p.completed_at - interval '3 days')
                        and p.completed_at
) x
order by p.trip_number, x.fonte, x.lido_em;

-- 3. Resumo ----------------------------------------------------------------------
with _pendentes as (
  select
    t.id,
    t.trip_number,
    t.vehicle_id,
    v.plate,
    t.started_at,
    t.departed_at,
    t.arrived_at,
    t.completed_at,
    t.initial_odometer_km,
    t.final_odometer_km,
    coalesce(t.planned_distance_km, r.planned_distance_km) as km_planejado_referencia,
    case
      when t.initial_odometer_km is null and t.final_odometer_km is null then 'sem inicial e final'
      when t.initial_odometer_km is null then 'sem inicial'
      when t.final_odometer_km is null then 'sem final'
      when t.initial_odometer_km < 0 or t.final_odometer_km < 0 then 'leitura inválida'
      when t.final_odometer_km <= t.initial_odometer_km then 'final <= inicial'
      when t.vehicle_id is null then 'sem veículo'
    end as situacao
  from public.trips t
  left join public.vehicles v on v.id = t.vehicle_id
  left join public.routes r on r.id = t.route_id
  where t.company_id = current_setting('fc.company_id')::uuid
    and t.trip_status = 'completed'
    and t.deleted_at is null
    and (
      t.initial_odometer_km is null
      or t.final_odometer_km is null
      or t.initial_odometer_km < 0
      or t.final_odometer_km < 0
      or t.final_odometer_km <= t.initial_odometer_km
      or t.vehicle_id is null
    )
)
select situacao, count(*) as viagens,
       count(*) filter (where km_planejado_referencia > 0) as com_km_planejado
from _pendentes
group by situacao
order by situacao;

rollback;
