# FleetControl — Autenticação

Documentação da infraestrutura de autenticação (Sprint 10 — Portal Master).

> Integração com Supabase Auth sobre a base SSR da Sprint 4. Nesta sprint não há cadastro de empresas, CRUDs ou RBAC completo.

---

## Visão Geral

| Aspecto | Decisão |
|---------|---------|
| Provedor | Supabase Auth (GoTrue) |
| Método | E-mail e senha |
| Sessão | Cookies HTTP via `@supabase/ssr` |
| Refresh | Middleware + `onAuthStateChange` no cliente |
| Cadastro público | **Desligado**: acesso só por provisionamento administrativo (ver abaixo) |

---

## Cadastro público

O FleetControl não tem auto-cadastro. Toda conta nasce por um destes dois caminhos, ambos via `auth.admin.createUser` com `service_role` (`features/master/provisioning/repositories/auth.repository.ts`):

- **Portal Master > Nova Empresa:** cria o administrador da empresa.
- **Usuários > Criar usuário:** cria membros da própria empresa e exige `members:invite` ou `members:write`.

O app não tem convite por e-mail: o "convite" é a criação com senha temporária.

### As camadas

| Camada | O que garante | Onde |
|---|---|---|
| Supabase Auth | `POST /auth/v1/signup`, link mágico ou OTP para e-mail novo e login anônimo respondem 422 `signup_disabled` | **Produção:** painel > Authentication > Sign In / Providers > "Allow new users to sign up" **desligado**. **Local:** `supabase/config.toml` (`enable_signup = false`) |
| Código | Nenhuma chamada a `signUp`, `signInWithOtp`, `signInWithOAuth`, `signInAnonymously`, `inviteUserByEmail` ou `generateLink`. Criação de conta só no repositório administrativo | `supabase/auth/__tests__/public-signup-disabled.test.ts` |
| Callback | `/auth/callback` só troca `token_hash` do tipo `recovery`; `signup`, `invite`, `magiclink` e `email` são recusados | `lib/auth/callback-otp.ts` |
| Login | Conta autenticada sem vínculo ativo com empresa ativa é desconectada no login (`checkTenantAccess`); RLS nega tudo a quem não é membro | `supabase/auth/actions.ts`, policies |

Desligar o cadastro no Supabase **não** afeta:
- login por senha;
- recuperação de senha (`/recover`);
- `admin.createUser`, `/invite` e `admin/generate_link`, que são rotas de `service_role` e não checam a opção (conferido no código do GoTrue v2.199.0).

### Conferência depois de mudar a produção

1. `GET /auth/v1/settings` com a chave publicável deve mostrar `"disable_signup": true`.
2. **Só depois do passo 1:** `POST /auth/v1/signup` com um e-mail inexistente deve responder 422 `signup_disabled` sem criar nada. Com a opção ainda ligada, esse POST **criaria** uma conta.
3. Login de um usuário existente, "Esqueci a senha" e "Criar usuário" continuam funcionando.

> Não use `supabase config push` com o `config.toml` deste repositório: ele levaria o `site_url` local para a produção.

---

## Fluxo de Login

```
Usuário → /login
    ↓
LoginForm (Client Component)
    ↓
useAuth().signIn({ email, password })
    ↓
supabase.auth.signInWithPassword()  [supabase/auth/client.ts]
    ↓
Cookies de sessão gravados pelo @supabase/ssr
    ↓
onAuthStateChange atualiza AuthContext
    ↓
redirect → returnTo ou /
```

### Componentes envolvidos

| Arquivo | Responsabilidade |
|---------|------------------|
| `app/(auth)/login/page.tsx` | Página de login |
| `components/auth/login-form.tsx` | Formulário com validação e erros |
| `components/auth/auth-card.tsx` | Card do Design System |
| `contexts/auth/auth-context.tsx` | Estado global de sessão |
| `supabase/auth/client.ts` | `signInWithPassword` no browser |

### Erros tratados

Mapeados em `lib/auth/auth-errors.ts`:

- E-mail ou senha inválidos
- Usuário inexistente
- Sessão expirada
- Erro de rede
- Erros genéricos do Supabase

Erros são logados via `logAuthError()` (integração com `ErrorBoundary` / `logError`).

---

## Fluxo de Logout

```
HeaderUserMenu → useAuth().signOut()
    ↓
supabase.auth.signOut()
    ↓
AuthContext limpa user/session
    ↓
router.push('/login') + router.refresh()
```

