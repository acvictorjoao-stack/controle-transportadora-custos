-- FleetControl — 120: integridade do vínculo entre usuário e empresa
--
-- O vínculo (company_members) é criado pelo servidor ou pelo Portal Master.
-- Para sessões de empresa, o gatilho company_members_protect_identity garante:
--   R1  Vínculo novo não é criado pela sessão.
--   R2  Um vínculo não troca de pessoa (profile_id) nem de empresa (company_id).
--   R3  Um vínculo excluído (deleted_at) não é reativado.
-- E, em profiles:
--   R4  A sessão só altera o próprio cadastro. Os demais são alterados pelo
--       servidor, depois das checagens da aplicação.
--
-- Continuam liberados para a sessão, com as policies de sempre: mudar role e
-- status, excluir vínculo e editar o próprio cadastro. As proteções de Super
-- Admin (098, 099 e 100) não mudam.
-- auth.uid() nulo = servidor (service role), como nas migrations 098 a 100.
--
-- Pré-requisito: aplicação que grava o vínculo novo pelo servidor (PR #47).
-- Nenhum dado existente é alterado. Reaplicável.
-- Reversão: database/rollback/member-link-120.sql

create or replace function public.protect_company_member_identity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_portal_owner() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    raise exception 'O vínculo do usuário com a empresa só pode ser criado pelo sistema.'
      using errcode = '42501';
  end if;

  if new.profile_id is distinct from old.profile_id
    or new.company_id is distinct from old.company_id
  then
    raise exception 'O vínculo do usuário não pode mudar de pessoa nem de empresa.'
      using errcode = '42501';
  end if;

  if old.deleted_at is not null and new.deleted_at is null then
    raise exception 'Um vínculo excluído não pode ser reativado.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

comment on function public.protect_company_member_identity() is
  'Vínculo novo só pelo servidor ou Portal Master; pessoa, empresa e exclusão do vínculo são imutáveis para a sessão';

revoke all on function public.protect_company_member_identity()
  from public, anon, authenticated;

drop trigger if exists company_members_protect_identity on public.company_members;
create trigger company_members_protect_identity
  before insert or update on public.company_members
  for each row
  execute function public.protect_company_member_identity();

drop policy if exists profiles_update_authorized on public.profiles;
