import {beforeEach, describe, expect, it, vi} from 'vitest';

const rpc = vi.fn();
const access = {
  value: null as null | {supabase: unknown; companyId: string; moduleEnabled: boolean; can: Record<string, boolean>},
};

vi.mock('../server/access', () => ({
  getFinancingAccess: async () => access.value,
}));
vi.mock('next/cache', () => ({revalidatePath: vi.fn()}));

const {
  cancelInstallmentAction,
  createFinancingAction,
  registerPaymentAction,
  reversePaymentAction,
  setInstallmentCompositionAction,
} = await import('../actions/financing-actions');

const COMPANY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const INST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FIN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const V1 = '11111111-1111-4111-8111-111111111111';
const ALL = {read: true, create: true, update: true, delete: true};

const contractInput = {
  creationRequestId: 'req-0000-0001',
  title: 'Caminhão 1',
  creditorName: 'Banco X',
  supplierId: null,
  contractNumber: null,
  contractDate: '2025-12-15',
  firstDueDate: '2026-01-10',
  financedCents: 12_000_000,
  downPaymentCents: 0,
  installmentCount: 48,
  installmentCents: 352_500,
  amortizationSystem: 'price',
  monthlyRatePercent: 1.5,
  chargesPerInstallmentCents: 0,
  allowsPartialPayment: false,
  paymentAllocationRule: 'legal_default',
  allocationClauseText: null,
  notes: null,
  vehicles: [{vehicleId: V1, sharePercent: 100}],
};

/** Leitura do pagamento original no estorno (P4): data de 10/01/2026. */
interface LookupChain {
  select: () => LookupChain;
  eq: () => LookupChain;
  maybeSingle: () => Promise<{data: {payment_date: string}; error: null}>;
}
function paymentLookup(): LookupChain {
  const chain: LookupChain = {select: () => chain, eq: () => chain, maybeSingle: async () => ({data: {payment_date: '2026-01-10'}, error: null})};
  return chain;
}

beforeEach(() => {
  rpc.mockReset();
  access.value = {supabase: {rpc, from: paymentLookup}, companyId: COMPANY, moduleEnabled: true, can: {...ALL}};
});

