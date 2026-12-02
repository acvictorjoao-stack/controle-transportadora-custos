import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';

import {describe, expect, it, vi} from 'vitest';

import {navigationGroups} from '@/config/navigation';
import {filterNavByPermissions} from '@/lib/navigation/filter-nav';
import {hasPermission} from '@/lib/navigation/has-permission';

import {VEHICLE_FINANCING_NAV_MODULE_MARKER} from '../constants';

const visibleIds = (permissions: string[]) =>
  filterNavByPermissions(navigationGroups, permissions).flatMap((group) => group.items.map((item) => item.id));

describe('menu: item Financiamentos só em empresa habilitada E com permissão (decisão 8)', () => {
  it('permissão sem empresa habilitada não basta — nem para o curinga do Portal Master', () => {
    expect(hasPermission('financiamentos:read', ['financiamentos:read', 'financeiro:read'])).toBe(false);
    expect(hasPermission('financiamentos:read', ['*'])).toBe(false);
    expect(visibleIds(['financiamentos:read', 'financeiro:read'])).not.toContain('financiamentos');
    expect(visibleIds(['*'])).not.toContain('financiamentos');
  });

  it('empresa habilitada sem a permissão: não aparece', () => {
    expect(visibleIds(['financeiro:read', VEHICLE_FINANCING_NAV_MODULE_MARKER])).not.toContain('financiamentos');
  });

  it('empresa habilitada com a permissão: aparece no grupo Financeiro', () => {
    const groups = filterNavByPermissions(navigationGroups, ['financeiro:read', 'financiamentos:read', VEHICLE_FINANCING_NAV_MODULE_MARKER]);
    expect(groups.find((g) => g.id === 'financeiro')?.items.map((i) => i.id)).toContain('financiamentos');
    expect(visibleIds(['*', VEHICLE_FINANCING_NAV_MODULE_MARKER])).toContain('financiamentos');
  });

  it('os demais itens do menu não mudam', () => {
    const before = ['contas-a-pagar', 'contas-a-receber', 'fluxo-de-caixa', 'conciliacao-financeira', 'despesas-de-pessoal', 'dashboard-dre'];
    const perms = ['financeiro:read', 'financeiro_pagar:read', 'financeiro_receber:read', 'financeiro_fluxo:read', 'dashboard:read'];
    expect(visibleIds(perms)).toEqual(expect.arrayContaining(before));
    expect(visibleIds(perms)).toEqual(visibleIds([...perms, 'financiamentos:read']));
    expect(hasPermission('financeiro:read', ['*'])).toBe(true);
  });
});

describe('rotas: trava de habilitação e permissão no servidor', () => {
  it('sem sessão → login; não habilitado → "módulo não disponível"; sem leitura → dashboard', async () => {
    vi.resetModules();
    const redirect = vi.fn((url: string) => {
      throw new Error(`REDIRECT ${url}`);
    });
    const state = {value: null as unknown};
    vi.doMock('next/navigation', () => ({redirect}));
    vi.doMock('../server/access', () => ({getFinancingAccess: async () => state.value}));
    const {requireFinancingPage} = await import('../server/page-guard');

    state.value = null;
    await expect(requireFinancingPage()).rejects.toThrow('REDIRECT /login');

    state.value = {moduleEnabled: false, can: {read: false}};
    await expect(requireFinancingPage()).resolves.toEqual({kind: 'unavailable'});

    state.value = {moduleEnabled: true, can: {read: false}};
    await expect(requireFinancingPage()).rejects.toThrow(/REDIRECT \/dashboard/);

    state.value = {moduleEnabled: true, can: {read: true}};
    await expect(requireFinancingPage()).resolves.toMatchObject({kind: 'ok'});
    vi.doUnmock('next/navigation');
    vi.doUnmock('../server/access');
  });
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== '__tests__' && name !== 'node_modules') walk(full, out);
    } else if (/\.(ts|tsx)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('isolamento: etapa 4 não toca DRE, Fluxo de Caixa, rentabilidades, Dashboard nem financial_entries', () => {
  const root = process.cwd();

  it('módulos existentes não importam o módulo nem leem suas tabelas', () => {
    const protectedDirs = [
      'features/dre',
      'features/cash-flow',
      'features/financial',
      'features/financial-dashboard',
      'features/financial-reconciliation',
      'features/executive-cockpit',
      'features/operational-intelligence',
      'features/accounts-payable',
      'features/accounts-receivable',
      'components/dashboard',
    ];
    for (const dir of protectedDirs) {
      for (const file of walk(join(root, dir))) {
        const code = stripComments(readFileSync(file, 'utf8'));
        expect(code, file).not.toMatch(/vehicle-financing|vehicle_financing|financiamentos/);
      }
    }
  });

  it('a interface do módulo só grava pelas RPCs e nunca em financial_entries', () => {
    for (const file of walk(join(root, 'features/vehicle-financing'))) {
      const code = stripComments(readFileSync(file, 'utf8'));
      expect(code, file).not.toMatch(/financial_entries|\.insert\(|\.upsert\(/);
      // .from('tabela') seguido de update/delete: escrita direta, proibida (só RPC).
      expect(code, file).not.toMatch(/\.from\(['"][a-z_]+['"]\)[\s\S]{0,400}?\.(update|delete)\(/);
      expect(code, file).not.toMatch(/company_enabled_modules/);
    }
  });

  it('o index do motor continua exportando só o motor', () => {
    const index = readFileSync(join(root, 'features/vehicle-financing/index.ts'), 'utf8');
    expect(index).not.toMatch(/components|actions|queries|server|model/);
  });

  it('sem depreciação no módulo (só o aviso de que ela não está incluída)', () => {
    for (const file of walk(join(root, 'features/vehicle-financing'))) {
      const code = stripComments(readFileSync(file, 'utf8')).toLowerCase().replace(/sem depreciação/g, '');
      expect(code, file).not.toMatch(/deprecia/);
    }
  });
});
