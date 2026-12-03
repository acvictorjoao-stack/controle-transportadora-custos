#!/usr/bin/env bash
# FleetControl — concorrência da migration 116: exclusão lógica de veículo ×
# criação de vínculo de financiamento, em duas sessões reais.
#
# Rodar SOMENTE num banco PostgreSQL local, isolado e DESCARTÁVEL, com as
# migrations aplicadas (shim + 001..116). Este script GRAVA e COMITA dados de
# teste (não há como testar duas sessões numa transação desfeita).
#
#   VF116_DISPOSABLE_DB=yes PGHOST=127.0.0.1 PGPORT=54331 PGUSER=postgres \
#     PGDATABASE=<banco_descartavel> PSQL=/caminho/psql \
#     bash database/tests/vehicle-financing-116-concurrency.sh
#
# Cenários (a sessão 1 segura a transação por alguns segundos):
#   A. vínculo primeiro: a exclusão espera o commit e é recusada (23503);
#   B. exclusão primeiro: o vínculo espera o commit e é recusado (23503).
# Sem a 116, o cenário A termina com o veículo excluído e vinculado.

set -uo pipefail

if [ "${VF116_DISPOSABLE_DB:-}" != yes ]; then
  echo "recusado: defina VF116_DISPOSABLE_DB=yes (banco local descartável)"; exit 2
fi
case "${PGHOST:-}" in
  127.0.0.1|localhost|::1) ;;
  *) echo "recusado: PGHOST precisa ser local"; exit 2 ;;
esac

PSQL_BIN="${PSQL:-psql}"
run() { "$PSQL_BIN" -X -q -v ON_ERROR_STOP=1 -At "$@"; }

ADM=e5c10000-0000-4000-8000-000000000001
CO=e5ca0000-0000-4000-8000-000000000001
V1=e5cc0000-0000-4000-8000-000000000001
V2=e5cc0000-0000-4000-8000-000000000002
V3=e5cc0000-0000-4000-8000-000000000003

ACT_AS="select set_config('request.jwt.claims', json_build_object('sub', '$ADM', 'role', 'authenticated')::text, false); set role authenticated;"

run <<SQL > /dev/null || { echo "falha no cenário inicial"; exit 1; }
insert into auth.users (id, email, raw_user_meta_data) values ('$ADM', 'conc@e5.test', '{"full_name": "Conc"}');
insert into public.companies (id, legal_name, tax_id, slug, email)
values ('$CO', 'Empresa Concorrência', 'E5-CONC', 'e5-concorrencia', 'c@e5.test');
with r as (insert into public.roles (company_id, name) values ('$CO', 'Conc') returning id)
insert into public.role_permissions (role_id, permission_id, company_id)
select r.id, p.id, '$CO' from r cross join public.permissions p
where p.code in ('financiamentos:read', 'financiamentos:create', 'financiamentos:update');
insert into public.company_members (company_id, profile_id, role_id)
select '$CO', '$ADM', id from public.roles where company_id = '$CO' and name = 'Conc';
insert into public.vehicles (id, company_id, plate, vehicle_type) values
  ('$V1', '$CO', 'CONC001', 'truck'), ('$V2', '$CO', 'CONC002', 'truck'), ('$V3', '$CO', 'CONC003', 'truck');
insert into public.company_enabled_modules (company_id, module_code, notes) values ('$CO', 'vehicle_financing', 'concorrência');
$ACT_AS
select public.create_vehicle_financing(
  jsonb_build_object('company_id', '$CO', 'creation_request_id', 'conc-1', 'creditor_name', 'Banco',
    'title', 'Contrato concorrência', 'contract_date', '2026-01-01', 'first_due_date', '2026-02-10',
    'installment_count', 1, 'installment_amount', 100, 'financed_amount', 100),
  '[{"vehicle_id": "$V1", "start_date": "2026-01-01"}]',
  '[{"number": 1, "due_date": "2026-02-10", "total_amount": 100, "composition_source": "unknown"}]');
SQL

FIN=$(run -c "select id from public.vehicle_financings where creation_request_id = 'conc-1'")
fail=0

# A. Vínculo primeiro (troca V1 -> V2 e segura 4 s); exclusão de V2 começa 1 s depois.
(
  run <<SQL > /dev/null 2>&1
begin;
$ACT_AS
select public.replace_vehicle_financing_links('$FIN', date '2026-03-01', '[{"vehicle_id": "$V2", "share_percent": 100}]');
select pg_sleep(4);
commit;
SQL
) &
sleep 1
start=$(date +%s)
outA=$(run -c "update public.vehicles set deleted_at = now() where id = '$V2'" 2>&1); rcA=$?
waitedA=$(( $(date +%s) - start ))
wait
if [ $rcA -ne 0 ] && echo "$outA" | grep -q "vinculado a contrato de financiamento ativo" && [ $waitedA -ge 2 ]; then
  echo "ok   A. vínculo primeiro: exclusão esperou ${waitedA}s e foi recusada"
else
  echo "FAIL A. vínculo primeiro: rc=$rcA esperou=${waitedA}s :: $outA"; fail=1
fi

# B. Exclusão primeiro (V3, segura 4 s); vínculo V2 -> V3 começa 1 s depois.
(
  run <<SQL > /dev/null 2>&1
begin;
update public.vehicles set deleted_at = now() where id = '$V3';
select pg_sleep(4);
commit;
SQL
) &
sleep 1
start=$(date +%s)
outB=$(run <<SQL 2>&1
begin;
$ACT_AS
select public.replace_vehicle_financing_links('$FIN', date '2026-04-01', '[{"vehicle_id": "$V3", "share_percent": 100}]');
commit;
SQL
); rcB=$?
waitedB=$(( $(date +%s) - start ))
wait
if [ $rcB -ne 0 ] && echo "$outB" | grep -q "Veículo não pertence à empresa do contrato" && [ $waitedB -ge 2 ]; then
  echo "ok   B. exclusão primeiro: vínculo esperou ${waitedB}s e foi recusado"
else
  echo "FAIL B. exclusão primeiro: rc=$rcB esperou=${waitedB}s :: $outB"; fail=1
fi

state=$(run -c "select string_agg(v.plate || '=' || case when v.deleted_at is null then 'ativo' else 'excluido' end
  || '/' || coalesce((select string_agg(coalesce(l.end_date::text, 'aberto'), ',') from public.vehicle_financing_vehicles l
  where l.vehicle_id = v.id), 'sem-vinculo'), ' ' order by v.plate)
  from public.vehicles v where v.company_id = '$CO'")
echo "estado final: $state"
if [ "$state" != "CONC001=ativo/2026-02-28 CONC002=ativo/aberto CONC003=excluido/sem-vinculo" ]; then
  echo "FAIL estado final inesperado"; fail=1
fi

exit $fail
