#!/usr/bin/env bash
# FleetControl — migration 117: exclusão lógica de veículo fora de READ
# COMMITTED, em sessões reais (o nível de isolamento só vale por transação).
#
# Rodar SOMENTE num banco PostgreSQL local, isolado e DESCARTÁVEL, com as
# migrations aplicadas (shim + 001..117). Este script GRAVA e COMITA dados de
# teste.
#
#   VF117_DISPOSABLE_DB=yes PGHOST=127.0.0.1 PGPORT=54331 PGUSER=postgres \
#     PGDATABASE=<banco_descartavel> PSQL=/caminho/psql \
#     bash database/tests/vehicle-financing-117-isolation.sh
#
# Casos:
#   1. empresa com o módulo, REPEATABLE READ: exclusão recusada (55000);
#   2. empresa com o módulo, SERIALIZABLE: exclusão recusada (55000);
#   3. empresa com o módulo, READ COMMITTED, veículo sem vínculo: exclui;
#   4. empresa sem o módulo e sem contratos, REPEATABLE READ: exclui (nada muda);
#   5. READ COMMITTED, veículo com vínculo vigente: recusa da 116 (23503);
#   6. corrida em REPEATABLE READ (vínculo primeiro): recusada, veículo ativo;
#   7. corrida em SERIALIZABLE (vínculo primeiro): recusada, veículo ativo.
# Sem a 117, os casos 1 e 2 sempre falham; 6 e 7 falham quando a corrida
# acontece dentro da janela (depende do tempo) e deixam o veículo excluído e
# vinculado. Com a 117 a recusa não depende do tempo.

set -uo pipefail

if [ "${VF117_DISPOSABLE_DB:-}" != yes ]; then
  echo "recusado: defina VF117_DISPOSABLE_DB=yes (banco local descartável)"; exit 2
fi
case "${PGHOST:-}" in
  127.0.0.1|localhost|::1) ;;
  *) echo "recusado: PGHOST precisa ser local"; exit 2 ;;
esac

PSQL_BIN="${PSQL:-psql}"
run() { "$PSQL_BIN" -X -q -v ON_ERROR_STOP=1 -At "$@"; }

ADM=e8a10000-0000-4000-8000-000000000001
CO=e8aa0000-0000-4000-8000-000000000001
CO2=e8aa0000-0000-4000-8000-000000000002
V=(e8ac0000-0000-4000-8000-000000000001 e8ac0000-0000-4000-8000-000000000002
   e8ac0000-0000-4000-8000-000000000003 e8ac0000-0000-4000-8000-000000000004
   e8ac0000-0000-4000-8000-000000000005 e8ac0000-0000-4000-8000-000000000006)
V9=e8ac0000-0000-4000-8000-000000000009

ACT_AS="select set_config('request.jwt.claims', json_build_object('sub', '$ADM', 'role', 'authenticated')::text, false); set role authenticated;"

run <<SQL > /dev/null || { echo "falha no cenário inicial"; exit 1; }
insert into auth.users (id, email, raw_user_meta_data) values ('$ADM', 'iso@e8.test', '{"full_name": "Iso"}');
insert into public.companies (id, legal_name, tax_id, slug, email) values
  ('$CO', 'Empresa Isolamento', 'E8-ISO', 'e8-isolamento', 'i@e8.test'),
  ('$CO2', 'Empresa Sem Módulo', 'E8-SEM', 'e8-sem-modulo', 's@e8.test');
with r as (insert into public.roles (company_id, name) values ('$CO', 'Iso') returning id)
insert into public.role_permissions (role_id, permission_id, company_id)
select r.id, p.id, '$CO' from r cross join public.permissions p
where p.code in ('financiamentos:read', 'financiamentos:create', 'financiamentos:update');
insert into public.company_members (company_id, profile_id, role_id)
select '$CO', '$ADM', id from public.roles where company_id = '$CO' and name = 'Iso';
insert into public.vehicles (id, company_id, plate, vehicle_type) values
  ('${V[0]}', '$CO', 'ISO0001', 'truck'), ('${V[1]}', '$CO', 'ISO0002', 'truck'),
  ('${V[2]}', '$CO', 'ISO0003', 'truck'), ('${V[3]}', '$CO', 'ISO0004', 'truck'),
  ('${V[4]}', '$CO', 'ISO0005', 'truck'), ('${V[5]}', '$CO', 'ISO0006', 'truck'),
  ('$V9', '$CO2', 'SEM0009', 'truck');
