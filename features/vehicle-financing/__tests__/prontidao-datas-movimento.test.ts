/**
 * Prontidão comercial — P4: pagamento com data futura e estorno anterior ao
 * pagamento ou com data futura são recusados antes da RPC. "Hoje" é a data
 * civil de São Paulo; a RPC confere de novo (migration 118).
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {FUTURE_PAYMENT_DATE, FUTURE_REVERSAL_DATE, paymentDateError, reversalDateError} from '../model/movement-dates';

const rpc = vi.fn();
const lookup = {paymentDate: '2026-12-01' as string | null};

interface LookupChain {
  select: () => LookupChain;
  eq: () => LookupChain;
  maybeSingle: () => Promise<{data: {payment_date: string} | null; error: null}>;
}

function from(): LookupChain {
  const chain: LookupChain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({data: lookup.paymentDate ? {payment_date: lookup.paymentDate} : null, error: null}),
  };
  return chain;
}

const ALL = {read: true, create: true, update: true, delete: true};
const access = {
  value: {supabase: {rpc, from}, companyId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', moduleEnabled: true, can: {...ALL}},
};

vi.mock('../server/access', () => ({getFinancingAccess: async () => access.value}));
vi.mock('next/cache', () => ({revalidatePath: vi.fn()}));

const {registerPaymentAction, reversePaymentAction} = await import('../actions/financing-actions');

const INST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FIN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PAY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const payment = (paymentDate: string) => ({
  idempotencyKey: 'key-0000-0001',
  paymentDate,
  amountCents: 100_000,
  lateChargesCents: 0,
  creditorAllocation: null,
  paymentMethod: null,
  receiptPath: null,
  notes: null,
});
const reversal = (reversalDate: string) => ({idempotencyKey: 'key-0000-0002', reason: 'Lançado errado', reversalDate});

describe('regra de datas (modelo)', () => {
  it('pagamento: hoje e passado valem; amanhã não', () => {
    expect(paymentDateError('2026-12-07', '2026-12-07')).toBeNull();
    expect(paymentDateError('2026-06-20', '2026-12-07')).toBeNull();
    expect(paymentDateError('2026-12-08', '2026-12-07')).toBe(FUTURE_PAYMENT_DATE);
  });

  it('estorno: entre a data do pagamento e hoje', () => {
    expect(reversalDateError('2026-12-01', '2026-12-01', '2026-12-07')).toBeNull();
    expect(reversalDateError('2026-12-07', '2026-12-01', '2026-12-07')).toBeNull();
    expect(reversalDateError('2026-12-08', '2026-12-01', '2026-12-07')).toBe(FUTURE_REVERSAL_DATE);
    expect(reversalDateError('2026-11-30', '2026-12-01', '2026-12-07')).toBe(
      'A data do estorno não pode ser anterior à do pagamento (01/12/2026).',
    );
  });
});

describe('server actions com "hoje" em São Paulo', () => {
  beforeEach(() => {
    rpc.mockReset();
    lookup.paymentDate = '2026-12-01';
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pagamento com data futura é recusado sem chamar a RPC', async () => {
    vi.setSystemTime(new Date('2026-12-07T15:00:00Z'));
    const result = await registerPaymentAction(INST, FIN, payment('2026-12-08'));
    expect(result).toEqual({success: false, error: FUTURE_PAYMENT_DATE, fieldErrors: {paymentDate: FUTURE_PAYMENT_DATE}});
    expect(rpc).not.toHaveBeenCalled();
  });

  it('pagamento com a data de hoje segue para a RPC', async () => {
    vi.setSystemTime(new Date('2026-12-07T15:00:00Z'));
    rpc.mockResolvedValue({data: {id: 'pay-1'}, error: null});
    expect((await registerPaymentAction(INST, FIN, payment('2026-12-07'))).success).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('às 22h de São Paulo (01h UTC do dia seguinte), o "amanhã" do UTC ainda é futuro', async () => {
    vi.setSystemTime(new Date('2026-12-08T01:00:00Z'));
    expect((await registerPaymentAction(INST, FIN, payment('2026-12-08'))).success).toBe(false);
    rpc.mockResolvedValue({data: {id: 'pay-1'}, error: null});
    expect((await registerPaymentAction(INST, FIN, payment('2026-12-07'))).success).toBe(true);
  });

  it('estorno anterior ao pagamento é recusado sem chamar a RPC', async () => {
    vi.setSystemTime(new Date('2026-12-07T15:00:00Z'));
    const result = await reversePaymentAction(PAY, FIN, reversal('2026-11-30'));
    expect(result.success).toBe(false);
    expect(!result.success && result.error).toMatch(/anterior à do pagamento \(01\/12\/2026\)/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('estorno com data futura é recusado sem chamar a RPC', async () => {
    vi.setSystemTime(new Date('2026-12-07T15:00:00Z'));
    expect(await reversePaymentAction(PAY, FIN, reversal('2026-12-08'))).toMatchObject({success: false, error: FUTURE_REVERSAL_DATE});
    expect(rpc).not.toHaveBeenCalled();
  });

  it('estorno entre o pagamento e hoje segue para a RPC', async () => {
    vi.setSystemTime(new Date('2026-12-07T15:00:00Z'));
    rpc.mockResolvedValue({data: {id: 'rev-1'}, error: null});
    expect((await reversePaymentAction(PAY, FIN, reversal('2026-12-01'))).success).toBe(true);
    expect(rpc).toHaveBeenCalledWith('reverse_vehicle_financing_payment', expect.objectContaining({p_reversal_date: '2026-12-01'}));
  });

  it('pagamento não encontrado na leitura: a RPC decide (e recusa sem permissão)', async () => {
    vi.setSystemTime(new Date('2026-12-07T15:00:00Z'));
    lookup.paymentDate = null;
    rpc.mockResolvedValue({data: null, error: {code: '42501', message: 'Pagamento não encontrado ou sem permissão para estornar'}});
    expect((await reversePaymentAction(PAY, FIN, reversal('2026-12-07'))).success).toBe(false);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
