'use server';

import {revalidatePath} from 'next/cache';

import {ROUTES} from '@/constants/routes/paths';
import type {ActionResult} from '@/features/organization/shared/action-result';
import {
  createAdminAuthUser,
  deleteAuthUser,
  resetAdminPassword,
  waitForProfile,
} from '@/features/master/provisioning/repositories/auth.repository';
import {generateTemporaryPassword} from '@/features/master/provisioning/services/password';
import {
  assertCompanyPermission,
  COMPANY_ACCESS_DENIED,
  getCompanyAccessContext,
  getCurrentCompanyId,
  getServerSupabaseClient,
} from '@/lib/auth/company';
import {isPortalOwner} from '@/lib/auth/portal';
import {zodFieldErrors} from '@/lib/validators/zod-field-errors';
import {createAdminClient} from '@/supabase/server/admin';

import {
  getLastSuperAdminBlockMessage,
  isBusinessRoleName,
  isSuperAdminRoleName,
  PORTAL_IDENTITY_DENIED,
  SHARED_IDENTITY_DENIED,
  SUPER_ADMIN_MANAGEMENT_DENIED,
} from '../business-roles';
import {
  findActiveMembershipByEmail,
  getCompanyMemberById,
  getCompanyRoleById,
  listCompanyRoles,
} from '../queries';
import type {CompanyMemberListItem, CompanyRoleOption, MemberStatus} from '../types';
import {createMemberSchema, updateMemberSchema} from '../validation';

export interface MemberCredentials {
  email: string;
  temporaryPassword: string;
}

type MemberPermission = 'members:read' | 'members:write' | 'members:invite';

/** Create / edit / toggle / reset of ordinary members — invite or write. */
const MANAGE_MEMBER_PERMISSIONS: MemberPermission[] = [
  'members:invite',
  'members:write',
];

type MemberAccess = {companyId: string; profileId: string; isMasterActing: boolean};

function revalidateMembersPath() {
  revalidatePath(ROUTES.usuarios);
}

/**
 * Resolve company context ONLY from the authenticated session.
 * Never accepts company_id from the client.
 * Master acting context is allowed without company_members.
 */
async function resolveMemberAccess(
  permission: MemberPermission | MemberPermission[],
): Promise<ActionResult<MemberAccess>> {
  const supabase = await getServerSupabaseClient();
  const companyId = await getCurrentCompanyId(supabase);

  if (!companyId) {
    return {success: false, error: 'Empresa não encontrada.'};
  }

  const access = await getCompanyAccessContext(supabase, companyId);
  if (!access || access.companyId !== companyId) {
    return {success: false, error: COMPANY_ACCESS_DENIED};
  }

  if (access.isMasterActing) {
    if (!(await isPortalOwner(supabase))) {
      return {success: false, error: COMPANY_ACCESS_DENIED};
    }
    return {
      success: true,
      data: {companyId, profileId: access.profileId, isMasterActing: true},
    };
  }

  const permissions = Array.isArray(permission) ? permission : [permission];
  let allowed = false;
  for (const code of permissions) {
    if (await assertCompanyPermission(supabase, companyId, code)) {
      allowed = true;
      break;
    }
  }

  if (!allowed) {
    return {success: false, error: COMPANY_ACCESS_DENIED};
  }

  return {
    success: true,
    data: {companyId, profileId: access.profileId, isMasterActing: false},
  };
}

/**
 * members:invite / members:write administram membros comuns.
 * Super Admin só é criado ou alterado por outro Super Admin ou pelo Portal Master.
 */
async function assertCanManageSuperAdmin(
  access: MemberAccess,
  roleNames: string[],
): Promise<ActionResult<null>> {
  if (!roleNames.some((name) => isSuperAdminRoleName(name))) {
    return {success: true, data: null};
  }

  if (access.isMasterActing) {
    return {success: true, data: null};
  }

  const supabase = await getServerSupabaseClient();
  const {data, error} = await supabase.rpc('is_company_super_admin', {
    p_company_id: access.companyId,
  });

  if (!error && data) {
    return {success: true, data: null};
  }

  return {success: false, error: SUPER_ADMIN_MANAGEMENT_DENIED};
}

function mapAuthCreateError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('already') || lower.includes('já existe')) {
    return 'Já existe um usuário com este e-mail.';
  }
  return message;
}

