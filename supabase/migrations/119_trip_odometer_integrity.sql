-- FleetControl — 119: integridade do odômetro das viagens
--
-- Trava no banco para que nenhuma viagem seja concluída sem quilometragem
-- real e para que a quilometragem de viagens concluídas não seja apagada nem
-- alterada fora de uma correção autorizada e auditada. Vale para qualquer
-- caminho de gravação: app, PostgREST direto, RPC, seed ou SQL.
--
-- Regras (gatilho trips_guard_odometer, BEFORE INSERT OR UPDATE):
--   R1  Odômetro gravado nunca é negativo nem NaN.
--   R2  Ao entrar em "completed" (insert, mudança de status ou restauração):
--       veículo obrigatório e da mesma empresa; odômetro inicial e final
--       obrigatórios; final > inicial; inicial >= odômetro de cadastro do
--       veículo; o intervalo [inicial, final] não pode se sobrepor ao de
--       outra viagem concluída do mesmo veículo.
--   R3  Viagem concluída não volta para outro status.
--   R4  Viagem concluída não troca de veículo.
--   R5  Odômetro de viagem concluída só muda pela RPC correct_trip_odometer:
--       permissão trips:odometer_correct, motivo obrigatório e registro em
--       trip_odometer_corrections (usuário, data, valores anterior e novo) na
--       mesma transação. A nova leitura passa pelas mesmas validações de R2.
--
-- O KM realizado não é gravado em coluna própria: é sempre a diferença
-- final − inicial, de modo que não existe valor que possa divergir das
-- leituras.
--
-- Compatibilidade: nenhum dado existente é alterado. As regras só atuam
-- quando a viagem entra em "completed" ou quando o odômetro/veículo de uma
-- viagem concluída é alterado. Viagens concluídas antigas sem odômetro
-- continuam como estão (aparecem no levantamento de pendências) e podem
-- receber outras alterações (frete, metadados, conciliação).
--
-- Concorrência: a validação de R2/R5 toma um advisory lock por veículo
-- (transação), de modo que duas conclusões simultâneas do mesmo veículo são
-- serializadas e a segunda enxerga a primeira (READ COMMITTED).
--
-- Reaplicável: rodar de novo não duplica nada nem apaga a auditoria.
--
-- Reversão: database/rollback/trip-odometer-119.sql

-- ---------------------------------------------------------------------------
-- 1. Permissão de correção excepcional
-- ---------------------------------------------------------------------------

insert into public.permissions (code, resource, action, description)
values (
  'trips:odometer_correct',
  'trips',
  'odometer_correct',
  'Correct odometer readings of completed trips (audited)'
)
on conflict (code) do update
set
  resource = excluded.resource,
  action = excluded.action,
  description = excluded.description,
  updated_at = timezone('utc', now());

-- Papéis administrativos existentes. Empresas novas recebem a permissão pelo
-- seed_default_roles_for_company (Super Admin e Administrador ganham todas as
-- permissões; Consulta só as de ação "read").
insert into public.role_permissions (role_id, permission_id, company_id, created_by)
select r.id, p.id, r.company_id, null
from public.roles r
cross join public.permissions p
where r.deleted_at is null
  and r.name in ('Super Admin', 'Administrador', 'Admin')
  and p.code = 'trips:odometer_correct'
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 2. Auditoria das correções (somente inclusão)
-- ---------------------------------------------------------------------------

create table if not exists public.trip_odometer_corrections (
  id                            uuid primary key default gen_random_uuid(),
  company_id                    uuid not null references public.companies (id) on delete restrict,
  trip_id                       uuid not null references public.trips (id) on delete cascade,
  vehicle_id                    uuid references public.vehicles (id) on delete set null,
  previous_initial_odometer_km  numeric(12, 2),
  previous_final_odometer_km    numeric(12, 2),
  new_initial_odometer_km       numeric(12, 2) not null,
  new_final_odometer_km         numeric(12, 2) not null,
  reason                        text not null,
  -- Sem FK: o registro de auditoria sobrevive à exclusão do perfil.
  corrected_by                  uuid not null,
  corrected_by_name             text,
  corrected_at                  timestamptz not null default timezone('utc', now()),
  transaction_id                bigint not null default txid_current(),

  constraint trip_odometer_corrections_reason_min
    check (length(btrim(reason)) >= 10),
  constraint trip_odometer_corrections_new_range
    check (
      new_initial_odometer_km >= 0
      and new_final_odometer_km > new_initial_odometer_km
    )
);

