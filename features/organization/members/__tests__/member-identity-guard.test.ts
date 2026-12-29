import {beforeEach, describe, expect, it, vi} from 'vitest';

import {
  createInMemorySupabase,
  type InMemoryDatabase,
} from '@/features/organization/__tests__/in-memory-supabase';

import {PORTAL_IDENTITY_DENIED, SHARED_IDENTITY_DENIED} from '../business-roles';

const updateUserById = vi.fn(async () => ({data: {user: {id: 'auth'}}, error: null}));

let client: ReturnType<typeof createInMemorySupabase>;
let admin: ReturnType<typeof createInMemorySupabase>;

vi.mock('@/supabase/server', () => ({createClient: async () => client}));
vi.mock('@/supabase/server/admin', () => ({createAdminClient: () => admin}));
vi.mock('next/cache', () => ({revalidatePath: vi.fn()}));

const {
  resetCompanyMemberPasswordAction,
  toggleCompanyMemberStatusAction,
  updateCompanyMemberAction,
} = await import('../actions/member-actions');

const COMPANY_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMPANY_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROLE_ADMIN = '22222222-2222-4222-8222-222222222222';
const ROLE_CONSULTA = '33333333-3333-4333-8333-333333333333';
const ROLE_OPERACIONAL = '44444444-4444-4444-8444-444444444444';
const ROLE_B = '66666666-6666-4666-8666-666666666666';

const ADMIN_A = 'admin-a';
const MASTER = 'master-owner';
const ACTING_OWNER = 'acting-owner';
const SHARED = 'profile-shared';
const COMMON = 'profile-common';

const EMAILS: Record<string, string> = {
  [ADMIN_A]: 'admin@empresa.test',
  [MASTER]: 'dono@portal.test',
  [SHARED]: 'pessoa@outra.test',
  [COMMON]: 'comum@empresa.test',
};

let db: InMemoryDatabase;

function role(id: string, companyId: string, name: string) {
  return {
    id,
    company_id: companyId,
    name,
    description: null,
    is_system: true,
    status: 'active',
    deleted_at: null,
  };
}

function member(
  id: string,
  companyId: string,
  profileId: string,
  roleId: string,
  roleName: string,
  extra: {status?: string; deleted_at?: string | null} = {},
) {
  return {
    id,
    company_id: companyId,
    profile_id: profileId,
    role_id: roleId,
    status: extra.status ?? 'active',
    deleted_at: extra.deleted_at ?? null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    roles: {id: roleId, name: roleName, is_system: true, status: 'active', deleted_at: null},
    profiles: {
      full_name: `Nome ${profileId}`,
      email: EMAILS[profileId],
      phone: null,
      last_login_at: null,
    },
  };
}

function form(profileId: string, changes: Record<string, string> = {}) {
  return {
    fullName: `Nome ${profileId}`,
    email: EMAILS[profileId],
    phone: '',
    roleId: ROLE_CONSULTA,
    status: 'active',
    ...changes,
  };
}

function rowOf(table: string, id: string) {
  return db.tables[table].find((row) => row.id === id)!;
}

function signInAs(userId: string) {
  client = createInMemorySupabase(db, userId);
  const base = createInMemorySupabase(db, null);
  admin = {...base, auth: {...base.auth, admin: {updateUserById}}} as typeof base;
}

function setSharedLinkInCompanyB(extra: {status?: string; deleted_at?: string | null}) {
  db.tables.company_members = db.tables.company_members.filter(
    (row) => row.id !== 'shared-b',
  );
  db.tables.company_members.push(
    member('shared-b', COMPANY_B, SHARED, ROLE_B, 'Consulta', extra),
  );
}

beforeEach(() => {
  updateUserById.mockClear();
  db = {
    tables: {
      roles: [
        role(ROLE_ADMIN, COMPANY_A, 'Administrador'),
        role(ROLE_CONSULTA, COMPANY_A, 'Consulta'),
        role(ROLE_OPERACIONAL, COMPANY_A, 'Operacional'),
        role(ROLE_B, COMPANY_B, 'Consulta'),
      ],
      // master-a e shared-a: pessoas cujo login não pertence só à empresa A.
      company_members: [
        member('admin-a', COMPANY_A, ADMIN_A, ROLE_ADMIN, 'Administrador'),
        member('master-a', COMPANY_A, MASTER, ROLE_CONSULTA, 'Consulta'),
        member('shared-a', COMPANY_A, SHARED, ROLE_CONSULTA, 'Consulta'),
        member('shared-b', COMPANY_B, SHARED, ROLE_B, 'Consulta'),
        member('common-a', COMPANY_A, COMMON, ROLE_CONSULTA, 'Consulta'),
      ],
      profiles: Object.entries(EMAILS).map(([id, email]) => ({
        id,
        email,
        full_name: `Nome ${id}`,
        phone: null,
        deleted_at: null,
      })),
      portal_users: [{id: 'portal-1', profile_id: MASTER, active: true}],
    },
    rolePermissions: {
      [ROLE_ADMIN]: ['members:read', 'members:write', 'members:invite'],
    },
  };
  signInAs(ADMIN_A);
});

