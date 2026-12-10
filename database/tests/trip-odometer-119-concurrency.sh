#!/usr/bin/env bash
# FleetControl — concorrência e falsificação da migration 119 (odômetro das
# viagens), em sessões reais.
#
# Rodar SOMENTE num banco PostgreSQL local, isolado e DESCARTÁVEL, com as
# migrations aplicadas (shim + 001..119). Este script GRAVA e COMITA dados de
# teste (não há como testar duas sessões numa transação desfeita).
#
#   KM119_DISPOSABLE_DB=yes PGHOST=127.0.0.1 PGPORT=54410 PGUSER=postgres \
#     PGDATABASE=<banco_descartavel> PSQL=/caminho/psql \
#     bash database/tests/trip-odometer-119-concurrency.sh
#
# Cenários (a sessão 1 segura a transação por alguns segundos):
#   A. duas conclusões simultâneas do mesmo veículo com intervalos sobrepostos:
#      a segunda espera o commit da primeira e é recusada;
#   B. duas conclusões simultâneas do mesmo veículo sem sobreposição: ambas
#      passam (a trava serializa, não bloqueia);
#   C. correção (RPC) e conclusão simultâneas disputando o mesmo intervalo: a
#      segunda é recusada;
#   D. falsificação: outra transação reaproveita o id de uma correção já
#      comitada no contexto fleetcontrol.trip_odometer_correction: recusada.

set -uo pipefail

if [ "${KM119_DISPOSABLE_DB:-}" != yes ]; then
  echo "recusado: defina KM119_DISPOSABLE_DB=yes (banco local descartável)"; exit 2
fi
case "${PGHOST:-}" in
  127.0.0.1|localhost|::1) ;;
  *) echo "recusado: PGHOST precisa ser local"; exit 2 ;;
esac

PSQL_BIN="${PSQL:-psql}"
run() { "$PSQL_BIN" -X -q -v ON_ERROR_STOP=1 -At "$@"; }

ADM=e119a000-0000-4000-8000-000000000001
CO=e119a0c0-0000-4000-8000-000000000001
V1=e119a0e0-0000-4000-8000-000000000001
T=e119a0f0-0000-4000-8000-0000000000   # + sufixo de 2 dígitos

ACT_AS="select set_config('request.jwt.claims', json_build_object('sub', '$ADM', 'role', 'authenticated')::text, false); set role authenticated;"

run <<SQL > /dev/null || { echo "falha no cenário inicial"; exit 1; }
insert into auth.users (id, email, raw_user_meta_data) values ('$ADM', 'conc@km119.test', '{"full_name": "Conc KM"}');
insert into public.companies (id, legal_name, tax_id, slug, email)
values ('$CO', 'Empresa Concorrência KM', 'KM119-CONC', 'km119-concorrencia', 'c@km119.test');
with r as (insert into public.roles (company_id, name) values ('$CO', 'Conc KM') returning id)
insert into public.role_permissions (role_id, permission_id, company_id)
select r.id, p.id, '$CO' from r cross join public.permissions p
where p.code in ('trips:read', 'trips:create', 'trips:update', 'trips:odometer_correct');
insert into public.company_members (company_id, profile_id, role_id)
select '$CO', '$ADM', id from public.roles where company_id = '$CO' and name = 'Conc KM';
insert into public.vehicles (id, company_id, plate, vehicle_type) values ('$V1', '$CO', 'KMC0001', 'truck');
-- Sem veículo: o índice da 095 só admite uma viagem ativa por veículo. O
-- veículo entra junto com a conclusão, como numa gravação direta/integração.
insert into public.trips (id, company_id, trip_number, trip_status)
select ('${T}' || lpad(n::text, 2, '0'))::uuid, '$CO', 'C-' || n, 'in_progress'
from generate_series(1, 8) n;
SQL

fail=0
complete_sql() { # id inicial final
  echo "update public.trips set trip_status = 'completed', completed_at = now(), vehicle_id = '$V1', initial_odometer_km = $2, final_odometer_km = $3 where id = '${T}$1';"
}
status_of() { run -c "select trip_status from public.trips where id = '${T}$1'"; }

# A. Sobrepostas: C-1 (1.000 → 1.500) segura 4 s; C-2 (1.200 → 1.700) começa 1 s depois.
(
  run <<SQL > /dev/null 2>&1
begin;
$ACT_AS
$(complete_sql 01 1000 1500)
select pg_sleep(4);
commit;
SQL
) &
P1=$!
sleep 1
t0=$(date +%s)
outA=$(run 2>&1 <<SQL
$ACT_AS
$(complete_sql 02 1200 1700)
SQL
)
waited=$(( $(date +%s) - t0 ))
wait $P1
if [ "$(status_of 01)" = completed ] && [ "$(status_of 02)" = in_progress ] && echo "$outA" | grep -q "sobrepõe" && [ "$waited" -ge 2 ]; then
  echo "A ok: a segunda conclusão esperou ${waited}s e foi recusada: $(echo "$outA" | grep -o 'Odômetro.*' | head -1)"