create index if not exists idx_trip_odometer_corrections_trip
  on public.trip_odometer_corrections (trip_id, corrected_at desc);

create index if not exists idx_trip_odometer_corrections_company
  on public.trip_odometer_corrections (company_id, corrected_at desc);

comment on table public.trip_odometer_corrections is
  'Audit trail of exceptional odometer corrections on completed trips (append-only, written only by correct_trip_odometer).';

alter table public.trip_odometer_corrections enable row level security;

drop policy if exists trip_odometer_corrections_select_authorized
  on public.trip_odometer_corrections;

create policy trip_odometer_corrections_select_authorized
  on public.trip_odometer_corrections
  for select
  to authenticated
  using (
    public.is_company_member(company_id)
    and (
      public.has_company_permission(company_id, 'trips:read')
      or public.is_company_super_admin(company_id)
    )
  );

revoke all on public.trip_odometer_corrections from public, anon, authenticated, service_role;
grant select on public.trip_odometer_corrections to authenticated, service_role;

-- Somente inclusão: alteração sempre recusada; exclusão só em cascata da
-- exclusão física da viagem (reset HML), nunca direta.
create or replace function public.guard_trip_odometer_correction_row()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'O registro de correção de odômetro não pode ser alterado.'
      using errcode = '42501';
  end if;
  if pg_trigger_depth() < 2 then
    raise exception 'O registro de correção de odômetro não pode ser excluído.'
      using errcode = '42501';
  end if;
  return old;
end;
$$;

drop trigger if exists trip_odometer_corrections_append_only
  on public.trip_odometer_corrections;

create trigger trip_odometer_corrections_append_only
  before update or delete on public.trip_odometer_corrections
  for each row
  execute function public.guard_trip_odometer_correction_row();

-- ---------------------------------------------------------------------------
-- 3. Gatilho de integridade em trips
-- ---------------------------------------------------------------------------

create or replace function public.format_odometer_km(p_value numeric)
returns text
language sql
immutable
set search_path = public
as $$
  -- Separadores fixos (',' e '.' no padrão do to_char), trocados para o
  -- formato brasileiro: 1.234 ou 1.234,50. Independe do lc_numeric.
  select case
    when p_value = trunc(p_value) then translate(to_char(p_value, 'FM999,999,999,990'), ',', '.')
    else translate(to_char(p_value, 'FM999,999,999,990.00'), ',.', '.,')
  end
$$;

-- Validações de leitura completa (R2), usadas na conclusão e na correção.
create or replace function public.assert_trip_odometer_complete(p_trip public.trips)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_vehicle_initial numeric;
  v_overlap text;
begin
  if p_trip.vehicle_id is null then
    raise exception 'Odômetro da viagem: informe o veículo antes de concluir a viagem.'
      using errcode = '23514';
  end if;
  if p_trip.initial_odometer_km is null then
    raise exception 'Odômetro da viagem: informe o odômetro inicial.'
      using errcode = '23514';
  end if;
  if p_trip.final_odometer_km is null then
    raise exception 'Odômetro da viagem: informe o odômetro final.'
      using errcode = '23514';
  end if;
  if p_trip.final_odometer_km <= p_trip.initial_odometer_km then
    raise exception 'Odômetro da viagem: o odômetro final deve ser maior que o inicial.'
      using errcode = '23514';
  end if;

  select v.initial_odometer_km
    into v_vehicle_initial
  from public.vehicles v
  where v.id = p_trip.vehicle_id
    and v.company_id = p_trip.company_id;

  if not found then
    raise exception 'Odômetro da viagem: o veículo não pertence a esta empresa.'
      using errcode = '23514';
  end if;

  if p_trip.initial_odometer_km < coalesce(v_vehicle_initial, 0) then
    raise exception 'Odômetro da viagem: o odômetro inicial (% km) é menor que o odômetro de cadastro do veículo (% km).',
      public.format_odometer_km(p_trip.initial_odometer_km),
      public.format_odometer_km(v_vehicle_initial)
      using errcode = '23514';
  end if;

  -- Serializa conclusões/correções do mesmo veículo antes de olhar as demais.
  perform pg_advisory_xact_lock(
    hashtextextended('fleetcontrol:trip_odometer:' || p_trip.vehicle_id::text, 0)
  );

  select o.trip_number
    into v_overlap
  from public.trips o
  where o.company_id = p_trip.company_id
    and o.vehicle_id = p_trip.vehicle_id
    and o.id <> p_trip.id
    and o.deleted_at is null
    and o.trip_status = 'completed'
    and o.initial_odometer_km is not null
    and o.final_odometer_km is not null
    and o.initial_odometer_km < p_trip.final_odometer_km
    and o.final_odometer_km > p_trip.initial_odometer_km
  order by o.initial_odometer_km
  limit 1;

  if v_overlap is not null then
    raise exception 'Odômetro da viagem: o intervalo % – % km se sobrepõe ao da viagem % do mesmo veículo.',
      public.format_odometer_km(p_trip.initial_odometer_km),
      public.format_odometer_km(p_trip.final_odometer_km),
      v_overlap
      using errcode = '23514';
  end if;
