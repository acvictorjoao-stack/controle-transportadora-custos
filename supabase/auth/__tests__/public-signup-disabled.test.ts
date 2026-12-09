/**
 * A-02 (auditoria geral final): o FleetControl funciona só por provisionamento
 * administrativo. Estes testes travam, no repositório, as três camadas que a
 * aplicação controla:
 *   1. a configuração local do Supabase Auth com o auto-cadastro desligado;
 *   2. a ausência de qualquer caminho de cadastro público no código;
 *   3. o callback de autenticação aceitando só o fluxo de recuperação de senha.
 * A camada de produção (opção "Allow new users to sign up" no painel) é manual;
 * ver docs/authentication.md, "Cadastro público".
 */
import {readdirSync, readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {NextRequest} from 'next/server';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {
  createInMemorySupabase,
  type InMemoryDatabase,
} from '@/features/organization/__tests__/in-memory-supabase';
import {
  ALLOWED_CALLBACK_OTP_TYPES,
  resolveAllowedCallbackOtpType,
} from '@/lib/auth/callback-otp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// ---------------------------------------------------------------------------
// 1. Configuração local do Supabase Auth
// ---------------------------------------------------------------------------

function readTomlSection(toml: string, section: string): Record<string, string> {
  const lines = toml.split(/\r?\n/);
  const values: Record<string, string> = {};
  let inside = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('[')) {
      inside = line === `[${section}]`;
      continue;
    }
    if (!inside || !line || line.startsWith('#')) continue;
    const match = /^([A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(line);
    if (match) values[match[1]] = match[2].trim();
  }

  return values;
}

describe('A-02 — configuração local do Supabase Auth', () => {
  const toml = readFileSync(path.join(ROOT, 'supabase/config.toml'), 'utf8');

  it('desliga o auto-cadastro global', () => {
    expect(readTomlSection(toml, 'auth').enable_signup).toBe('false');
  });

  it('desliga o login anônimo', () => {
    expect(readTomlSection(toml, 'auth').enable_anonymous_sign_ins).toBe('false');
  });

  it('desliga o auto-cadastro por e-mail', () => {
    expect(readTomlSection(toml, 'auth.email').enable_signup).toBe('false');
  });
});

// ---------------------------------------------------------------------------
// 2. Nenhum caminho de cadastro público no código da aplicação
// ---------------------------------------------------------------------------

const SOURCE_DIRS = ['app', 'components', 'features', 'hooks', 'lib', 'supabase', 'constants'];
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs)$/;

function listSourceFiles(dir: string): string[] {
  const absolute = path.join(ROOT, dir);
  let entries: string[];
  try {
    entries = readdirSync(absolute);
  } catch {
    return [];
  }

  return entries.flatMap((entry) => {
    if (entry === 'node_modules' || entry === '__tests__' || entry.startsWith('.')) {
      return [];
    }
    const relative = path.join(dir, entry);
    const stats = statSync(path.join(ROOT, relative));
    if (stats.isDirectory()) return listSourceFiles(relative);
    if (!SOURCE_EXT.test(entry) || /\.test\.(ts|tsx)$/.test(entry)) return [];
    return [relative];
  });
}

/**
 * Chamadas que criam conta sem passar pelo provisionamento administrativo,
 * ou que contornariam a regra (convite e link gerado também criam usuário
 * mesmo com o cadastro desligado no GoTrue).
 */