Alternativa server-side: `signOutAction()` em `supabase/auth/actions.ts`.

---

## Recuperação de Sessão

### No carregamento da página

1. `AuthProvider` chama `getClientSession()` ao montar.
2. Sessão é restaurada dos cookies (persistência entre recarregamentos).
3. `isLoading` controla estados de skeleton no Header.

### Refresh automático

| Camada | Mecanismo |
|--------|-----------|
| Middleware | `supabase.auth.getUser()` em toda requisição |
| Cliente | `onAuthStateChange` escuta `TOKEN_REFRESHED`, `SIGNED_IN`, `SIGNED_OUT` |

O middleware renova tokens expirados e sincroniza cookies antes da resposta.

---

## Middleware

**Arquivo:** `middleware.ts` → `supabase/middleware/session.ts`

### Regras

| Situação | Ação |
|----------|------|
| Visitante acessa rota protegida | `redirect('/login?returnTo=...')` |
| Autenticado acessa `/login` ou `/recuperar-senha` | `redirect('/')` ou `returnTo` seguro |
| Rotas públicas (`/api/health/*`) | Sem bloqueio |

### Rotas protegidas

Todas as rotas do Application Shell (`(dashboard)`): `/`, `/empresas`, `/financeiro`, etc.

Definidas por exclusão em `lib/auth/redirect.ts` (`isProtectedRoute`).

---

## Providers

```
AppProviders (providers/index.tsx)
├── ThemeProvider
├── LoadingProvider
├── AppAuthProvider          ← Sprint 10
│   └── AuthProvider         ← contexts/auth/auth-context.tsx
└── ErrorBoundary
```

### Hooks disponíveis

| Hook | Arquivo | Retorna |
|------|---------|---------|
| `useAuth()` | `contexts/auth/use-auth.ts` | user, session, signIn, signOut, isLoading |
| `useUser()` | `hooks/use-user.ts` | user, isLoading, isAuthenticated |
| `useSession()` | `hooks/use-session.ts` | session, refreshSession |

---

## Helpers Supabase

Reutilizam os clientes da Sprint 4 (`supabase/client`, `supabase/server`).

| Contexto | Arquivo | Funções principais |
|----------|---------|-------------------|
| Client Components | `supabase/auth/client.ts` | `signInWithPassword`, `signOutClient`, `getClientSession` |
| Server Components | `supabase/auth/server.ts` | `getServerUser`, `getServerSession` |
| Server Actions | `supabase/auth/actions.ts` | `signInAction`, `signOutAction` |
| Route Handlers | `supabase/auth/route-handler.ts` | `createRouteHandlerClient`, `getRouteHandlerUser` |

Barrel: `supabase/auth/index.ts`

---

## Guards

**Arquivo:** `lib/auth/guards.ts`

| Função | Uso |
|--------|-----|
| `requireAuth()` | Server Component / Action — redireciona se sem sessão |
| `redirectIfAuthenticated()` | Páginas de auth — redireciona se já logado |
| `assertAuthenticated()` | Lança `AuthError` para ErrorBoundary |
| `getAuthUser()` | Retorna usuário ou `null` no servidor |

### Protected Routes (cliente)

`components/auth/protected-route.tsx` — redireciona visitantes para login com `returnTo`.

---

## Portal Master — Placeholders

**Arquivo:** `lib/auth/permissions.ts`

Papéis preparados (sem regras de negócio):

| Constante | Label |
|-----------|-------|
| `OWNER` | Proprietário |
| `ADMIN` | Administrador |
| `MANAGER` | Gestor |
| `OPERATOR` | Operador |

`hasPortalPermission()` retorna `true` até RBAC ser implementado.

---

## Estrutura de Arquivos

```
contexts/auth/
├── auth-context.tsx
└── use-auth.ts

providers/
└── auth-provider.tsx

hooks/
├── use-user.ts
└── use-session.ts

lib/auth/
├── auth-errors.ts
├── guards.ts
├── permissions.ts
└── redirect.ts

supabase/auth/
├── client.ts
├── server.ts
├── actions.ts
├── route-handler.ts
└── index.ts

components/auth/
├── login-form.tsx
├── auth-card.tsx
├── auth-logo.tsx
└── protected-route.tsx

app/(auth)/login/page.tsx
```

---

## Próximas Sprints

- Página de recuperação de senha (`/recuperar-senha`)
- RBAC com papéis reais do banco (`roles`, `permissions`)
- Onboarding de empresa (Sprint Organização)
- Portal Master completo
