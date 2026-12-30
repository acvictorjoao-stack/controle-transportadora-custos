import {describe, expect, it, vi} from 'vitest';

vi.mock('@/features/financial/queries', () => ({
  listFinancialEntriesByIds: vi.fn(async (_client: unknown, _company: string, ids: string[]) =>
    ids.map((id) => ({
      id,
      entryType: id === 'receipt' ? 'revenue' : 'expense',
      sourceModule: id === 'receipt' ? 'accounts_receivable' : 'fuel',
    })),
  ),
  listFinancialEntries: vi.fn(async () => ({items: []})),
}));

const {getCashFlowSummary, listCashFlow} = await import('../cash-flow');
const {getFinancialDashboardData} = await import(
  '@/features/financial-dashboard/queries/financial-dashboard'
);
const {todayCivilDate} = await import('@/lib/formatting/date');

const today = todayCivilDate();

function line(id: string, entry_type: string, source_module: string, line_amount: number) {
  return {
    line_id: `line-${id}`,
    financial_entry_id: id,
    entry_type,
    line_status: 'paid',
    source_module,
    movement_date: today,
    due_date: null,
    line_amount,
  };
}

// Um custo pago de 200, dois estornos de custo e o estorno de um recebimento.
const rows = [
  line('cost', 'expense', 'fuel', 200),
  line('fuel-reversal', 'reversal', 'fuel', 500),
  line('payable-reversal', 'reversal', 'accounts_payable', 300),
  line('receipt', 'revenue', 'accounts_receivable', -50),
];

function client() {
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'is', 'in', 'gte', 'lte', 'or', 'order']) {
    chain[method] = () => chain;
  }
  chain.range = async () => ({data: rows, error: null, count: rows.length});
  return {from: () => chain} as never;
}

describe('estorno de custo no caixa', () => {
  it('não aparece na lista nem no saldo acumulado', async () => {
    const page = await listCashFlow(client(), {companyId: 'company-1'});
    expect(page.items.map((item) => item.lineId)).toEqual(['line-cost', 'line-receipt']);
    expect(page.items[0].runningBalance).toBe(-250);
    expect(page.total).toBe(2);
  });

  it('não conta como pagamento no resumo; o estorno de recebimento continua', async () => {
    const summary = await getCashFlowSummary(client(), 'company-1');
    expect(summary).toMatchObject({saidasPagas: 200, entradasRecebidas: -50, saldoAtual: -250});
  });

  it('o painel financeiro mostra o mesmo valor pago', async () => {
    const dashboard = await getFinancialDashboardData(client(), 'company-1');
    expect(dashboard.pagamentos).toEqual({mes: 200, hoje: 200});
    expect(dashboard.resumo.totalPago).toBe(200);
  });
});