const FORBIDDEN_AUTH_CALLS: Array<{label: string; pattern: RegExp}> = [
  {label: 'auth.signUp', pattern: /\.signUp\s*\(/},
  {label: 'auth.signInWithOtp', pattern: /\.signInWithOtp\s*\(/},
  {label: 'auth.signInWithOAuth', pattern: /\.signInWithOAuth\s*\(/},
  {label: 'auth.signInWithIdToken', pattern: /\.signInWithIdToken\s*\(/},
  {label: 'auth.signInAnonymously', pattern: /\.signInAnonymously\s*\(/},
  {label: 'auth.signInWithSSO', pattern: /\.signInWithSSO\s*\(/},
  {label: 'auth.admin.inviteUserByEmail', pattern: /\.inviteUserByEmail\s*\(/},
  {label: 'auth.admin.generateLink', pattern: /\.generateLink\s*\(/},
  {label: 'endpoint /auth/v1/signup', pattern: /\/auth\/v1\/(signup|otp|magiclink|invite)\b/},
];

describe('A-02 — código sem cadastro público', () => {
  const files = SOURCE_DIRS.flatMap(listSourceFiles);

  it('encontra os arquivos de código (sanidade da varredura)', () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files).toContain(path.join('supabase', 'auth', 'actions.ts'));
  });

  it('não chama nenhuma API de cadastro, convite ou link mágico', () => {
    const offenders = files.flatMap((file) => {
      const source = readFileSync(path.join(ROOT, file), 'utf8');
      return FORBIDDEN_AUTH_CALLS.filter(({pattern}) => pattern.test(source)).map(
        ({label}) => `${file}: ${label}`,
      );
    });

    expect(offenders).toEqual([]);
  });

  it('cria contas só pela API administrativa, em um único repositório', () => {
    const creators = files.filter((file) =>
      /\.auth\.admin\.createUser\s*\(/.test(readFileSync(path.join(ROOT, file), 'utf8')),
    );

    expect(creators).toEqual([
      path.join('features', 'master', 'provisioning', 'repositories', 'auth.repository.ts'),
    ]);
  });

  it('não tem página de cadastro', () => {
    const pages = listSourceFiles('app').filter((file) => /page\.tsx$/.test(file));
    const signupPages = pages.filter((file) =>
      /(sign-?up|cadastr(o|ar)-?(se)?|registr|criar-conta|convite|invite)/i.test(
        file.replace(/\\/g, '/').replace('app/(dashboard)/cadastros', ''),
      ),
    );

    expect(signupPages).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 3. Callback de autenticação: só recuperação de senha
// ---------------------------------------------------------------------------

describe('A-02 — tipos de OTP aceitos pelo callback', () => {
  it('aceita só recovery', () => {
    expect(ALLOWED_CALLBACK_OTP_TYPES).toEqual(['recovery']);
    expect(resolveAllowedCallbackOtpType('recovery')).toBe('recovery');
  });

  it.each(['signup', 'invite', 'magiclink', 'email', 'email_change', 'RECOVERY', '', null])(
    'recusa %s',
    (type) => {
      expect(resolveAllowedCallbackOtpType(type)).toBeNull();
    },
  );
});

const verifyOtp = vi.fn();
const exchangeCodeForSession = vi.fn();

vi.mock('@/supabase/auth/route-handler', () => ({
  createRouteHandlerClient: (_request: unknown, response: unknown) => ({
    supabase: {auth: {verifyOtp, exchangeCodeForSession}},
    response,
  }),
}));

vi.mock('@/lib/auth/auth-errors', () => ({
  logAuthError: vi.fn(),
}));

describe('A-02 — rota /auth/callback', () => {
  beforeEach(() => {
    verifyOtp.mockReset().mockResolvedValue({error: null});
    exchangeCodeForSession.mockReset().mockResolvedValue({error: null});
  });

  async function callback(query: string) {
    const {GET} = await import('@/app/auth/callback/route');
    const response = await GET(new NextRequest(`http://localhost:3000/auth/callback?${query}`));
    return new URL(response.headers.get('location') ?? '');
  }

  it.each(['signup', 'invite', 'magiclink', 'email'])(
    'token_hash do tipo %s não vira sessão',
    async (type) => {
      const location = await callback(`token_hash=abc&type=${type}`);

      expect(verifyOtp).not.toHaveBeenCalled();
      expect(location.pathname).toBe('/login');
    },
  );

  it('token_hash de recuperação vira sessão e leva à troca de senha', async () => {
    const location = await callback('token_hash=abc&type=recovery');

    expect(verifyOtp).toHaveBeenCalledWith({type: 'recovery', token_hash: 'abc'});
    expect(location.pathname).toBe('/atualizar-senha');
  });

  it('code PKCE da recuperação continua aceito', async () => {
    const location = await callback('code=xyz&next=%2Fatualizar-senha');

    expect(exchangeCodeForSession).toHaveBeenCalledWith('xyz');
    expect(location.pathname).toBe('/atualizar-senha');
  });

  it('next externo é ignorado', async () => {
    const location = await callback('code=xyz&next=%2F%2Fevil.example');

    expect(location.origin).toBe('http://localhost:3000');
    expect(location.pathname).toBe('/atualizar-senha');
  });
});

// ---------------------------------------------------------------------------
// 4. Defesa em profundidade: conta sem vínculo não entra em nenhuma empresa
// ---------------------------------------------------------------------------

describe('A-02 — conta autenticada sem vínculo de empresa', () => {
  async function access(db: InMemoryDatabase, userId: string) {
    const {checkTenantAccess} = await import('@/lib/auth/tenant-access');
    return checkTenantAccess(createInMemorySupabase(db, userId) as never);
  }

  const db: InMemoryDatabase = {
    tables: {
      companies: [
        {id: 'company-a', status: 'active', deleted_at: null},
        {id: 'company-b', status: 'active', deleted_at: null},
      ],
      company_members: [
        {
          company_id: 'company-a',
          profile_id: 'member-a',
          role_id: 'role-a',
          default_branch_id: null,
          status: 'active',
          deleted_at: null,
        },
      ],
      profiles: [
        {id: 'member-a', email: 'a@empresa-a.test'},
        {id: 'self-signup', email: 'estranho@externo.test'},
      ],
      portal_users: [],
    },
    rolePermissions: {},
  };

  it('nega acesso a quem não tem vínculo (o login encerra a sessão)', async () => {
    await expect(access(db, 'self-signup')).resolves.toMatchObject({
      valid: false,
      reason: 'no_membership',
    });
  });

  it('membro ativo continua entrando só na própria empresa', async () => {
    await expect(access(db, 'member-a')).resolves.toMatchObject({
      valid: true,
      companyId: 'company-a',
    });
  });
});