insert into public.company_enabled_modules (company_id, module_code, notes) values ('$CO', 'vehicle_financing', 'isolamento');
$ACT_AS
select public.create_vehicle_financing(
  jsonb_build_object('company_id', '$CO', 'creation_request_id', 'iso-1', 'creditor_name', 'Banco',
    'title', 'Contrato isolamento', 'contract_date', '2026-01-01', 'first_due_date', '2026-02-10',
    'installment_count', 1, 'installment_amount', 100, 'financed_amount', 100),
  '[{"vehicle_id": "${V[0]}", "start_date": "2026-01-01"}]',
  '[{"number": 1, "due_date": "2026-02-10", "total_amount": 100, "composition_source": "unknown"}]');
SQL

FIN=$(run -c "select id from public.vehicle_financings where creation_request_id = 'iso-1'")
fail=0
ok() { echo "ok   $1"; }
ko() { echo "FAIL $1"; fail=1; }
state() { run -c "select case when deleted_at is null then 'ativo' else 'excluido' end from public.vehicles where id = '$1'"; }

# 1 e 2: empresa com o módulo, fora de READ COMMITTED.
for level in "repeatable read" "serializable"; do
  target=${V[1]}; [ "$level" = serializable ] && target=${V[2]}
  out=$(run <<SQL 2>&1
begin isolation level $level;
update public.vehicles set deleted_at = now() where id = '$target';
commit;
SQL
  ); rc=$?
  if [ $rc -ne 0 ] && echo "$out" | grep -q "isolamento padrão" && [ "$(state "$target")" = ativo ]; then
    ok "$level, empresa com o módulo: exclusão recusada"
  else
    ko "$level, empresa com o módulo: rc=$rc :: $out"
  fi
done

# 3: READ COMMITTED, sem vínculo: exclui.
if run -c "update public.vehicles set deleted_at = now() where id = '${V[3]}'" > /dev/null 2>&1 \
   && [ "$(state "${V[3]}")" = excluido ]; then
  ok "read committed, veículo sem vínculo: excluído"
else
  ko "read committed, veículo sem vínculo não foi excluído"
fi

# 4: empresa sem o módulo e sem contratos, REPEATABLE READ: exclui.
out=$(run <<SQL 2>&1
begin isolation level repeatable read;
update public.vehicles set deleted_at = now() where id = '$V9';
commit;
SQL
); rc=$?
if [ $rc -eq 0 ] && [ "$(state "$V9")" = excluido ]; then
  ok "repeatable read, empresa sem o módulo: excluído (nada muda)"
else
  ko "repeatable read, empresa sem o módulo: rc=$rc :: $out"
fi

# 5: READ COMMITTED, vínculo vigente: recusa da 116.
out=$(run -c "update public.vehicles set deleted_at = now() where id = '${V[0]}'" 2>&1); rc=$?
if [ $rc -ne 0 ] && echo "$out" | grep -q "vinculado a contrato de financiamento ativo"; then
  ok "read committed, vínculo vigente: recusa da 116 mantida"
else
  ko "read committed, vínculo vigente: rc=$rc :: $out"
fi

# 6 e 7: corrida, vínculo primeiro (troca para o veículo alvo e segura 4 s).
n=0
for level in "repeatable read" "serializable"; do
  n=$((n + 1))
  target=${V[4]}; [ "$level" = serializable ] && target=${V[5]}
  eff="2026-0$((n + 2))-01"
  (
    run <<SQL > /dev/null 2>&1
begin;
$ACT_AS
select public.replace_vehicle_financing_links('$FIN', date '$eff', '[{"vehicle_id": "$target", "share_percent": 100}]');
select pg_sleep(4);
commit;
SQL
  ) &
  sleep 1
  out=$(run <<SQL 2>&1
begin isolation level $level;
select count(*) from public.vehicles;
update public.vehicles set deleted_at = now() where id = '$target';
commit;
SQL
  ); rc=$?
  wait
  linked=$(run -c "select count(*) from public.vehicle_financing_vehicles where vehicle_id = '$target' and end_date is null")
  if [ $rc -ne 0 ] && [ "$(state "$target")" = ativo ] && [ "$linked" = 1 ]; then
    ok "corrida em $level (vínculo primeiro): exclusão recusada, veículo ativo e vinculado"
  else
    ko "corrida em $level: rc=$rc estado=$(state "$target") vinculos=$linked :: $out"
  fi
done

exit $fail