async function isPortalMasterProfile(profileId: string): Promise<boolean> {
  const admin = createAdminClient();
  const {data, error} = await admin
    .from('portal_users')
    .select('id')
    .eq('profile_id', profileId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return Boolean(data);
}

/** Vínculo inativo também conta: a pessoa segue pertencendo àquela empresa. */
async function belongsToAnotherCompany(
  profileId: string,
  companyId: string,
): Promise<boolean> {
  const admin = createAdminClient();
  const {data, error} = await admin
    .from('company_members')
    .select('company_id')
    .eq('profile_id', profileId)
    .is('deleted_at', null);

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []).some((row) => row.company_id !== companyId);
}

/**
 * Motivo para a empresa não alterar o login (profiles + auth.users) do perfil,
 * ou null quando pode. Usa o service role porque a sessão da empresa não
 * enxerga portal_users nem os vínculos de outras empresas.
 */
async function getIdentityBlockMessage(
  access: MemberAccess,
  profileId: string,
): Promise<string | null> {
  if (await isPortalMasterProfile(profileId)) {
    return PORTAL_IDENTITY_DENIED;
  }

  if (
    !access.isMasterActing &&
    (await belongsToAnotherCompany(profileId, access.companyId))
  ) {
    return SHARED_IDENTITY_DENIED;
  }

  return null;
}

async function countActiveSuperAdmins(companyId: string): Promise<number> {
  const supabase = await getServerSupabaseClient();

  const {data, error} = await supabase
    .from('company_members')
    .select('id, roles!inner(name, is_system, status, deleted_at)')
    .eq('company_id', companyId)
    .eq('status', 'active')
    .is('deleted_at', null)
    .eq('roles.name', 'Super Admin')
    .eq('roles.is_system', true)
    .eq('roles.status', 'active')
    .is('roles.deleted_at', null);

  if (error) {
    throw new Error(error.message);
  }

  return data?.length ?? 0;
}

function assertAssignableBusinessRole(
  role: CompanyRoleOption | null,
): ActionResult<CompanyRoleOption> {
  if (!role) {
    return {success: false, error: 'Perfil (role) inválido para esta empresa.'};
  }
  if (!isBusinessRoleName(role.name)) {
    return {
      success: false,
      error: 'Perfil (role) inválido. Selecione um dos perfis de negócio disponíveis.',
    };
  }
  return {success: true, data: role};
}

async function assertLastSuperAdminSafe(input: {
  companyId: string;
  existing: CompanyMemberListItem;
  nextRoleName: string;
  nextStatus: MemberStatus;
}): Promise<ActionResult<null>> {
  const willDeactivate =
    input.existing.status === 'active' && input.nextStatus === 'inactive';
  const willDemote =
    isSuperAdminRoleName(input.existing.roleName) &&
    !isSuperAdminRoleName(input.nextRoleName);

  const blockMessage = getLastSuperAdminBlockMessage({
    targetIsActiveSuperAdmin:
      input.existing.status === 'active' && isSuperAdminRoleName(input.existing.roleName),
    activeSuperAdminCount: await countActiveSuperAdmins(input.companyId),
    willDeactivate,
    willDemote,
  });

  if (blockMessage) {
    return {success: false, error: blockMessage};
  }

  return {success: true, data: null};
}

export async function listCompanyRolesAction(): Promise<
  ActionResult<CompanyRoleOption[]>
> {
  const resolved = await resolveMemberAccess([
    'members:read',
    ...MANAGE_MEMBER_PERMISSIONS,
  ]);
  if (!resolved.success) return resolved;

  try {
    const supabase = await getServerSupabaseClient();
    const roles = await listCompanyRoles(supabase, resolved.data.companyId);
    return {success: true, data: roles};
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Erro ao carregar perfis.',
    };
  }
}

