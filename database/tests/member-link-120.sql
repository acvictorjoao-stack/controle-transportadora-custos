-- FleetControl — teste comportamental da migration 120 (integridade do
-- vínculo entre usuário e empresa): regras R1–R4 e o que continua liberado.
-- Rodar SOMENTE em PostgreSQL local e isolado, com as migrations aplicadas,
-- como superusuário:
--   psql -v ON_ERROR_STOP=1 -f database/tests/member-link-120.sql
-- Tudo roda numa transação desfeita no fim; nenhum dado permanece.

begin;

create temp table _t (seq serial, name text not null, ok boolean not null, detail text);
grant all on _t to public;
grant all on sequence _t_seq_seq to public;

create function pg_temp.expect(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into pg_temp._t (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
$$;

create function pg_temp.expect_error(p_name text, p_sql text, p_errcode text default null, p_message text default null)
returns void language plpgsql as $$
begin
  begin
    execute p_sql;
    -- Desfaz o comando que deveria ter sido recusado, para não mudar o cenário.
    raise exception 'não falhou' using errcode = 'ZZ120';
  exception when others then
    perform pg_temp.expect(p_name,
      (p_errcode is null or sqlstate = p_errcode) and (p_message is null or sqlerrm like p_message),
      sqlstate || ': ' || sqlerrm);
  end;
end;
$$;

create function pg_temp.expect_ok(p_name text, p_sql text)
returns void language plpgsql as $$
begin
  begin
    execute p_sql;
    perform pg_temp.expect(p_name, true);
  exception when others then
    perform pg_temp.expect(p_name, false, sqlstate || ': ' || sqlerrm);
  end;
end;
$$;

create function pg_temp.act_as(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

create function pg_temp.act_as_owner() returns void language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
end;
$$;

create function pg_temp.role_id(p_company uuid, p_name text) returns uuid language sql as $$
  select id from public.roles where company_id = p_company and name = p_name and deleted_at is null;
$$;

-- Linhas alcançadas por um UPDATE/DELETE (a RLS filtra sem dar erro).
create function pg_temp.expect_rows(p_name text, p_sql text, p_rows bigint)
returns void language plpgsql as $$
declare
  v_rows bigint;
begin
  begin
    execute p_sql;
    get diagnostics v_rows = row_count;
    perform pg_temp.expect(p_name, v_rows = p_rows, 'linhas: ' || v_rows);
  exception when others then
    perform pg_temp.expect(p_name, false, sqlstate || ': ' || sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------------
-- Cenário
--   Empresa A: Super Admin (01), Administrador (02), só convida (03),
--              Consulta (04), vínculo excluído (05).
--   Empresa B: Administrador (06). A pessoa 07 administra A e B.
--   Sem empresa: 08. Portal Master: 09, atuando na A.
--   Empresa C: sem membros.
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_user_meta_data)
select ('e1200000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid,
       'u' || n || '@v120.test', jsonb_build_object('full_name', 'Pessoa ' || n)
from generate_series(1, 9) n;

create function pg_temp.u(n int) returns uuid language sql immutable as $$
  select ('e1200000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid;
$$;
create function pg_temp.co(p text) returns uuid language sql immutable as $$
  select ('e120c000-0000-4000-8000-00000000000' || p)::uuid;
$$;

insert into public.companies (id, legal_name, tax_id, slug, email, status) values
  (pg_temp.co('a'), 'Empresa 120 A', 'V120-A', 'v120-a', 'a@v120.test', 'active'),
  (pg_temp.co('b'), 'Empresa 120 B', 'V120-B', 'v120-b', 'b@v120.test', 'active'),
  (pg_temp.co('c'), 'Empresa 120 C', 'V120-C', 'v120-c', 'c@v120.test', 'active');

-- Perfil que só convida.
insert into public.roles (company_id, name) values (pg_temp.co('a'), 'So Convida 120');
insert into public.role_permissions (company_id, role_id, permission_id)
select pg_temp.co('a'), pg_temp.role_id(pg_temp.co('a'), 'So Convida 120'), id
from public.permissions where code in ('members:invite', 'members:read');

-- Sem usuário na sessão (servidor): cria todos os vínculos do cenário.
insert into public.company_members (company_id, profile_id, role_id, deleted_at) values
  (pg_temp.co('a'), pg_temp.u(1), pg_temp.role_id(pg_temp.co('a'), 'Super Admin'), null),
  (pg_temp.co('a'), pg_temp.u(2), pg_temp.role_id(pg_temp.co('a'), 'Administrador'), null),
  (pg_temp.co('a'), pg_temp.u(3), pg_temp.role_id(pg_temp.co('a'), 'So Convida 120'), null),
  (pg_temp.co('a'), pg_temp.u(4), pg_temp.role_id(pg_temp.co('a'), 'Consulta'), null),
  (pg_temp.co('a'), pg_temp.u(5), pg_temp.role_id(pg_temp.co('a'), 'Consulta'), now()),
  (pg_temp.co('b'), pg_temp.u(6), pg_temp.role_id(pg_temp.co('b'), 'Administrador'), null),
  (pg_temp.co('a'), pg_temp.u(7), pg_temp.role_id(pg_temp.co('a'), 'Administrador'), null),
  (pg_temp.co('b'), pg_temp.u(7), pg_temp.role_id(pg_temp.co('b'), 'Administrador'), null);
insert into public.portal_users (profile_id, role, active) values (pg_temp.u(9), 'OWNER', true);
insert into public.portal_acting_companies (profile_id, company_id) values (pg_temp.u(9), pg_temp.co('a'));

create function pg_temp.link_sql(p_company text, p_user int, p_role text) returns text language sql as $$
  select format('insert into public.company_members (company_id, profile_id, role_id) values (%L, %L, %L)',
    pg_temp.co(p_company), pg_temp.u(p_user), pg_temp.role_id(pg_temp.co(p_company), p_role));
$$;
create temp table _sql as select
  pg_temp.link_sql('a', 6, 'Consulta') as outra_empresa,
  pg_temp.link_sql('a', 8, 'Consulta') as sem_empresa,
  pg_temp.link_sql('a', 9, 'Consulta') as portal,
  pg_temp.link_sql('b', 8, 'Consulta') as na_b,
  pg_temp.link_sql('c', 8, 'Super Admin') as empresa_vazia;
grant select on _sql to public;
create temp table _antes as select id, email, full_name from public.profiles where id = pg_temp.u(4);

-- ---------------------------------------------------------------------------
-- 1. Sessões de empresa: vínculo novo (R1)
-- ---------------------------------------------------------------------------

create function pg_temp.test_insert(p_tag text, p_user int) returns void language plpgsql as $$
declare
  s record;
begin
  select * into s from pg_temp._sql;
  perform pg_temp.act_as(pg_temp.u(p_user));
  perform pg_temp.expect_error(p_tag || ' não vincula pessoa de outra empresa', s.outra_empresa, '42501');
  perform pg_temp.expect_error(p_tag || ' não vincula conta sem empresa', s.sem_empresa, '42501');
  perform pg_temp.expect_error(p_tag || ' não vincula conta do Portal Master', s.portal, '42501');
  perform pg_temp.act_as_owner();
end;
$$;

select pg_temp.test_insert('1.1 Super Admin', 1);
select pg_temp.test_insert('1.2 Administrador', 2);
select pg_temp.test_insert('1.3 Quem só convida', 3);
select pg_temp.test_insert('1.4 Consulta', 4);

select pg_temp.act_as(pg_temp.u(2));
select pg_temp.expect_error('1.5 upsert também é recusado',
  (select outra_empresa from _sql) || ' on conflict do nothing', '42501');
select pg_temp.expect_error('1.6 Administrador da A não vincula na B', (select na_b from _sql), '42501');
select pg_temp.act_as(pg_temp.u(8));
select pg_temp.expect_error('1.7 conta sem empresa não assume empresa vazia', (select empresa_vazia from _sql), '42501');

-- ---------------------------------------------------------------------------
-- 2. Sessões de empresa: vínculo existente (R2, R3)
-- ---------------------------------------------------------------------------

select pg_temp.act_as(pg_temp.u(2));
select pg_temp.expect_error('2.1 não troca a pessoa do vínculo',
  format('update public.company_members set profile_id = %L where company_id = %L and profile_id = %L',
    pg_temp.u(6), pg_temp.co('a'), pg_temp.u(4)), '42501');
select pg_temp.expect_error('2.2 não reativa vínculo excluído',
  format('update public.company_members set deleted_at = null where company_id = %L and profile_id = %L',
    pg_temp.co('a'), pg_temp.u(5)), '42501');
select pg_temp.act_as(pg_temp.u(7));
select pg_temp.expect_error('2.3 quem administra duas empresas não leva o vínculo de uma para a outra',
  format('update public.company_members set company_id = %L, role_id = %L where company_id = %L and profile_id = %L',
    pg_temp.co('b'), pg_temp.role_id(pg_temp.co('b'), 'Consulta'), pg_temp.co('a'), pg_temp.u(4)), '42501');
select pg_temp.act_as(pg_temp.u(1));
select pg_temp.expect_error('2.4 Super Admin também não troca a pessoa',
  format('update public.company_members set profile_id = %L where company_id = %L and profile_id = %L',
    pg_temp.u(8), pg_temp.co('a'), pg_temp.u(4)), '42501');

-- ---------------------------------------------------------------------------
-- 3. Cadastro de outra pessoa (R4)
-- ---------------------------------------------------------------------------

select pg_temp.expect_rows('3.1 Super Admin não altera o cadastro de outra pessoa',
  format('update public.profiles set full_name = ''X'', email = ''x@v120.test'' where id = %L', pg_temp.u(4)), 0);
select pg_temp.act_as(pg_temp.u(2));
select pg_temp.expect_rows('3.2 Administrador não altera o cadastro de outra pessoa',
  format('update public.profiles set full_name = ''X'', email = ''x@v120.test'' where id = %L', pg_temp.u(4)), 0);
select pg_temp.expect_rows('3.3 cada um altera o próprio cadastro',
  format('update public.profiles set preferences = ''{"a": 1}'' where id = %L', pg_temp.u(2)), 1);
select pg_temp.expect('3.4 continua vendo os colegas da empresa',
  (select count(*) = 1 from public.profiles where id = pg_temp.u(4)));
select pg_temp.expect('3.5 não vê pessoas só de outra empresa',
  (select count(*) = 0 from public.profiles where id = pg_temp.u(6)));
select pg_temp.act_as_owner();
select pg_temp.expect('3.6 cadastro da pessoa ficou igual',
  (select (p.email, p.full_name) = (a.email, a.full_name) from public.profiles p join _antes a using (id)));

-- ---------------------------------------------------------------------------
-- 4. O que continua funcionando
-- ---------------------------------------------------------------------------

select pg_temp.act_as(pg_temp.u(2));
select pg_temp.expect_rows('4.1 Administrador muda role e status',
  format('update public.company_members set role_id = %L, status = ''inactive'', updated_by = %L where company_id = %L and profile_id = %L',
    pg_temp.role_id(pg_temp.co('a'), 'Financeiro'), pg_temp.u(2), pg_temp.co('a'), pg_temp.u(4)), 1);
select pg_temp.expect_rows('4.2 Administrador exclui vínculo (deleted_at)',
  format('update public.company_members set deleted_at = now() where company_id = %L and profile_id = %L',
    pg_temp.co('a'), pg_temp.u(4)), 1);
select pg_temp.expect_rows('4.3 Administrador apaga vínculo comum',
  format('delete from public.company_members where company_id = %L and profile_id = %L',
    pg_temp.co('a'), pg_temp.u(5)), 1);
select pg_temp.expect_error('4.4 proteção de Super Admin continua (098)',
  format('update public.company_members set status = ''inactive'' where company_id = %L and profile_id = %L',
    pg_temp.co('a'), pg_temp.u(1)), '42501');

select pg_temp.act_as(pg_temp.u(9));
select pg_temp.expect_ok('4.5 Portal Master atuando vincula na empresa', (select sem_empresa from _sql));
select pg_temp.expect_error('4.6 Portal Master não vincula fora da empresa em que atua', (select na_b from _sql), '42501');
select pg_temp.expect_ok('4.7 criação de empresa grava o primeiro Super Admin',
  format('select public.complete_company_provisioning(%L, %L)', pg_temp.co('c'), pg_temp.u(6)));
select pg_temp.act_as_owner();
select pg_temp.expect('4.8 empresa nova tem um Super Admin ativo', public.count_active_super_admins(pg_temp.co('c')) = 1);

-- Servidor (service role), como a aplicação.
select set_config('request.jwt.claims', '{"role": "service_role"}', true);
set local role service_role;
select pg_temp.expect_ok('4.9 servidor cria vínculo', (select na_b from _sql));
select pg_temp.expect_rows('4.10 servidor altera o cadastro de um usuário',
  format('update public.profiles set full_name = ''Nome Novo'', email = ''novo@v120.test'' where id = %L', pg_temp.u(4)), 1);
reset role;
select pg_temp.act_as_owner();

-- ---------------------------------------------------------------------------
-- 5. Objetos
-- ---------------------------------------------------------------------------

select pg_temp.expect('5.1 função não é executável por sessões',
  not has_function_privilege('authenticated', to_regprocedure('public.protect_company_member_identity()'), 'execute')
  and not has_function_privilege('anon', to_regprocedure('public.protect_company_member_identity()'), 'execute'));
select pg_temp.expect('5.2 gatilho único e ligado',
  (select count(*) = 1 and bool_and(tgenabled = 'O') from pg_trigger
    where tgrelid = 'public.company_members'::regclass and tgname = 'company_members_protect_identity'));
select pg_temp.expect('5.3 única policy de alteração em profiles é a do próprio cadastro',
  (select array_agg(policyname::text) = array['profiles_update_own'] from pg_policies
    where schemaname = 'public' and tablename = 'profiles' and cmd = 'UPDATE'));

select case when ok then 'ok    ' else 'FALHOU' end || ' ' || name || case when ok then '' else ' — ' || coalesce(detail, '') end
from _t order by seq;
select 'RESULTADO: ' || count(*) filter (where ok) || ' de ' || count(*) from _t;

do $$
begin
  if exists (select 1 from pg_temp._t where not ok) then
    raise exception 'há testes com falha';
  end if;
end;
$$;

rollback;