const targets = [
  {who: 'operador do Portal Master', id: 'master-a', profile: MASTER, error: PORTAL_IDENTITY_DENIED},
  {who: 'usuário de outra empresa', id: 'shared-a', profile: SHARED, error: SHARED_IDENTITY_DENIED},
];

describe.each(targets)('login de $who vinculado à empresa', ({id, profile, error}) => {
  it.each([
    ['e-mail', {email: 'atacante@empresa.test'}],
    ['nome', {fullName: 'Outro Nome'}],
    ['telefone', {phone: '11999990000'}],
  ])('recusa alterar %s sem gravar nada', async (_field, changes) => {
    const result = await updateCompanyMemberAction(
      id,
      form(profile, {...changes, roleId: ROLE_OPERACIONAL}),
    );

    expect(result).toEqual({success: false, error});
    expect(updateUserById).not.toHaveBeenCalled();
    expect(rowOf('profiles', profile)).toMatchObject({
      email: EMAILS[profile],
      full_name: `Nome ${profile}`,
      phone: null,
    });
    expect(rowOf('company_members', id).role_id).toBe(ROLE_CONSULTA);
  });

  it('recusa redefinir a senha', async () => {
    expect(await resetCompanyMemberPasswordAction(id)).toEqual({success: false, error});
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it('ainda permite trocar o perfil e desativar o vínculo nesta empresa', async () => {
    const updated = await updateCompanyMemberAction(
      id,
      form(profile, {roleId: ROLE_OPERACIONAL}),
    );
    const disabled = await toggleCompanyMemberStatusAction(id, 'inactive');

    expect(updated.success).toBe(true);
    expect(disabled.success).toBe(true);
    expect(rowOf('company_members', id)).toMatchObject({
      role_id: ROLE_OPERACIONAL,
      status: 'inactive',
    });
    expect(updateUserById).not.toHaveBeenCalled();
  });
});

describe('alcance da trava', () => {
  it('operador desativado do Portal Master continua protegido', async () => {
    db.tables.portal_users[0].active = false;

    expect(await resetCompanyMemberPasswordAction('master-a')).toEqual({
      success: false,
      error: PORTAL_IDENTITY_DENIED,
    });
  });

  it('vínculo inativo em outra empresa também protege', async () => {
    setSharedLinkInCompanyB({status: 'inactive'});

    expect(await resetCompanyMemberPasswordAction('shared-a')).toEqual({
      success: false,
      error: SHARED_IDENTITY_DENIED,
    });
  });

  it('vínculo já excluído em outra empresa não impede a gestão', async () => {
    setSharedLinkInCompanyB({deleted_at: '2026-02-01T00:00:00.000Z'});

    expect((await resetCompanyMemberPasswordAction('shared-a')).success).toBe(true);
  });

  it('usuário só desta empresa segue editável por completo', async () => {
    const updated = await updateCompanyMemberAction(
      'common-a',
      form(COMMON, {email: 'novo@empresa.test', fullName: 'Nome Novo'}),
    );

    expect(updated.success).toBe(true);
    expect(rowOf('profiles', COMMON)).toMatchObject({
      email: 'novo@empresa.test',
      full_name: 'Nome Novo',
    });
    expect(updateUserById).toHaveBeenCalledWith(COMMON, {email: 'novo@empresa.test'});
  });

  it('Portal Master atuando altera quem tem duas empresas, mas não outro operador', async () => {
    db.portalOwnerIds = [ACTING_OWNER];
    db.tables.portal_acting_companies = [
      {profile_id: ACTING_OWNER, company_id: COMPANY_A},
    ];
    db.tables.companies = [
      {id: COMPANY_A, trade_name: 'A', legal_name: 'A', status: 'active', deleted_at: null},
    ];
    signInAs(ACTING_OWNER);

    expect((await resetCompanyMemberPasswordAction('shared-a')).success).toBe(true);
    expect(await resetCompanyMemberPasswordAction('master-a')).toEqual({
      success: false,
      error: PORTAL_IDENTITY_DENIED,
    });
  });
});