export async function createCompanyMemberAction(
  input: unknown,
): Promise<ActionResult<MemberCredentials>> {
  const resolved = await resolveMemberAccess(MANAGE_MEMBER_PERMISSIONS);
  if (!resolved.success) return resolved;

  const parsed = createMemberSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: 'Verifique os campos do formulário.',
      fieldErrors: zodFieldErrors(parsed.error.issues),
    };
  }

  const {fullName, email, phone, roleId, status} = parsed.data;
  const access = resolved.data;
  const {companyId, profileId: actorProfileId} = access;

  try {
    const supabase = await getServerSupabaseClient();
    const roleResult = assertAssignableBusinessRole(
      await getCompanyRoleById(supabase, companyId, roleId),
    );
    if (!roleResult.success) return roleResult;

    const superAdminGuard = await assertCanManageSuperAdmin(access, [roleResult.data.name]);
    if (!superAdminGuard.success) return superAdminGuard;

    const existingMember = await findActiveMembershipByEmail(companyId, email);
    if (existingMember) {
      return {
        success: false,
        error: 'Este e-mail já está vinculado a um usuário desta empresa.',
        fieldErrors: {email: 'E-mail já cadastrado nesta empresa.'},
      };
    }

    const temporaryPassword = generateTemporaryPassword();
    let authUserId: string | undefined;

    try {
      const authUser = await createAdminAuthUser({
        email,
        password: temporaryPassword,
        fullName,
      });
      authUserId = authUser.id;

      await waitForProfile(authUser.id);

      const admin = createAdminClient();
      const {error: profileError} = await admin
        .from('profiles')
        .update({
          phone,
          full_name: fullName.trim(),
        })
        .eq('id', authUser.id);

      if (profileError) {
        throw new Error(profileError.message);
      }

      const nowIso = new Date().toISOString();
      // Gravado pelo servidor: permissão, role e Super Admin já conferidos acima.
      // company_id always from session — never from client payload.
      const {error: memberError} = await admin.from('company_members').insert({
        company_id: companyId,
        profile_id: authUser.id,
        role_id: roleId,
        status,
        invited_at: nowIso,
        accepted_at: nowIso,
        created_by: actorProfileId,
        updated_by: actorProfileId,
      });

      if (memberError) {
        throw new Error(memberError.message);
      }

      revalidateMembersPath();
      return {
        success: true,
        data: {email: authUser.email, temporaryPassword},
      };
    } catch (error) {
      if (authUserId) {
        try {
          await deleteAuthUser(authUserId);
        } catch {
          // Best-effort rollback; surface original error below.
        }
      }
      throw error;
    }
  } catch (error) {
    const message =
      error instanceof Error ? mapAuthCreateError(error.message) : 'Erro ao criar usuário.';
    return {success: false, error: message};
  }
}

export async function updateCompanyMemberAction(
  memberId: string,
  input: unknown,
): Promise<ActionResult<CompanyMemberListItem>> {
  const resolved = await resolveMemberAccess(MANAGE_MEMBER_PERMISSIONS);
  if (!resolved.success) return resolved;

  const parsed = updateMemberSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: 'Verifique os campos do formulário.',
      fieldErrors: zodFieldErrors(parsed.error.issues),
    };
  }

  const access = resolved.data;
  const {companyId, profileId: actorProfileId} = access;

  try {
    const existing = await getCompanyMemberById(companyId, memberId);
    if (!existing) {
      return {success: false, error: 'Usuário não encontrado nesta empresa.'};
    }

    if (existing.profileId === actorProfileId && parsed.data.status === 'inactive') {
      return {
        success: false,
        error: 'Você não pode desativar o próprio usuário.',
      };
    }

    const supabase = await getServerSupabaseClient();
    const roleResult = assertAssignableBusinessRole(
      await getCompanyRoleById(supabase, companyId, parsed.data.roleId),
    );
    if (!roleResult.success) return roleResult;

    const superAdminGuard = await assertCanManageSuperAdmin(access, [
      existing.roleName,
      roleResult.data.name,
    ]);
    if (!superAdminGuard.success) return superAdminGuard;

    const lastSuperAdminGuard = await assertLastSuperAdminSafe({
      companyId,
      existing,
      nextRoleName: roleResult.data.name,
      nextStatus: parsed.data.status,
    });
    if (!lastSuperAdminGuard.success) return lastSuperAdminGuard;

    const emailChanged =
      parsed.data.email.toLowerCase() !== existing.email.toLowerCase();
    const identityBlock = await getIdentityBlockMessage(access, existing.profileId);
    if (
      identityBlock &&
      (emailChanged ||
        parsed.data.fullName !== existing.fullName.trim() ||
        (parsed.data.phone ?? '') !== (existing.phone ?? '').trim())
    ) {
      return {success: false, error: identityBlock};
    }

    if (emailChanged) {
      const duplicate = await findActiveMembershipByEmail(companyId, parsed.data.email);
      if (duplicate && duplicate.id !== existing.id) {
        return {
          success: false,
          error: 'Este e-mail já está vinculado a outro usuário desta empresa.',
          fieldErrors: {email: 'E-mail já cadastrado nesta empresa.'},
        };
      }
    }

    // Login de fora da empresa: só o vínculo (perfil e status) é gravado abaixo.
    if (!identityBlock) {
      const admin = createAdminClient();

      const {error: profileError} = await admin
        .from('profiles')
        .update({
          full_name: parsed.data.fullName.trim(),
          email: parsed.data.email.trim(),
          phone: parsed.data.phone,
        })
        .eq('id', existing.profileId);

      if (profileError) {
        throw new Error(profileError.message);
      }

      if (emailChanged) {
        const {error: authError} = await admin.auth.admin.updateUserById(
          existing.profileId,
          {email: parsed.data.email.trim()},
        );
        if (authError) {
          throw new Error(mapAuthCreateError(authError.message));
        }
      }
    }

    const {error: memberError} = await supabase
      .from('company_members')
      .update({
        role_id: parsed.data.roleId,
        status: parsed.data.status,
        updated_by: actorProfileId,
      })
      .eq('id', memberId)
      .eq('company_id', companyId)
      .is('deleted_at', null);

    if (memberError) {
      throw new Error(memberError.message);
    }

    const updated = await getCompanyMemberById(companyId, memberId);
    if (!updated) {
      throw new Error('Usuário atualizado, mas não foi possível recarregar os dados.');
    }

    revalidateMembersPath();
    return {success: true, data: updated};
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Erro ao atualizar usuário.',
    };
  }
}

