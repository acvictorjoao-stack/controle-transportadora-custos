// Correções da auditoria do PR #26: M1 (discriminação do credor), M2 (parcelas
// de contratos removidos) e M3 (leitura de comprovantes).
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {RECEIPT_READ_PERMISSION, receiptAccess} from '../constants';
import {mapInstallmentRow} from '../model/mappers';
import {previewPayment, validateCreditorAllocation} from '../model/payment-preview';
import {INSTALLMENT_LIST_SOURCE, listInstallments} from '../queries/financing-queries';

const COMPANY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const installment = (over = {}) => ({
  ...mapInstallmentRow(
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      financing_id: 'f1',
      number: 1,
      due_date: '2026-01-10',
      principal_amount: 990.07,
      interest_amount: 30,
      charges_amount: 15,
      total_amount: 1035.07,
      composition_source: 'informed',
      status: 'pending',
      paid_total: 0,
      applied_interest_total: 0,
      applied_principal_total: 0,
      applied_charges_total: 0,
      cancelled_at: null,
      notes: null,
    },
    '2026-01-01',
  ),
  ...over,
});
const contract = {financingStatus: 'active' as const, allowsPartialPayment: true, paymentAllocationRule: 'legal_default' as const};
const zero = {interestCents: 0, principalCents: 0, chargesCents: 0};