describe('server actions: habilitação e permissão conferidas no servidor', () => {
  it('módulo desabilitado: nenhuma RPC é chamada', async () => {
    access.value = {supabase: {rpc}, companyId: COMPANY, moduleEnabled: false, can: {read: false, create: false, update: false, delete: false}};
    const result = await createFinancingAction(contractInput);
    expect(result).toMatchObject({success: false, error: expect.stringMatching(/não está habilitado/)});
    expect(rpc).not.toHaveBeenCalled();
  });

  it('sem a permissão da ação: recusa sem chamar a RPC', async () => {
    access.value!.can = {...ALL, create: false};
    expect((await registerPaymentAction(INST, FIN, {})).success).toBe(false);
    expect((await createFinancingAction(contractInput)).success).toBe(false);
    access.value!.can = {...ALL, update: false};
    expect((await cancelInstallmentAction(INST, FIN, {reason: 'x'})).success).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('sem sessão/empresa: recusa', async () => {
    access.value = null;
    expect((await createFinancingAction(contractInput)).success).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('cadastro: o cronograma gravado é sempre o do motor, recalculado no servidor', () => {
  it('ignora qualquer cronograma vindo do cliente e envia o do motor', async () => {
    rpc.mockResolvedValue({data: FIN, error: null});
    const forged = {...contractInput, installments: [{number: 1, total_amount: 1}], company_id: 'outra'};
    const result = await createFinancingAction(forged);
    expect(result).toEqual({success: true, data: {id: FIN}});
    expect(rpc).toHaveBeenCalledTimes(1);
    const [name, args] = rpc.mock.calls[0]!;
    expect(name).toBe('create_vehicle_financing');
    expect(args.p_financing).toMatchObject({company_id: COMPANY, interest_rate: 0.015, rate_period: 'monthly', installment_amount: 3_525});
    expect(args.p_installments).toHaveLength(48);
    expect(args.p_installments[47]).toMatchObject({number: 48, principal_amount: 3_472.92, interest_amount: 52.08, total_amount: 3_525});
  });

  it('recusa do motor (carnê ≠ cálculo) não chega ao banco', async () => {
    const result = await createFinancingAction({...contractInput, installmentCents: 360_000});
    expect(result.success).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('erro da RPC volta com a mensagem da migration 115', async () => {
    rpc.mockResolvedValue({data: null, error: {code: '22023', message: 'Informe ao menos um veículo'}});
    expect(await createFinancingAction(contractInput)).toEqual({success: false, error: 'Informe ao menos um veículo'});
  });
});

describe('pagamento, estorno e composição', () => {
  const payment = {
    idempotencyKey: 'key-0000-0001',
    paymentDate: '2026-01-10',
    amountCents: 352_500,
    lateChargesCents: 0,
    creditorAllocation: null,
    paymentMethod: 'pix',
    receiptPath: null,
    notes: null,
  };

  it('registra pela RPC com valores em reais e chave de idempotência', async () => {
    rpc.mockResolvedValue({data: {id: 'pay-1'}, error: null});
    expect(await registerPaymentAction(INST, FIN, payment)).toEqual({success: true, data: {id: 'pay-1'}});
    expect(rpc).toHaveBeenCalledWith('register_vehicle_financing_payment', {
      p_installment_id: INST,
      p_payment_date: '2026-01-10',
      p_amount: 3_525,
      p_idempotency_key: 'key-0000-0001',
      p_late_charges_amount: 0,
      p_creditor_allocation: null,
      p_payment_method: 'pix',
      p_receipt_path: null,
      p_notes: null,
    });
  });

  it('comprovante de outra empresa ou parcela é recusado antes da RPC', async () => {
    const foreign = {...payment, receiptPath: `${INST}/${INST}/vehicle-financing-receipt-1.pdf`};
    expect((await registerPaymentAction(INST, FIN, foreign)).success).toBe(false);
    const own = {...payment, receiptPath: `${COMPANY}/${INST}/vehicle-financing-receipt-1.pdf`};
    rpc.mockResolvedValue({data: {id: 'pay-1'}, error: null});
    expect((await registerPaymentAction(INST, FIN, own)).success).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('valores acima de numeric(12,2) ou atraso maior que o pago: recusa', async () => {
    expect((await registerPaymentAction(INST, FIN, {...payment, amountCents: 1_000_000_000_000})).success).toBe(false);
    expect((await registerPaymentAction(INST, FIN, {...payment, lateChargesCents: 400_000})).success).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('M1: discriminação do credor zerada ou acima do líquido é recusada no servidor, antes da RPC', async () => {
    const zero = {...payment, creditorAllocation: {interestCents: 0, principalCents: 0, chargesCents: 0}};
    expect(await registerPaymentAction(INST, FIN, zero)).toMatchObject({success: false, error: expect.stringMatching(/zerados/)});
    const over = {...payment, lateChargesCents: 1_000, creditorAllocation: {interestCents: 0, principalCents: 352_000, chargesCents: 0}};
    expect(await registerPaymentAction(INST, FIN, over)).toMatchObject({success: false, error: expect.stringMatching(/valor líquido/)});
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValue({data: {id: 'pay-2'}, error: null});
    const valid = {...payment, creditorAllocation: {interestCents: 180_000, principalCents: 172_500, chargesCents: 0}};
    expect((await registerPaymentAction(INST, FIN, valid)).success).toBe(true);
    expect(rpc.mock.calls[0]![1].p_creditor_allocation).toEqual({interest: 1_800, principal: 1_725, charges: 0});
  });

  it('estorno exige motivo e usa a RPC de estorno', async () => {
    expect((await reversePaymentAction('dddddddd-dddd-4ddd-8ddd-dddddddddddd', FIN, {idempotencyKey: 'key-0000-0002', reason: ' ', reversalDate: '2026-01-11'})).success).toBe(false);
    rpc.mockResolvedValue({data: {id: 'rev-1'}, error: null});
    const ok = await reversePaymentAction('dddddddd-dddd-4ddd-8ddd-dddddddddddd', FIN, {
      idempotencyKey: 'key-0000-0002',
      reason: 'Pago em duplicidade',
      reversalDate: '2026-01-11',
    });
    expect(ok.success).toBe(true);
    expect(rpc.mock.calls[0]![0]).toBe('reverse_vehicle_financing_payment');
  });

  it('composição do credor precisa somar o total da parcela', async () => {
    const bad = await setInstallmentCompositionAction(INST, FIN, 102_007, {principalCents: 99_000, interestCents: 3_000, chargesCents: 0});
    expect(bad.success).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValue({data: INST, error: null});
    const good = await setInstallmentCompositionAction(INST, FIN, 102_007, {principalCents: 99_000, interestCents: 3_007, chargesCents: 0});
    expect(good.success).toBe(true);
    expect(rpc).toHaveBeenCalledWith('set_vehicle_financing_installment_composition', {
      p_installment_id: INST,
      p_principal_amount: 990,
      p_interest_amount: 30.07,
      p_charges_amount: 0,
    });
  });

  it('ids inválidos são recusados', async () => {
    expect((await registerPaymentAction('x', FIN, payment)).success).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
});
