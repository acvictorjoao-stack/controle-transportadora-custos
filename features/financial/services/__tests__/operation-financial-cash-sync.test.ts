import type {SupabaseClient} from '@supabase/supabase-js';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const createMock = vi.fn();
const getByIdMock = vi.fn();
const listByRelationMock = vi.fn();
const softDeleteMock = vi.fn();

vi.mock('@/features/cost-centers/services', () => ({resolveCostCenter: vi.fn(async () => null)}));

vi.mock('../../queries/financial-entries', () => ({
  createFinancialEntry: (...args: unknown[]) => createMock(...args),
  getFinancialEntryById: (...args: unknown[]) => getByIdMock(...args),
  listFinancialEntriesByRelation: (...args: unknown[]) => listByRelationMock(...args),
  softDeleteFinancialEntry: (...args: unknown[]) => softDeleteMock(...args),
  getCategoryBySlug: vi.fn(async () => ({id: 'category-1'})),
}));

const {upsertFinancialInstallmentsFromOperation} = await import('../operation-financial.service');

const updates: Record<string, unknown>[] = [];

function supabaseStub(): SupabaseClient {
  const chain: Record<string, unknown> = {};
  chain.update = (payload: Record<string, unknown>) => {
    updates.push(payload);
    return chain;
  };
  chain.eq = () => chain;
  chain.is = () => chain;
  chain.then = (resolve: (result: {error: null}) => unknown) => resolve({error: null});
  return {from: () => chain} as unknown as SupabaseClient;
}

const fuelInput = {
  sourceModule: 'fuel',
  sourceId: 'fuel-1',
  paymentType: 'cash' as 'cash' | 'credit',
  amount: 500,
  entryDate: '2026-12-10',
  dueDate: null as string | null,
  description: 'Abastecimento',
  categorySlug: 'combustivel',
  paidAt: '2026-12-10T15:00:00.000Z',
  relations: {fuelRecordId: 'fuel-1'},
};

/** Lançamento como nasce de um abastecimento à vista de R$ 500. */
function entry(overrides: Record<string, unknown> = {}) {
  return {
    id: 'entry-1',
    entryType: 'expense',
    entryStatus: 'paid',
    amount: 500,
    paidAmount: 500,
    paidAt: '2026-12-10T15:00:00.000Z',
    dueDate: null,
    sourceModule: 'fuel',
    sourceId: 'fuel-1',
    isSystemGenerated: true,
    installmentNumber: 1,
    metadata: {},
    ...overrides,
  };
}

const sync = (input: Partial<typeof fuelInput>) =>
  upsertFinancialInstallmentsFromOperation(
    supabaseStub(),
    'company-1',
    {...fuelInput, ...input},
    'profile-1',
  );

beforeEach(() => {
  updates.length = 0;
  createMock.mockReset().mockResolvedValue({id: 'entry-new'});
  getByIdMock.mockReset().mockResolvedValue({id: 'entry-1'});
  softDeleteMock.mockReset();
  listByRelationMock.mockReset().mockResolvedValue([entry()]);
});

describe('correção de um custo à vista', () => {
  it.each([
    ['menor', 380],
    ['maior', 620],
  ])('valor %s: valor e pagamento acompanham o registro', async (_label, amount) => {
    await sync({amount, entryDate: '2026-12-09', paidAt: '2026-12-09T10:00:00.000Z'});

    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      amount,
      paid_amount: amount,
      paid_at: '2026-12-09T10:00:00.000Z',
      entry_status: 'paid',
      due_date: null,
    });
  });

  it('de à vista para a prazo: volta a ficar em aberto, com vencimento', async () => {
    await sync({paymentType: 'credit', dueDate: '2027-01-10'});

    expect(updates[0]).toMatchObject({
      entry_status: 'pending',
      due_date: '2027-01-10',
      paid_at: null,
      paid_amount: null,
    });
  });
});

describe('quitação feita em Contas a Pagar continua preservada', () => {
  const settled = {dueDate: '2026-12-20', paidAt: '2026-12-20T12:00:00.000Z'};

  it('valor maior mantém data e valor pagos', async () => {
    listByRelationMock.mockResolvedValue([entry(settled)]);
    await sync({paymentType: 'credit', dueDate: '2026-12-20', amount: 620});

    expect(updates[0]).toMatchObject({
      amount: 620,
      entry_status: 'paid',
      paid_amount: 500,
      paid_at: '2026-12-20T12:00:00.000Z',
      due_date: '2026-12-20',
    });
  });

  it('valor abaixo do já pago é recusado, mesmo trocando para à vista', async () => {
    listByRelationMock.mockResolvedValue([entry(settled)]);
    await expect(sync({amount: 380})).rejects.toThrow('abaixo do valor já pago');
    expect(updates).toHaveLength(0);
  });
});

describe('lançamentos que não são desta origem', () => {
  it('lançamento de manutenção achado pelo pneu não é rebaixado pelo custo do pneu', async () => {
    listByRelationMock.mockResolvedValue([entry({sourceModule: 'maintenance', sourceId: 'm-1'})]);
    await expect(
      sync({sourceModule: 'tires', sourceId: 'tire-1', amount: 300, relations: {tireId: 't'}} as never),
    ).rejects.toThrow('abaixo do valor já pago');
  });

  it('o estorno nunca é tomado como origem', async () => {
    listByRelationMock.mockResolvedValue([
      entry({id: 'reversal', entryType: 'reversal'}),
      entry({id: 'original', entryStatus: 'reversed'}),
    ]);
    await sync({amount: 380});
    expect(updates).toHaveLength(0);
    expect(createMock).toHaveBeenCalledTimes(1);
  });
});
