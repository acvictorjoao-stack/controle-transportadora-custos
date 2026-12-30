import {beforeEach, describe, expect, it, vi} from 'vitest';

const session = {name: 'session'};
const admin = {name: 'admin'};
const state = vi.hoisted(() => ({
  allowed: true,
  adminAvailable: true,
  adminCalls: 0,
  syncFails: false,
  sync: [] as unknown[],
}));

vi.mock('@/lib/logging/error-logger', () => ({logError: vi.fn()}));
vi.mock('next/cache', () => ({revalidatePath: vi.fn()}));
vi.mock('@/supabase/server/admin', () => ({
  createAdminClient: () => {
    state.adminCalls += 1;
    if (!state.adminAvailable) throw new Error('sem chave');
    return admin;
  },
}));
vi.mock('@/lib/auth/company', () => ({
  COMPANY_ACCESS_DENIED: 'Acesso negado.',
  getServerSupabaseClient: async () => session,
  getCurrentCompanyId: async () => 'company-1',
  getUserCompanyMembership: async () => ({profileId: 'profile-1'}),
  assertCompanyPermission: async () => state.allowed,
}));

interface Sync {
  client?: unknown;
  onFailure?: () => void;
}
/** Dublê das gravações: guarda os argumentos e, se pedido, simula a falha do financeiro. */
const write = (data: unknown) =>
  vi.fn(async (...args: unknown[]) => {
    state.sync.push(args);
    if (state.syncFails) (args.at(-1) as Sync).onFailure?.();
    return data;
  });

vi.mock('@/features/fuel/queries', () => ({
  createFuelRecord: write({id: 'fuel-1'}),
  updateFuelRecord: write({id: 'fuel-1'}),
  softDeleteFuelRecord: write(undefined),
}));
vi.mock('@/features/fuel/validation', () => {
  const pass = {safeParse: (data: unknown) => ({success: true, data})};
  return {createFuelRecordSchema: pass, updateFuelRecordSchema: pass, uploadFuelFileSchema: pass};
});
vi.mock('@/features/tires/queries', () => ({
  createTire: write({id: 'tire-1'}),
  updateTire: write({id: 'tire-1'}),
  createTireRecap: write({id: 'recap-1'}),
  softDeleteTire: write(undefined),
}));
vi.mock('@/features/tires/validation', () => {
  const pass = {safeParse: (data: unknown) => ({success: true, data})};
  return {
    createTireSchema: pass,
    updateTireSchema: pass,
    createTireRecapSchema: pass,
    createTireInspectionSchema: pass,
    createTireMovementSchema: pass,
    uploadTireFileSchema: pass,
  };
});
vi.mock('@/features/maintenance/queries', () => ({
  getMaintenanceRecordById: vi.fn(async () => ({id: 'm-1'})),
  createMaintenanceRecord: write({record: {id: 'm-1'}}),
  updateMaintenanceRecord: write({record: {id: 'm-1'}}),
  softDeleteMaintenanceRecord: write(undefined),
  createMaintenancePart: write({id: 'p-1'}),
  updateMaintenancePart: write({id: 'p-1'}),
  softDeleteMaintenancePart: write(undefined),
  createMaintenanceService: write({id: 's-1'}),
  updateMaintenanceService: write({id: 's-1'}),
  softDeleteMaintenanceService: write(undefined),
}));
vi.mock('@/features/maintenance/validation', () => {
  const pass = {safeParse: (data: unknown) => ({success: true, data})};
  return {
    createMaintenanceRecordSchema: pass,
    updateMaintenanceRecordSchema: pass,
    createMaintenancePartSchema: pass,
    updateMaintenancePartSchema: pass,
    createMaintenanceServiceSchema: pass,
    updateMaintenanceServiceSchema: pass,
    uploadMaintenanceFileSchema: pass,
  };
});

const fuel = await import('@/features/fuel/actions/fuel-actions');
const tires = await import('@/features/tires/actions/tire-actions');
const maintenance = await import('@/features/maintenance/actions/maintenance-actions');
const {FINANCIAL_SYNC_WARNING} = await import('../integration-client');

const input = {tireId: 'tire-1', maintenanceRecordId: 'm-1'};
const actions: Array<[string, () => Promise<{success: boolean; warning?: string}>]> = [
  ['criar abastecimento', () => fuel.createFuelRecordAction(input)],
  ['editar abastecimento', () => fuel.updateFuelRecordAction('fuel-1', input)],
  ['excluir abastecimento', () => fuel.deleteFuelRecordAction('fuel-1')],
  ['criar pneu', () => tires.createTireAction(input)],
  ['editar pneu', () => tires.updateTireAction('tire-1', input)],
  ['recapar pneu', () => tires.createTireRecapAction(input)],
  ['excluir pneu', () => tires.deleteTireAction('tire-1')],
  ['criar manutenção', () => maintenance.createMaintenanceRecordAction(input)],
  ['editar manutenção', () => maintenance.updateMaintenanceRecordAction('m-1', input)],
  ['excluir manutenção', () => maintenance.deleteMaintenanceRecordAction('m-1')],
  ['criar peça', () => maintenance.createMaintenancePartAction(input)],
  ['editar peça', () => maintenance.updateMaintenancePartAction('p-1', 'm-1', input)],
  ['excluir peça', () => maintenance.deleteMaintenancePartAction('p-1', 'm-1')],
  ['criar serviço', () => maintenance.createMaintenanceServiceAction(input)],
  ['editar serviço', () => maintenance.updateMaintenanceServiceAction('s-1', 'm-1', input)],
  ['excluir serviço', () => maintenance.deleteMaintenanceServiceAction('s-1', 'm-1')],
];

beforeEach(() => {
  Object.assign(state, {
    allowed: true,
    adminAvailable: true,
    adminCalls: 0,
    syncFails: false,
    sync: [],
  });
});

describe('lançamento automático não depende da permissão no Financeiro', () => {
  it.each(actions)('%s: registro pela sessão, lançamento pelo servidor', async (_name, run) => {
    expect((await run()).success).toBe(true);
    const args = state.sync[0] as unknown[];
    expect(args[0]).toBe(session);
    expect(args[1]).toBe('company-1');
    expect(args).toContain('profile-1');
    expect((args.at(-1) as Sync).client).toBe(admin);
  });

  it.each(actions)('%s: sem permissão no módulo, nada é gravado', async (_name, run) => {
    state.allowed = false;
    expect((await run()).success).toBe(false);
    expect(state.sync).toHaveLength(0);
    expect(state.adminCalls).toBe(0);
  });

  it('sem a chave do servidor, usa o cliente da sessão', async () => {
    state.adminAvailable = false;
    await fuel.createFuelRecordAction(input);
    expect(((state.sync[0] as unknown[]).at(-1) as Sync).client).toBe(session);
  });
});

describe('falha do lançamento chega à tela', () => {
  it.each(actions.filter(([name]) => /^(criar|editar|recapar) (abastecimento|pneu)$/.test(name)))(
    '%s: salva e devolve o aviso',
    async (_name, run) => {
      state.syncFails = true;
      expect(await run()).toMatchObject({success: true, warning: FINANCIAL_SYNC_WARNING});
    },
  );
});