end;
$$;

create or replace function public.trip_odometer_correction_authorized(p_trip public.trips)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.trip_odometer_corrections c
    where c.id::text = nullif(current_setting('fleetcontrol.trip_odometer_correction', true), '')
      and c.trip_id = p_trip.id
      and c.transaction_id = txid_current()
      and c.new_initial_odometer_km = p_trip.initial_odometer_km
      and c.new_final_odometer_km = p_trip.final_odometer_km
  );
$$;

-- SECURITY DEFINER: as validações leem trips e vehicles sem depender do RLS
-- de quem grava (senão um usuário sem leitura de outras viagens escaparia da
-- checagem de sobreposição) e chamam auxiliares fechadas ao público.
create or replace function public.guard_trip_odometer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_odometer_changed boolean;
  v_entering_completed boolean;
begin
  v_odometer_changed := tg_op = 'INSERT'
    or old.initial_odometer_km is distinct from new.initial_odometer_km
    or old.final_odometer_km is distinct from new.final_odometer_km;

  -- R1: valores gravados válidos (legado intocado fica como está).
  if v_odometer_changed then
    if new.initial_odometer_km is not null
       and (new.initial_odometer_km = 'NaN'::numeric or new.initial_odometer_km < 0) then
      raise exception 'Odômetro da viagem: odômetro inicial inválido.'
        using errcode = '23514';
    end if;
    if new.final_odometer_km is not null
       and (new.final_odometer_km = 'NaN'::numeric or new.final_odometer_km < 0) then
      raise exception 'Odômetro da viagem: odômetro final inválido.'
        using errcode = '23514';
    end if;
  end if;

  if tg_op = 'UPDATE' and old.trip_status = 'completed' then
    -- R3
    if new.trip_status is distinct from 'completed' then
      raise exception 'Odômetro da viagem: uma viagem concluída não pode voltar para outro status.'
        using errcode = '42501';
    end if;
    -- R4
    if new.vehicle_id is distinct from old.vehicle_id then
      raise exception 'Odômetro da viagem: não é permitido trocar o veículo de uma viagem concluída.'
        using errcode = '42501';
    end if;
  end if;

  v_entering_completed := new.trip_status = 'completed'
    and new.deleted_at is null
    and (
      tg_op = 'INSERT'
      or old.trip_status is distinct from 'completed'
      or old.deleted_at is not null
    );

  if v_entering_completed then
    -- R2
    perform public.assert_trip_odometer_complete(new);
    return new;
  end if;

  if tg_op = 'UPDATE' and old.trip_status = 'completed' and v_odometer_changed then
    -- R5
    if not public.trip_odometer_correction_authorized(new) then
      raise exception 'Odômetro da viagem: a quilometragem de uma viagem concluída só pode ser alterada pela correção de odômetro, com permissão específica.'
        using errcode = '42501';
    end if;
    perform public.assert_trip_odometer_complete(new);
  end if;

  return new;
end;
$$;

drop trigger if exists trips_guard_odometer on public.trips;

create trigger trips_guard_odometer
  before insert or update on public.trips
  for each row
  execute function public.guard_trip_odometer();

revoke all on function public.format_odometer_km(numeric) from public, anon, authenticated;
revoke all on function public.assert_trip_odometer_complete(public.trips) from public, anon, authenticated;
revoke all on function public.trip_odometer_correction_authorized(public.trips) from public, anon, authenticated;
revoke all on function public.guard_trip_odometer() from public, anon, authenticated;
revoke all on function public.guard_trip_odometer_correction_row() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. RPC de correção excepcional (R5)
-- ---------------------------------------------------------------------------

