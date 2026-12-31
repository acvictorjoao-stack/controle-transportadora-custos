-- FleetControl — reversão da migration 120 (integridade do vínculo de usuário)
-- Remove o gatilho e a função e recria a policy profiles_update_authorized
-- exatamente como na 012. Nenhum dado é alterado.
-- Executar também antes de voltar a aplicação para uma versão anterior ao
-- PR #47: ela cria o vínculo pela sessão do usuário.
-- Não altera o histórico em supabase_migrations.schema_migrations.

begin;

drop trigger if exists company_members_protect_identity on public.company_members;
drop function if exists public.protect_company_member_identity();

drop policy if exists profiles_update_authorized on public.profiles;
create policy profiles_update_authorized
  on public.profiles
  for update
  to authenticated
  using (
    exists (
      select 1
      from public.company_members cm
      where cm.profile_id = profiles.id
        and cm.deleted_at is null
        and (
          public.has_company_permission(cm.company_id, 'profiles:write')
          or public.is_company_super_admin(cm.company_id)
        )
    )
  )
  with check (
    exists (
      select 1
      from public.company_members cm
      where cm.profile_id = profiles.id
        and cm.deleted_at is null
        and (
          public.has_company_permission(cm.company_id, 'profiles:write')
          or public.is_company_super_admin(cm.company_id)
        )
    )
  );

commit;
