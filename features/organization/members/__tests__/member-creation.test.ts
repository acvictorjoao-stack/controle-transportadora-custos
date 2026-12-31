import {beforeEach, describe, expect, it, vi} from 'vitest';

import {
  createInMemorySupabase,
  type InMemoryDatabase,
} from '@/features/organization/__tests__/in-memory-supabase';

import {SUPER_ADMIN_MANAGEMENT_DENIED} from '../business-roles';

type Client = ReturnType<typeof createInMemorySupabase>;

let client: Client;
let admin: Client;

vi.mock('@/supabase/server', () => ({createClient: async () => client}));
vi.mock('@/supabase/server/admin', () => ({createAdminClient: () => admin}));
vi.mock('next/cache', () => ({revalidatePath: vi.fn()}));

const {createCompanyMemberAction} = await import('../actions/member-actions');

const COMPANY_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMPANY_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROLE_SA = '11111111-1111-4111-8111-111111111111';
const ROLE_ADMIN = '22222222-2222-4222-8222-222222222222';
const ROLE_CONSULTA = '33333333-3333-4333-8333-333333333333';
const ROLE_INVITE = '55555555-5555-4555-8555-555555555555';
const ROLE_B = '66666666-6666-4666-8666-666666666666';

const NEW_USER = 'new-user';
const ACTING_OWNER = 'acting-owner';

let db: InMemoryDatabase;
let memberInsertError: {code: string; message: string} | null;

const createUser = vi.fn(async (input: {email: string}) => {
  db.tables.profiles.push({id: NEW_USER, email: input.email, full_name: 'Novo', phone: null});
  return {data: {user: {id: NEW_USER, email: input.email}}, error: null};
});
const deleteUser = vi.fn(async () => ({data: null, error: null}));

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

function member(profileId: string, roleId: string, status = 'active') {
  return {
    id: `member-${profileId}`,
    company_id: COMPANY_A,
    profile_id: profileId,
    role_id: roleId,
    status,
    deleted_at: null,
  };
}

/** Sessão que não grava vínculo novo: só o cliente do servidor pode inserir. */
function signInAs(userId: string | null) {
  const session = createInMemorySupabase(db, userId);
  client = {
    ...session,
    from(table: string) {
      const query = session.from(table);
      if (table === 'company_members') {
        query.insert = () => {
          throw new Error('a sessão não pode inserir vínculo');
        };
      }
      return query;
    },
  };

  const server = createInMemorySupabase(db, null);
  admin = {
    ...server,
    from(table: string) {
      const query = server.from(table);
      if (table === 'company_members' && memberInsertError) {
        query.insert = () =>
          Promise.resolve({data: null, error: memberInsertError, count: null}) as never;
      }
      return query;
    },
    auth: {...server.auth, admin: {createUser, deleteUser}},
  } as Client;
}

function form(changes: Record<string, unknown> = {}) {
  return {
    fullName: 'Pessoa Nova',
    email: 'nova@empresa.test',
    phone: '',
    roleId: ROLE_CONSULTA,
    status: 'active',
    ...changes,
  };
}

function newLinks() {
  return db.tables.company_members.filter((row) => row.profile_id === NEW_USER);
}

beforeEach(() => {
  createUser.mockClear();
  deleteUser.mockClear();
  memberInsertError = null;
  db = {
    tables: {
      roles: [
        role(ROLE_SA, COMPANY_A, 'Super Admin'),
        role(ROLE_ADMIN, COMPANY_A, 'Administrador'),
        role(ROLE_CONSULTA, COMPANY_A, 'Consulta'),
        role(ROLE_INVITE, COMPANY_A, 'Operacional'),
        role(ROLE_B, COMPANY_B, 'Consulta'),
      ],
      company_members: [
        member('admin-a', ROLE_ADMIN),
        member('invite-a', ROLE_INVITE),
        member('reader-a', ROLE_CONSULTA),
        member('inactive-a', ROLE_ADMIN, 'inactive'),
      ],
      profiles: [],
      portal_users: [],
    },
    rolePermissions: {
      [ROLE_ADMIN]: ['members:read', 'members:write', 'members:invite'],
      [ROLE_INVITE]: ['members:invite'],
      [ROLE_CONSULTA]: ['members:read'],
    },
  };
});

describe('criação de usuário pela empresa', () => {
  it.each(['admin-a', 'invite-a'])('%s cria o usuário na própria empresa', async (actor) => {
    signInAs(actor);

    const result = await createCompanyMemberAction(form());

    expect(result).toMatchObject({success: true, data: {email: 'nova@empresa.test'}});
    expect(newLinks()).toEqual([
      expect.objectContaining({
        company_id: COMPANY_A,
        role_id: ROLE_CONSULTA,
        status: 'active',
        created_by: actor,
        updated_by: actor,
      }),
    ]);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('recusa empresa enviada no formulário', async () => {
    signInAs('admin-a');

    expect((await createCompanyMemberAction(form({companyId: COMPANY_B}))).success).toBe(false);
    expect(createUser).not.toHaveBeenCalled();
    expect(newLinks()).toEqual([]);
  });

  it('Portal Master atuando cria o usuário na empresa em que atua', async () => {
    db.portalOwnerIds = [ACTING_OWNER];
    db.tables.portal_acting_companies = [{profile_id: ACTING_OWNER, company_id: COMPANY_A}];
    db.tables.companies = [
      {id: COMPANY_A, trade_name: 'A', legal_name: 'A', status: 'active', deleted_at: null},
    ];
    signInAs(ACTING_OWNER);

    expect((await createCompanyMemberAction(form())).success).toBe(true);
    expect(newLinks()).toEqual([expect.objectContaining({company_id: COMPANY_A})]);
  });

  it.each(['reader-a', 'inactive-a', 'sem-empresa', null])(
    'sem permissão (%s) não cria login nem vínculo',
    async (actor) => {
      signInAs(actor);

      expect((await createCompanyMemberAction(form())).success).toBe(false);
      expect(createUser).not.toHaveBeenCalled();
      expect(newLinks()).toEqual([]);
    },
  );

  it('recusa perfil de outra empresa e Super Admin antes de criar o login', async () => {
    signInAs('admin-a');

    const otherCompany = await createCompanyMemberAction(form({roleId: ROLE_B}));
    const superAdmin = await createCompanyMemberAction(form({roleId: ROLE_SA}));

    expect(otherCompany.success).toBe(false);
    expect(superAdmin).toEqual({success: false, error: SUPER_ADMIN_MANAGEMENT_DENIED});
    expect(createUser).not.toHaveBeenCalled();
    expect(newLinks()).toEqual([]);
  });

  it('remove o login criado quando o vínculo não é gravado', async () => {
    memberInsertError = {code: '23505', message: 'falha ao gravar'};
    signInAs('admin-a');

    expect((await createCompanyMemberAction(form())).success).toBe(false);
    expect(deleteUser).toHaveBeenCalledWith(NEW_USER);
    expect(newLinks()).toEqual([]);
  });
});
