-- FleetControl — reversão da migration 115 (Financiamento de Veículos)
--
-- Remove somente os objetos criados pela 115. Nenhuma tabela, view ou função
-- existente antes dela é tocada.
--
-- Trava: aborta sem remover nada se houver qualquer contrato, parcela,
-- pagamento, histórico ou empresa habilitada. Com dados, a reversão
-- recomendada é só desligar o módulo (apagar as linhas de
-- company_enabled_modules) e manter as tabelas.
--
-- Ordem: primeiro reverter o aplicativo que usa o módulo; depois este script.
-- Rodar como dono do banco, numa transação (o script não abre a própria, para
-- permitir conferir antes do commit):
--   begin; \i database/rollback/financiamentos-115.sql  -- conferir --  commit;
-- Sem cascade: se algum objeto posterior depender destes, o drop falha e a
-- transação inteira é desfeita.

do $$
declare
  v_rows bigint;
begin
  select
    (select count(*) from public.vehicle_financings)
    + (select count(*) from public.vehicle_financing_vehicles)
    + (select count(*) from public.vehicle_financing_installments)
    + (select count(*) from public.vehicle_financing_payments)
    + (select count(*) from public.vehicle_financing_history)
    + (select count(*) from public.company_enabled_modules)
  into v_rows;

  if v_rows > 0 then
    raise exception 'Reversão da 115 interrompida: % linha(s) no módulo. Desligue o módulo em vez de remover as tabelas.', v_rows;
  end if;
end;
$$;

drop view if exists public.vehicle_financing_monthly_cost;
drop view if exists public.vehicle_financing_balances;
drop view if exists public.vehicle_financing_installment_status;

drop function if exists public.reverse_vehicle_financing_payment(uuid, text, text, date);
drop function if exists public.register_vehicle_financing_payment(uuid, date, numeric, text, numeric, jsonb, text, text, text);
drop function if exists public.cancel_vehicle_financing(uuid, text);
drop function if exists public.replace_vehicle_financing_links(uuid, date, jsonb);
drop function if exists public.cancel_vehicle_financing_installment(uuid, text);
drop function if exists public.set_vehicle_financing_installment_composition(uuid, numeric, numeric, numeric);
drop function if exists public.update_vehicle_financing_details(uuid, jsonb);
drop function if exists public.create_vehicle_financing(jsonb, jsonb, jsonb);

drop table if exists public.vehicle_financing_history;
drop table if exists public.vehicle_financing_payments;
drop table if exists public.vehicle_financing_installments;
drop table if exists public.vehicle_financing_vehicles;
drop table if exists public.vehicle_financings;

drop function if exists public.vehicle_financing_log_history();
drop function if exists public.vehicle_financing_recompute_installment();
drop function if exists public.vehicle_financing_payments_append_only();
drop function if exists public.vehicle_financing_guard_installment();
drop function if exists public.vehicle_financing_guard_link();
drop function if exists public.vehicle_financing_guard_contract();
drop function if exists public.vehicle_financing_validate_links();
drop function if exists public.vehicle_financing_check_parent_company();
drop function if exists public.vehicle_financing_allowed(uuid, text);

delete from public.role_permissions rp
using public.permissions p
where p.id = rp.permission_id
  and p.code like 'financiamentos:%';
delete from public.permissions where code like 'financiamentos:%';

drop function if exists public.company_module_enabled(uuid, text);
drop table if exists public.company_enabled_modules;