create or replace function public.correct_trip_odometer(
  p_trip_id uuid,
  p_initial_odometer_km numeric,
  p_final_odometer_km numeric,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_trip public.trips%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_actor_name text;
  v_correction_id uuid;
begin
  if v_actor is null then
    raise exception 'Odômetro da viagem: faça login para corrigir o odômetro.'
      using errcode = '42501';
  end if;

  select * into v_trip
  from public.trips
  where id = p_trip_id
  for update;

  if not found or v_trip.deleted_at is not null then
    raise exception 'Odômetro da viagem: viagem não encontrada.'
      using errcode = 'P0002';
  end if;

  if not (
    public.has_company_permission(v_trip.company_id, 'trips:odometer_correct')
    or public.is_company_super_admin(v_trip.company_id)
  ) then
    raise exception 'Odômetro da viagem: você não tem permissão para corrigir o odômetro de viagens concluídas.'
      using errcode = '42501';
  end if;

  if v_trip.trip_status <> 'completed' then
    raise exception 'Odômetro da viagem: a correção vale só para viagens concluídas; edite a viagem normalmente.'
      using errcode = '23514';
  end if;

  if length(v_reason) < 10 then
    raise exception 'Odômetro da viagem: informe o motivo da correção (mínimo de 10 caracteres).'
      using errcode = '23514';
  end if;

  if p_initial_odometer_km is null or p_final_odometer_km is null then
    raise exception 'Odômetro da viagem: informe o odômetro inicial e o final.'
      using errcode = '23514';
  end if;

  if p_initial_odometer_km = 'NaN'::numeric or p_initial_odometer_km < 0
     or p_final_odometer_km = 'NaN'::numeric or p_final_odometer_km < 0 then
    raise exception 'Odômetro da viagem: informe leituras de odômetro válidas.'
      using errcode = '23514';
  end if;

  if p_final_odometer_km <= p_initial_odometer_km then
    raise exception 'Odômetro da viagem: o odômetro final deve ser maior que o inicial.'
      using errcode = '23514';
  end if;

  if p_initial_odometer_km is not distinct from v_trip.initial_odometer_km
     and p_final_odometer_km is not distinct from v_trip.final_odometer_km then
    raise exception 'Odômetro da viagem: os valores informados são iguais aos atuais.'
      using errcode = '23514';
  end if;

  select full_name into v_actor_name from public.profiles where id = v_actor;

  insert into public.trip_odometer_corrections (
    company_id, trip_id, vehicle_id,
    previous_initial_odometer_km, previous_final_odometer_km,
    new_initial_odometer_km, new_final_odometer_km,
    reason, corrected_by, corrected_by_name
  )
  values (
    v_trip.company_id, v_trip.id, v_trip.vehicle_id,
    v_trip.initial_odometer_km, v_trip.final_odometer_km,
    p_initial_odometer_km, p_final_odometer_km,
    v_reason, v_actor, v_actor_name
  )
  returning id into v_correction_id;

  perform set_config('fleetcontrol.trip_odometer_correction', v_correction_id::text, true);

  update public.trips
  set initial_odometer_km = p_initial_odometer_km,
      final_odometer_km = p_final_odometer_km,
      updated_by = v_actor
  where id = v_trip.id;

  perform set_config('fleetcontrol.trip_odometer_correction', '', true);

  insert into public.trip_history (
    company_id, branch_id, trip_id, action, changes,
    previous_trip_status, new_trip_status, created_by
  )
  values (
    v_trip.company_id, v_trip.branch_id, v_trip.id, 'odometer_correction',
    jsonb_build_object(
      'correction_id', v_correction_id,
      'initial_odometer_km', jsonb_build_object('from', v_trip.initial_odometer_km, 'to', p_initial_odometer_km),
      'final_odometer_km', jsonb_build_object('from', v_trip.final_odometer_km, 'to', p_final_odometer_km),
      'distance_km', jsonb_build_object(
        'from', v_trip.final_odometer_km - v_trip.initial_odometer_km,
        'to', p_final_odometer_km - p_initial_odometer_km
      ),
      'reason', v_reason
    ),
    'completed', 'completed', v_actor
  );

  return v_correction_id;
end;
$$;

comment on function public.correct_trip_odometer(uuid, numeric, numeric, text) is
  'Exceptional, audited odometer correction of a completed trip (permission trips:odometer_correct).';

revoke all on function public.correct_trip_odometer(uuid, numeric, numeric, text) from public, anon;
grant execute on function public.correct_trip_odometer(uuid, numeric, numeric, text) to authenticated;