else
  echo "A FALHOU: C-1=$(status_of 01) C-2=$(status_of 02) esperou=${waited}s saída=$outA"; fail=1
fi

# B. Sem sobreposição: C-3 (1.500 → 1.800) segura 3 s; C-4 (1.800 → 2.100) começa 1 s depois.
(
  run <<SQL > /dev/null 2>&1
begin;
$ACT_AS
$(complete_sql 03 1500 1800)
select pg_sleep(3);
commit;
SQL
) &
P1=$!
sleep 1
outB=$(run 2>&1 <<SQL
$ACT_AS
$(complete_sql 04 1800 2100)
SQL
)
wait $P1
if [ "$(status_of 03)" = completed ] && [ "$(status_of 04)" = completed ]; then
  echo "B ok: duas conclusões sem sobreposição passaram (serializadas, sem bloqueio)"
else
  echo "B FALHOU: C-3=$(status_of 03) C-4=$(status_of 04) saída=$outB"; fail=1
fi

# C. Correção de C-4 para 1.800 → 2.400 segura 4 s; conclusão de C-5 (2.200 → 2.500) começa 1 s depois.
(
  run <<SQL > /dev/null 2>&1
begin;
$ACT_AS
select public.correct_trip_odometer('${T}04', 1800, 2400, 'Leitura final conferida no tacógrafo');
select pg_sleep(4);
commit;
SQL
) &
P1=$!
sleep 1
outC=$(run 2>&1 <<SQL
$ACT_AS
$(complete_sql 05 2200 2500)
SQL
)
wait $P1
finalC4=$(run -c "select final_odometer_km::int from public.trips where id = '${T}04'")
if [ "$finalC4" = 2400 ] && [ "$(status_of 05)" = in_progress ] && echo "$outC" | grep -q "sobrepõe"; then
  echo "C ok: a correção comitou (C-4 final 2400) e a conclusão concorrente foi recusada"
else
  echo "C FALHOU: C-4 final=$finalC4 C-5=$(status_of 05) saída=$outC"; fail=1
fi

# D. Falsificação: reaproveitar o id da correção comitada em outra transação.
CID=$(run -c "select id from public.trip_odometer_corrections where trip_id = '${T}04'")
forge() { # id inicial final
  run 2>&1 <<SQL
begin;
$ACT_AS
select set_config('fleetcontrol.trip_odometer_correction', '$CID', true);
update public.trips set initial_odometer_km = $2, final_odometer_km = $3 where id = '${T}$1';
commit;
SQL
}
outD1=$(forge 03 1800 2400)   # outra viagem, mesmos valores da correção
outD2=$(forge 04 1800 2300)   # mesma viagem, valores diferentes
finalC3=$(run -c "select final_odometer_km::int from public.trips where id = '${T}03'")
finalC4b=$(run -c "select final_odometer_km::int from public.trips where id = '${T}04'")
if echo "$outD1" | grep -q "só pode ser alterada pela correção" && echo "$outD2" | grep -q "só pode ser alterada pela correção" \
   && [ "$finalC3" = 1800 ] && [ "$finalC4b" = 2400 ]; then
  echo "D ok: contexto de correção reaproveitado em outra transação foi recusado (outra viagem e outros valores)"
else
  echo "D FALHOU: C-3 final=$finalC3 C-4 final=$finalC4b saída1=$outD1 saída2=$outD2"; fail=1
fi

audits=$(run -c "select count(*) from public.trip_odometer_corrections where company_id = '$CO'")
overlaps=$(run -c "select count(*) from public.trips a join public.trips b on a.vehicle_id = b.vehicle_id and a.id < b.id
  where a.company_id = '$CO' and a.trip_status = 'completed' and b.trip_status = 'completed'
    and a.deleted_at is null and b.deleted_at is null
    and a.initial_odometer_km < b.final_odometer_km and a.final_odometer_km > b.initial_odometer_km")
echo "registros de correção: $audits (esperado 1); intervalos sobrepostos no veículo: $overlaps (esperado 0)"
[ "$audits" = 1 ] && [ "$overlaps" = 0 ] || fail=1

if [ $fail = 0 ]; then echo "trip-odometer-119-concurrency: todos os cenários passaram"; else echo "trip-odometer-119-concurrency: FALHOU"; exit 1; fi