export async function toggleCompanyMemberStatusAction(
  memberId: string,
  status: MemberStatus,
): Promise<ActionResult<CompanyMemberListItem>> {
  const resolved = await resolveMemberAccess(MANAGE_MEMBER_PERMISSIONS);
  if (!resolved.success) return resolved;

  const access = resolved.data;
  const {companyId, profileId: actorProfileId} = access;

  try {
    const existing = await getCompanyMemberById(companyId, memberId);
    if (!existing) {
      return {success: false, error: 'Usuário não encontrado nesta empresa.'};
    }

    if (existing.profileId === actorProfileId && status === 'inactive') {
      return {
        success: false,
        error: 'Você não pode desativar o próprio usuário.',
      };
    }

    const superAdminGuard = await assertCanManageSuperAdmin(access, [existing.roleName]);
    if (!superAdminGuard.success) return superAdminGuard;

    const lastSuperAdminGuard = await assertLastSuperAdminSafe({
      companyId,
      existing,
      nextRoleName: existing.roleName,
      nextStatus: status,
    });
    if (!lastSuperAdminGuard.success) return lastSuperAdminGuard;

    const supabase = await getServerSupabaseClient();
    const {error} = await supabase
      .from('company_members')
      .update({
        status,
        updated_by: actorProfileId,
      })
      .eq('id', memberId)
      .eq('company_id', companyId)
      .is('deleted_at', null);

    if (error) {
      throw new Error(error.message);
    }

    const updated = await getCompanyMemberById(companyId, memberId);
    if (!updated) {
      throw new Error('Status alterado, mas não foi possível recarregar os dados.');
    }

    revalidateMembersPath();
    return {success: true, data: updated};
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Erro ao alterar status do usuário.',
    };
  }
}

export async function resetCompanyMemberPasswordAction(
  memberId: string,
): Promise<ActionResult<MemberCredentials>> {
  const resolved = await resolveMemberAccess(MANAGE_MEMBER_PERMISSIONS);
  if (!resolved.success) return resolved;

  const access = resolved.data;
  const {companyId, profileId: actorProfileId} = access;

  try {
    const existing = await getCompanyMemberById(companyId, memberId);
    if (!existing) {
      return {success: false, error: 'Usuário não encontrado nesta empresa.'};
    }

    if (existing.profileId === actorProfileId) {
      return {
        success: false,
        error:
          'Use a recuperação de senha do login para alterar a sua própria senha.',
      };
    }

    const superAdminGuard = await assertCanManageSuperAdmin(access, [existing.roleName]);
    if (!superAdminGuard.success) return superAdminGuard;

    // Never reset Portal Master or other companies' credentials through this UI.
    const identityBlock = await getIdentityBlockMessage(access, existing.profileId);
    if (identityBlock) {
      return {success: false, error: identityBlock};
    }

    const temporaryPassword = generateTemporaryPassword();
    await resetAdminPassword(existing.profileId, temporaryPassword);

    const supabase = await getServerSupabaseClient();
    await supabase
      .from('company_members')
      .update({updated_by: actorProfileId})
      .eq('id', memberId)
      .eq('company_id', companyId)
      .is('deleted_at', null);

    revalidateMembersPath();
    return {
      success: true,
      data: {email: existing.email, temporaryPassword},
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Erro ao redefinir senha.',
    };
  }
}

export async function fetchCompanyMemberByIdAction(
  memberId: string,
): Promise<CompanyMemberListItem | null> {
  const resolved = await resolveMemberAccess('members:read');
  if (!resolved.success) return null;

  try {
    return await getCompanyMemberById(resolved.data.companyId, memberId);
  } catch {
    return null;
  }
}