describe('M1 — discriminação do credor', () => {
  it('todos os valores zerados: recusado (não grava pagamento inteiro sem aplicação)', () => {
    expect(validateCreditorAllocation(zero, 103_507, 0)).toMatch(/todos zerados não são aceitos/);
    const p = previewPayment({installment: installment(), contract, paymentDate: '2026-01-10', amountCents: 103_507, lateChargesCents: 0, creditorAllocation: zero});
    expect(p.ok).toBe(false);
  });

  it('soma maior que o valor líquido (pago − multa e mora): recusado, com os valores', () => {
    const over = {interestCents: 3_000, principalCents: 99_007, chargesCents: 1_500};
    expect(validateCreditorAllocation(over, 103_507, 1_000)).toMatch(/passa do valor líquido pago \(R\$\s1\.025,07/);
    expect(validateCreditorAllocation(over, 103_507, 0)).toBeNull();
  });

  it('soma menor que o líquido continua aceita (regra aprovada) e a diferença aparece como sem aplicação', () => {
    const partial = {interestCents: 3_000, principalCents: 99_007, chargesCents: 0};
    expect(validateCreditorAllocation(partial, 103_507, 0)).toBeNull();
    const p = previewPayment({installment: installment(), contract, paymentDate: '2026-01-10', amountCents: 103_507, lateChargesCents: 0, creditorAllocation: partial});
    expect(p.ok && p.allocation).toMatchObject({source: 'creditor_statement', unappliedCents: 1_500, appliedChargesCents: 0});
  });

  it('valores negativos ou não inteiros: recusado', () => {
    expect(validateCreditorAllocation({...zero, interestCents: -1}, 100, 0)).not.toBeNull();
    expect(validateCreditorAllocation({...zero, interestCents: 1.5}, 100, 0)).not.toBeNull();
  });

  it('sem discriminação nada muda: regra legal (juros antes do capital; encargos sem prioridade, sem aplicação)', () => {
    expect(validateCreditorAllocation(null, 103_507, 0)).toBeNull();
    const p = previewPayment({installment: installment(), contract, paymentDate: '2026-01-10', amountCents: 103_507, lateChargesCents: 0, creditorAllocation: null});
    expect(p.ok && p.allocation).toMatchObject({source: 'legal_default', appliedInterestCents: 3_000, appliedPrincipalCents: 99_007, unappliedCents: 1_500});
  });
});

describe('M2 — lista de parcelas sem contratos removidos; total = linhas exibidas', () => {
  type Call = {table: string; ops: [string, unknown[]][]};

  function fakeSupabase(responses: Record<string, {data: unknown[]; count?: number}>) {
    const calls: Call[] = [];
    const from = (table: string) => {
      const call: Call = {table, ops: []};
      calls.push(call);
      const builder: Record<string, unknown> = {};
      for (const op of ['select', 'eq', 'is', 'in', 'gte', 'lt', 'order', 'range', 'limit']) {
        builder[op] = (...args: unknown[]) => {
          call.ops.push([op, args]);
          return builder;
        };
      }
      builder.then = (resolve: (v: unknown) => unknown) => {
        const r = responses[table] ?? {data: []};
        return Promise.resolve({data: r.data, error: null, count: r.count ?? null}).then(resolve);
      };
      return builder;
    };
    return {supabase: {from} as never, calls};
  }

  const row = (id: string, financingId: string) => ({
    id,
    financing_id: financingId,
    number: 1,
    due_date: '2026-03-10',
    principal_amount: null,
    interest_amount: null,
    charges_amount: 0,
    total_amount: 100,
    composition_source: 'unknown',
    status: 'pending',
    paid_total: 0,
    applied_interest_total: 0,
    applied_principal_total: 0,
    applied_charges_total: 0,
    cancelled_at: null,
    notes: null,
  });
  const contractRow = (id: string) => ({
    id,
    title: 'C',
    creditor_name: 'B',
    supplier_id: null,
    contract_number: null,
    contract_date: '2026-01-01',
    first_due_date: '2026-03-10',
    expected_end_date: '2026-03-10',
    financed_amount: 100,
    down_payment: 0,
    installment_count: 1,
    installment_amount: 100,
    interest_rate: null,
    rate_period: null,
    amortization_system: 'unknown',
    allows_partial_payment: false,
    payment_allocation_rule: 'legal_default',
    allocation_clause_text: null,
    vehicle_split_mode: 'single',
    status: 'active',
    notes: null,
    created_at: '2026-01-01T00:00:00Z',
  });

  it('lê da view da 115 (que exclui deleted_at), com a contagem na mesma consulta', async () => {
    const {supabase, calls} = fakeSupabase({
      [INSTALLMENT_LIST_SOURCE]: {data: [row('i1', 'f1')], count: 1},
      vehicle_financings: {data: [contractRow('f1')]},
    });
    const result = await listInstallments(supabase, COMPANY, {tab: 'todas', page: 1}, '2026-02-01');
    expect(INSTALLMENT_LIST_SOURCE).toBe('vehicle_financing_installment_status');
    const list = calls.find((c) => c.table === INSTALLMENT_LIST_SOURCE)!;
    expect(list.ops.find(([op]) => op === 'select')![1][1]).toEqual({count: 'exact'});
    expect(calls.some((c) => c.table === 'vehicle_financing_installments')).toBe(false);
    const contracts = calls.find((c) => c.table === 'vehicle_financings')!;
    expect(contracts.ops).toContainEqual(['is', ['deleted_at', null]]);
    expect(result).toMatchObject({total: 1, totalPages: 1});
    expect(result.items).toHaveLength(1);
  });

  it('contrato removido entre as leituras: a linha sai e o total acompanha', async () => {
    const {supabase} = fakeSupabase({
      [INSTALLMENT_LIST_SOURCE]: {data: [row('i1', 'f1'), row('i2', 'f2')], count: 2},
      vehicle_financings: {data: [contractRow('f1')]},
    });
    const result = await listInstallments(supabase, COMPANY, {tab: 'pendentes', page: 1}, '2026-02-01');
    expect(result.items.map((i) => i.id)).toEqual(['i1']);
    expect(result.total).toBe(1);
  });
});

describe('M3 — comprovantes só para quem pode ler o bucket', () => {
  it('a permissão é a da policy de leitura (097): financeiro:read', () => {
    expect(RECEIPT_READ_PERMISSION).toBe('financeiro:read');
  });

  it('sem permissão: sem link, com aviso; sem comprovante: nada', () => {
    expect(receiptAccess('c/i/vehicle-financing-receipt-1.pdf', true)).toBe('link');
    expect(receiptAccess('c/i/vehicle-financing-receipt-1.pdf', false)).toBe('denied');
    expect(receiptAccess(null, true)).toBe('none');
  });

  describe('getFinancingAccess calcula a permissão no servidor', () => {
    const rpc = vi.fn();
    const hasCompanyPermission = vi.fn();
    beforeEach(() => {
      vi.resetModules();
      rpc.mockReset();
      hasCompanyPermission.mockReset();
      vi.doMock('@/lib/auth/company', () => ({
        getServerSupabaseClient: async () => ({rpc}),
        getCurrentCompanyId: async () => COMPANY,
        getCompanyAccessContext: async () => ({companyId: COMPANY, profileId: 'p', roleId: 'r', defaultBranchId: null}),
        hasCompanyPermission: (...args: unknown[]) => hasCompanyPermission(...args),
      }));
    });

    it('módulo habilitado: consulta financeiro:read', async () => {
      rpc.mockResolvedValue({data: true, error: null});
      hasCompanyPermission.mockResolvedValue(false);
      const {getFinancingAccess} = await import('../server/access');
      const access = await getFinancingAccess();
      expect(hasCompanyPermission).toHaveBeenCalledWith(expect.anything(), COMPANY, 'financeiro:read');
      expect(access).toMatchObject({moduleEnabled: true, canReadReceipts: false, can: {read: true}});
    });

    it('módulo desabilitado: nada é liberado', async () => {
      rpc.mockResolvedValue({data: false, error: null});
      const {getFinancingAccess} = await import('../server/access');
      const access = await getFinancingAccess();
      expect(access).toMatchObject({moduleEnabled: false, canReadReceipts: false});
      expect(hasCompanyPermission).not.toHaveBeenCalled();
    });
  });
});
