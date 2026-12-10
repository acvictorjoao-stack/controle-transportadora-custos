-- FleetControl — teste comportamental da migration 119 (integridade do
-- odômetro das viagens): regras R1–R5, permissões, auditoria, RLS e
-- compatibilidade com viagens antigas.
-- Rodar SOMENTE em PostgreSQL local e isolado, com as migrations aplicadas
-- (database/tests/support/local-supabase-shim.sql + 001..119), como
-- superusuário e a partir da raiz do repositório:
--   psql -v ON_ERROR_STOP=1 -f database/tests/trip-odometer-119.sql
-- Tudo roda numa transação desfeita no fim; nenhum dado permanece.
-- A falsificação do contexto de correção entre transações e a concorrência
-- ficam em trip-odometer-119-concurrency.sh (precisam de sessões reais).

begin;

create temp table _t (seq serial, name text not null, ok boolean not null, detail text);
grant all on _t to public;
grant all on sequence _t_seq_seq to public;

create function pg_temp.expect(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into pg_temp._t (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
$$;

create function pg_temp.expect_error(p_name text, p_sql text, p_errcode text default null, p_message text default null)
returns void language plpgsql as $$
begin
  begin
    execute p_sql;
    perform pg_temp.expect(p_name, false, 'não falhou');
  exception when others then
    perform pg_temp.expect(p_name,
      (p_errcode is null or sqlstate = p_errcode) and (p_message is null or sqlerrm like p_message),
      sqlstate || ': ' || sqlerrm);
  end;
end;
$$;

create function pg_temp.expect_ok(p_name text, p_sql text)
returns void language plpgsql as $$
begin
  begin
    execute p_sql;
    perform pg_temp.expect(p_name, true);
  exception when others then
    perform pg_temp.expect(p_name, false, sqlstate || ': ' || sqlerrm);
  end;
end;
$$;

create function pg_temp.act_as(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

create function pg_temp.act_as_owner() returns void language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
end;
$$;

create function pg_temp.role_id(p_company uuid, p_name text) returns uuid language sql as $$
  select id from public.roles where company_id = p_company and name = p_name and deleted_at is null;
$$;

-- ---------------------------------------------------------------------------
-- Cenário
--   Empresa A: Administrador (ADM), Operacional (OPE), Consulta (CON).
--   Empresa B: Administrador (ADB).
--   Veículos A1 (cadastro 1.000 km) e A2 (0 km) na A; B1 na B.
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_user_meta_data) values
  ('e1190000-0000-4000-8000-000000000001', 'adm@km119.test', '{"full_name": "Administrador A"}'),
  ('e1190000-0000-4000-8000-000000000002', 'ope@km119.test', '{"full_name": "Operacional A"}'),
  ('e1190000-0000-4000-8000-000000000003', 'con@km119.test', '{"full_name": "Consulta A"}'),
  ('e1190000-0000-4000-8000-000000000004', 'adb@km119.test', '{"full_name": "Administrador B"}');

insert into public.companies (id, legal_name, tax_id, slug, email) values
  ('e119c000-0000-4000-8000-00000000000a', 'Empresa 119 A', 'KM119-A', 'km119-a', 'a@km119.test'),
  ('e119c000-0000-4000-8000-00000000000b', 'Empresa 119 B', 'KM119-B', 'km119-b', 'b@km119.test');

insert into public.company_members (company_id, profile_id, role_id) values
  ('e119c000-0000-4000-8000-00000000000a', 'e1190000-0000-4000-8000-000000000001',
    pg_temp.role_id('e119c000-0000-4000-8000-00000000000a', 'Administrador')),
  ('e119c000-0000-4000-8000-00000000000a', 'e1190000-0000-4000-8000-000000000002',
    pg_temp.role_id('e119c000-0000-4000-8000-00000000000a', 'Operacional')),
  ('e119c000-0000-4000-8000-00000000000a', 'e1190000-0000-4000-8000-000000000003',
    pg_temp.role_id('e119c000-0000-4000-8000-00000000000a', 'Consulta')),
  ('e119c000-0000-4000-8000-00000000000b', 'e1190000-0000-4000-8000-000000000004',
    pg_temp.role_id('e119c000-0000-4000-8000-00000000000b', 'Administrador'));

insert into public.vehicles (id, company_id, plate, vehicle_type, initial_odometer_km, current_odometer_km) values
  ('e119e000-0000-4000-8000-0000000000a1', 'e119c000-0000-4000-8000-00000000000a', 'KMA0001', 'truck', 1000, 1000),
  ('e119e000-0000-4000-8000-0000000000a2', 'e119c000-0000-4000-8000-00000000000a', 'KMA0002', 'truck', 0, 0),
  ('e119e000-0000-4000-8000-0000000000b1', 'e119c000-0000-4000-8000-00000000000b', 'KMB0001', 'truck', 0, 0);

-- Viagem antiga (anterior à 119): concluída sem odômetro, gravada sem
-- gatilhos para simular o legado.
set local session_replication_role = replica;
insert into public.trips (id, company_id, trip_number, trip_status, vehicle_id, planned_distance_km)
values ('e119f000-0000-4000-8000-0000000000f0', 'e119c000-0000-4000-8000-00000000000a', 'LEGADO-1', 'completed',
        'e119e000-0000-4000-8000-0000000000a2', 980);
insert into public.trips (id, company_id, trip_number, trip_status, vehicle_id, deleted_at)
values ('e119f000-0000-4000-8000-0000000000f1', 'e119c000-0000-4000-8000-00000000000a', 'LEGADO-2', 'completed',
        'e119e000-0000-4000-8000-0000000000a2', now());
set local session_replication_role = origin;

-- ---------------------------------------------------------------------------
-- 1. Permissão e papéis
-- ---------------------------------------------------------------------------

select pg_temp.expect('1.1 permissão trips:odometer_correct existe',
  exists (select 1 from public.permissions where code = 'trips:odometer_correct' and action = 'odometer_correct'));
select pg_temp.expect('1.2 Administrador e Super Admin recebem a permissão; Operacional e Consulta não',
  (select string_agg(r.name, ',' order by r.name)
     from public.role_permissions rp
     join public.roles r on r.id = rp.role_id
     join public.permissions p on p.id = rp.permission_id
    where r.company_id = 'e119c000-0000-4000-8000-00000000000a' and p.code = 'trips:odometer_correct')
  = 'Administrador,Super Admin');

-- ---------------------------------------------------------------------------
-- 2. Conclusão (R1, R2) — pelo usuário Operacional, via RLS (como o app/PostgREST)
-- ---------------------------------------------------------------------------

select pg_temp.act_as('e1190000-0000-4000-8000-000000000002');

select pg_temp.expect_ok('2.1 cria viagem programada sem odômetro',
  $$insert into public.trips (id, company_id, trip_number, trip_status, vehicle_id)
    values ('e119f000-0000-4000-8000-000000000001', 'e119c000-0000-4000-8000-00000000000a', 'T-1', 'in_progress',
            'e119e000-0000-4000-8000-0000000000a1')$$);

select pg_temp.expect_error('2.2 concluir sem odômetro inicial é recusado',
  $$update public.trips set trip_status = 'completed', final_odometer_km = 1500
    where id = 'e119f000-0000-4000-8000-000000000001'$$, '23514', '%odômetro inicial%');

select pg_temp.expect_error('2.3 concluir sem odômetro final é recusado',
  $$update public.trips set trip_status = 'completed', initial_odometer_km = 1000
    where id = 'e119f000-0000-4000-8000-000000000001'$$, '23514', '%odômetro final%');

select pg_temp.expect_error('2.4 final igual ao inicial é recusado',
  $$update public.trips set trip_status = 'completed', initial_odometer_km = 1000, final_odometer_km = 1000
    where id = 'e119f000-0000-4000-8000-000000000001'$$, '23514', '%maior que o inicial%');

select pg_temp.expect_error('2.5 final menor que o inicial é recusado',
  $$update public.trips set trip_status = 'completed', initial_odometer_km = 1200, final_odometer_km = 1100
    where id = 'e119f000-0000-4000-8000-000000000001'$$, '23514');

select pg_temp.expect_error('2.6 odômetro negativo é recusado (mesmo fora da conclusão)',
  $$update public.trips set initial_odometer_km = -1 where id = 'e119f000-0000-4000-8000-000000000001'$$,
  '23514', '%inválido%');

select pg_temp.expect_error('2.7 odômetro NaN é recusado',
  $$update public.trips set initial_odometer_km = 'NaN' where id = 'e119f000-0000-4000-8000-000000000001'$$,
  '23514', '%inválido%');

select pg_temp.expect_error('2.8 inicial abaixo do odômetro de cadastro do veículo é recusado',
  $$update public.trips set trip_status = 'completed', initial_odometer_km = 500, final_odometer_km = 900
    where id = 'e119f000-0000-4000-8000-000000000001'$$, '23514', '%cadastro do veículo%');

select pg_temp.expect_ok('2.9 cria viagem sem veículo',
  $$insert into public.trips (id, company_id, trip_number, trip_status)
    values ('e119f000-0000-4000-8000-000000000002', 'e119c000-0000-4000-8000-00000000000a', 'T-2', 'in_progress')$$);
select pg_temp.expect_error('2.10 concluir sem veículo é recusado',
  $$update public.trips set trip_status = 'completed', initial_odometer_km = 10, final_odometer_km = 20
    where id = 'e119f000-0000-4000-8000-000000000002'$$, '23514', '%informe o veículo%');

select pg_temp.expect_error('2.11 veículo de outra empresa é recusado',
  $$update public.trips set vehicle_id = 'e119e000-0000-4000-8000-0000000000b1', trip_status = 'completed',
      initial_odometer_km = 10, final_odometer_km = 20
    where id = 'e119f000-0000-4000-8000-000000000002'$$);

select pg_temp.expect_ok('2.12 conclusão válida (1.000 → 1.500 km)',
  $$update public.trips set trip_status = 'completed', initial_odometer_km = 1000, final_odometer_km = 1500
    where id = 'e119f000-0000-4000-8000-000000000001'$$);

select pg_temp.expect_error('2.13 intervalo sobreposto no mesmo veículo é recusado',
  $$insert into public.trips (company_id, trip_number, trip_status, vehicle_id, initial_odometer_km, final_odometer_km)
    values ('e119c000-0000-4000-8000-00000000000a', 'T-3', 'completed', 'e119e000-0000-4000-8000-0000000000a1', 1400, 1600)$$,
  '23514', '%sobrepõe%T-1%');

select pg_temp.expect_ok('2.14 intervalo encostado (1.500 → 1.800) é aceito',
  $$insert into public.trips (id, company_id, trip_number, trip_status, vehicle_id, initial_odometer_km, final_odometer_km)
    values ('e119f000-0000-4000-8000-000000000003', 'e119c000-0000-4000-8000-00000000000a', 'T-3', 'completed',
            'e119e000-0000-4000-8000-0000000000a1', 1500, 1800)$$);

select pg_temp.expect_ok('2.15 o mesmo intervalo em outro veículo é aceito',
  $$insert into public.trips (id, company_id, trip_number, trip_status, vehicle_id, initial_odometer_km, final_odometer_km)
    values ('e119f000-0000-4000-8000-000000000004', 'e119c000-0000-4000-8000-00000000000a', 'T-4', 'completed', 'e119e000-0000-4000-8000-0000000000a2', 1400, 1600)$$);

select pg_temp.expect('2.16 KM realizado = final − inicial',
  (select final_odometer_km - initial_odometer_km from public.trips where id = 'e119f000-0000-4000-8000-000000000001') = 500);

-- ---------------------------------------------------------------------------
-- 3. Viagem concluída protegida (R3, R4, R5) — Operacional, gravação direta
-- ---------------------------------------------------------------------------

select pg_temp.expect_error('3.1 alterar o odômetro final de viagem concluída é recusado',
  $$update public.trips set final_odometer_km = 1450 where id = 'e119f000-0000-4000-8000-000000000001'$$,
  '42501', '%correção de odômetro%');

select pg_temp.expect_error('3.2 apagar o odômetro de viagem concluída é recusado',
  $$update public.trips set final_odometer_km = null where id = 'e119f000-0000-4000-8000-000000000001'$$,
  '42501');

select pg_temp.expect_error('3.3 aumentar o odômetro de viagem concluída também é recusado',
  $$update public.trips set final_odometer_km = 1499.5, initial_odometer_km = 1000 where id = 'e119f000-0000-4000-8000-000000000001'$$,
  '42501');

select pg_temp.expect_error('3.4 viagem concluída não volta para em andamento',
  $$update public.trips set trip_status = 'in_progress' where id = 'e119f000-0000-4000-8000-000000000001'$$,
  '42501', '%voltar para outro status%');

select pg_temp.expect_error('3.5 viagem concluída não troca de veículo',
  $$update public.trips set vehicle_id = 'e119e000-0000-4000-8000-0000000000a2' where id = 'e119f000-0000-4000-8000-000000000001'$$,
  '42501', '%trocar o veículo%');

select pg_temp.expect_ok('3.6 outras alterações em viagem concluída continuam livres (frete, metadados, observação)',
  $$update public.trips set actual_freight_value = 1234, notes = 'conferido', metadata = '{"billing_ready": true}'
    where id = 'e119f000-0000-4000-8000-000000000001'$$);

select pg_temp.expect_ok('3.7 excluir logicamente viagem concluída continua permitido',
  $$update public.trips set deleted_at = now() where id = 'e119f000-0000-4000-8000-000000000004'$$);

-- Legado
select pg_temp.expect_ok('3.8 viagem antiga sem odômetro aceita outras alterações',
  $$update public.trips set notes = 'legado conferido' where id = 'e119f000-0000-4000-8000-0000000000f0'$$);

select pg_temp.expect_error('3.9 viagem antiga sem odômetro não recebe KM fora da correção',
  $$update public.trips set initial_odometer_km = 2000, final_odometer_km = 2300
    where id = 'e119f000-0000-4000-8000-0000000000f0'$$, '42501');

select pg_temp.act_as_owner();
select pg_temp.expect_error('3.10 restaurar viagem concluída antiga sem odômetro é recusado',
  $$update public.trips set deleted_at = null where id = 'e119f000-0000-4000-8000-0000000000f1'$$,
  '23514', '%odômetro inicial%');

select pg_temp.expect_error('3.11 o dono do banco também está sujeito à trava (SQL direto)',
  $$update public.trips set final_odometer_km = 1450 where id = 'e119f000-0000-4000-8000-000000000001'$$,
  '42501');

set local role service_role;
select pg_temp.expect_error('3.12 service_role (seed/integração) também está sujeito à trava',
  $$insert into public.trips (company_id, trip_number, trip_status, vehicle_id, initial_odometer_km)
    values ('e119c000-0000-4000-8000-00000000000a', 'T-SR', 'completed', 'e119e000-0000-4000-8000-0000000000a2', 5000)$$,
  '23514');
reset role;

-- ---------------------------------------------------------------------------
-- 4. Correção excepcional (RPC correct_trip_odometer)
-- ---------------------------------------------------------------------------

select pg_temp.act_as('e1190000-0000-4000-8000-000000000002');
select pg_temp.expect_error('4.1 Operacional sem a permissão não corrige',
  $$select public.correct_trip_odometer('e119f000-0000-4000-8000-000000000001', 1000, 1450, 'leitura errada no painel')$$,
  '42501', '%permissão%');

select pg_temp.act_as('e1190000-0000-4000-8000-000000000003');
select pg_temp.expect_error('4.2 Consulta não corrige',
  $$select public.correct_trip_odometer('e119f000-0000-4000-8000-000000000001', 1000, 1450, 'leitura errada no painel')$$,
  '42501');

select pg_temp.act_as('e1190000-0000-4000-8000-000000000004');
select pg_temp.expect_error('4.3 Administrador de outra empresa não corrige',
  $$select public.correct_trip_odometer('e119f000-0000-4000-8000-000000000001', 1000, 1450, 'leitura errada no painel')$$,
  '42501');

select pg_temp.act_as('e1190000-0000-4000-8000-000000000001');
select pg_temp.expect_error('4.4 motivo curto é recusado',
  $$select public.correct_trip_odometer('e119f000-0000-4000-8000-000000000001', 1000, 1450, 'erro')$$,
  '23514', '%motivo%');
select pg_temp.expect_error('4.5 valores iguais aos atuais são recusados',
  $$select public.correct_trip_odometer('e119f000-0000-4000-8000-000000000001', 1000, 1500, 'sem mudança nenhuma aqui')$$,
  '23514', '%iguais%');
select pg_temp.expect_error('4.6 correção com final menor que o inicial é recusada',
  $$select public.correct_trip_odometer('e119f000-0000-4000-8000-000000000001', 1000, 900, 'leitura errada no painel')$$,
  '23514', '%maior que o inicial%');
select pg_temp.expect_error('4.7 correção que invade outra viagem do veículo é recusada',
  $$select public.correct_trip_odometer('e119f000-0000-4000-8000-000000000001', 1000, 1700, 'leitura errada no painel')$$,
  '23514', '%sobrepõe%');
select pg_temp.expect_error('4.8 correção de viagem não concluída é recusada',
  $$select public.correct_trip_odometer('e119f000-0000-4000-8000-000000000002', 10, 20, 'leitura errada no painel')$$,
  '23514', '%só para viagens concluídas%');
select pg_temp.expect('4.9 tentativas recusadas não deixam auditoria',
  (select count(*) = 0 from public.trip_odometer_corrections));

select pg_temp.expect_ok('4.10 Administrador corrige (1.000 → 1.450 km)',
  $$select public.correct_trip_odometer('e119f000-0000-4000-8000-000000000001', 1000, 1450, 'Leitura do painel digitada errada')$$);

select pg_temp.expect('4.11 viagem atualizada',
  (select initial_odometer_km = 1000 and final_odometer_km = 1450 from public.trips where id = 'e119f000-0000-4000-8000-000000000001'));

select pg_temp.expect('4.12 auditoria com usuário, data, valor anterior e novo',
  (select count(*) = 1
     from public.trip_odometer_corrections c
    where c.trip_id = 'e119f000-0000-4000-8000-000000000001'
      and c.previous_initial_odometer_km = 1000 and c.previous_final_odometer_km = 1500
      and c.new_initial_odometer_km = 1000 and c.new_final_odometer_km = 1450
      and c.corrected_by = 'e1190000-0000-4000-8000-000000000001'
      and c.corrected_by_name = 'Administrador A'
      and c.corrected_at is not null
      and c.reason = 'Leitura do painel digitada errada'
      and c.company_id = 'e119c000-0000-4000-8000-00000000000a'
      and c.vehicle_id = 'e119e000-0000-4000-8000-0000000000a1'));

select pg_temp.expect('4.13 histórico da viagem registra a correção',
  (select count(*) = 1 from public.trip_history h
    where h.trip_id = 'e119f000-0000-4000-8000-000000000001'
      and h.action = 'odometer_correction'
      and (h.changes -> 'final_odometer_km' ->> 'from')::numeric = 1500
      and (h.changes -> 'final_odometer_km' ->> 'to')::numeric = 1450
      and (h.changes -> 'distance_km' ->> 'to')::numeric = 450
      and h.created_by = 'e1190000-0000-4000-8000-000000000001'));

select pg_temp.expect('4.14 contexto de correção não sobra depois da RPC',
  coalesce(current_setting('fleetcontrol.trip_odometer_correction', true), '') = '');

select pg_temp.expect_ok('4.15 viagem antiga sem odômetro é regularizada pela correção (com auditoria)',
  $$select public.correct_trip_odometer('e119f000-0000-4000-8000-0000000000f0', 2000, 2300, 'Odômetro do diário de bordo')$$);
select pg_temp.expect('4.16 auditoria do legado guarda o anterior vazio',
  (select previous_initial_odometer_km is null and previous_final_odometer_km is null
     from public.trip_odometer_corrections where trip_id = 'e119f000-0000-4000-8000-0000000000f0'));

select pg_temp.expect_error('4.17 usuário não insere auditoria diretamente',
  $$insert into public.trip_odometer_corrections (company_id, trip_id, new_initial_odometer_km, new_final_odometer_km, reason, corrected_by)
    values ('e119c000-0000-4000-8000-00000000000a', 'e119f000-0000-4000-8000-000000000001', 1000, 1400, 'tentativa direta', 'e1190000-0000-4000-8000-000000000001')$$,
  '42501');
select pg_temp.expect_error('4.18 usuário não chama as funções internas da trava',
  $$select public.trip_odometer_correction_authorized(t) from public.trips t limit 1$$, '42501');

-- RLS da auditoria
select pg_temp.act_as('e1190000-0000-4000-8000-000000000003');
select pg_temp.expect('4.19 Consulta da empresa lê a auditoria',
  (select count(*) = 2 from public.trip_odometer_corrections));
select pg_temp.act_as('e1190000-0000-4000-8000-000000000004');
select pg_temp.expect('4.20 outra empresa não lê a auditoria',
  (select count(*) = 0 from public.trip_odometer_corrections));

set local role anon;
select pg_temp.expect_error('4.21 anon não executa a RPC',
  $$select public.correct_trip_odometer('e119f000-0000-4000-8000-000000000001', 1000, 1400, 'tentativa anônima')$$,
  '42501');
reset role;

-- ---------------------------------------------------------------------------
-- 5. Auditoria só de inclusão
-- ---------------------------------------------------------------------------

select pg_temp.act_as_owner();
select pg_temp.expect_error('5.1 alterar registro de correção é recusado (inclusive para o dono)',
  $$update public.trip_odometer_corrections set reason = 'reescrito depois'$$, '42501');
select pg_temp.expect_error('5.2 excluir registro de correção diretamente é recusado',
  $$delete from public.trip_odometer_corrections$$, '42501');
select pg_temp.expect_ok('5.3 exclusão física da viagem (reset HML) leva a auditoria em cascata',
  $$delete from public.trips where id = 'e119f000-0000-4000-8000-0000000000f0'$$);
select pg_temp.expect('5.4 só a auditoria da viagem excluída saiu',
  (select count(*) = 1 from public.trip_odometer_corrections));

-- ---------------------------------------------------------------------------
-- Resultado
-- ---------------------------------------------------------------------------

select seq, ok, name, detail from _t order by seq;

do $$
declare
  v_fail int;
  v_total int;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_total from pg_temp._t;
  if v_fail > 0 then
    raise exception 'trip-odometer-119: % de % casos falharam', v_fail, v_total;
  end if;
  raise notice 'trip-odometer-119: % casos, todos passaram', v_total;
end $$;

rollback;
