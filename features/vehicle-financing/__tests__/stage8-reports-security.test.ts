/**
 * Etapa 8 — relatórios, exportações, consistência (M1/M2) e pendências de
 * segurança (E4-B1, E4-B2, B1 da etapa 5).
 */
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import type {AnalyticsExportPayload} from '@/features/analytics-nav/types';
import {applyAnalyticsExportSupplement} from '@/features/analytics-nav/utils/export-analytics';
import {getFinancialDashboardData} from '@/features/financial-dashboard/queries/financial-dashboard';
import {getCashFlowSummary} from '@/features/cash-flow/queries';

import {financingCashFlowSource} from '../model/cash-flow-source';
import type {DashboardFinancingPeriod, DashboardFinancingPosition, DreFinancingFigures} from '../model/dre-financing';
import {buildFinancingDuplicatesExport, DUPLICATES_EXPORT_FILENAME_PREFIX} from '../model/duplicates-export';
import {buildDashboardFinancingExport, buildDreFinancingExport, FINANCING_EXPORT_LABELS} from '../model/report-export';
import {FINANCING_CONSTRAINT_GENERIC, isPostgresConstraintText, mapFinancingRpcError} from '../model/rpc-errors';
import type {FinancingDuplicateCandidate} from '../queries/financing-duplicate-queries';
import {failFinancingRead} from '../queries/read-failure';

vi.mock('@/features/cash-flow/queries', () => ({
  getCashFlowSummary: vi.fn().mockResolvedValue({
    entradasRecebidas: 0,
    saidasPagas: 0,
    saldoAtual: 0,
    aReceber: 0,
    aPagar: 0,
    saldoProjetado: 0,
  }),
}));

vi.mock('@/features/financial/queries', () => ({
  listFinancialEntries: vi.fn().mockResolvedValue({
    items: [
      {
        id: 'ap-1',
        dueDate: '2999-01-20',
        entryType: 'expense',
        sourceModule: 'accounts_payable',
        supplierName: 'Fornecedor',
        customerName: null,
        amount: 50,
        currency: 'BRL',
        entryStatus: 'pending',
      },
    ],
    total: 1,
    page: 1,
    pageSize: 10,
    totalPages: 1,
  }),
}));

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

const BASE: AnalyticsExportPayload = {
  title: 'Relatório',
  columns: [],
  rows: [],
  kpis: [{label: 'A', value: '1'}],
  sections: [{title: 'S', columns: [{id: 'x', header: 'X'}], rows: [{x: 1}]}],
};

describe('suplemento genérico de exportação', () => {
  it('sem suplemento devolve o mesmo objeto (exportação idêntica à de antes)', () => {
    expect(applyAnalyticsExportSupplement(BASE)).toBe(BASE);
    expect(applyAnalyticsExportSupplement(BASE, null)).toBe(BASE);
    expect(applyAnalyticsExportSupplement(BASE, {})).toBe(BASE);
    expect(applyAnalyticsExportSupplement(BASE, {kpis: [], sections: []})).toBe(BASE);
  });

  it('com suplemento acrescenta ao fim, sem mexer no original', () => {
    const before = JSON.stringify(BASE);
    const out = applyAnalyticsExportSupplement(BASE, {
      kpis: [{label: 'B', value: '2'}],
      sections: [{title: 'T', columns: [], rows: []}],
    });
    expect(out.kpis?.map((k) => k.label)).toEqual(['A', 'B']);
    expect(out.sections?.map((s) => s.title)).toEqual(['S', 'T']);
    expect(out.title).toBe('Relatório');
    expect(JSON.stringify(BASE)).toBe(before);
  });

  it('payload sem kpis/sections recebe os do suplemento', () => {
    const out = applyAnalyticsExportSupplement({title: 'X', columns: [], rows: []}, {kpis: [{label: 'K', value: 'v'}]});
    expect(out.kpis).toEqual([{label: 'K', value: 'v'}]);
    expect(out.sections).toBeUndefined();
  });
});

const FIGURES: DreFinancingFigures = {
  interestAndChargesCents: 12_345,
  lateChargesCents: 655,
  financialCostCents: 13_000,
  amortizationCents: 80_000,
  paidAmortizationCents: 20_000,
  paymentsCents: 93_000,
  unknownComposition: {count: 0, cents: 0},
  includesUnallocated: true,
  partialMonths: false,
};

describe('DRE: financiamento na exportação (Excel/PDF)', () => {
  it('sem contratos: nada muda (null)', () => {
    expect(buildDreFinancingExport({kind: 'none'}, 1000)).toBeNull();
  });

  it('falha, centro de custo e sem período: um KPI explicando, sem valores', () => {
    for (const kind of ['error', 'cost-center', 'no-period'] as const) {
      const out = buildDreFinancingExport({kind}, 1000)!;
      expect(out.kpis).toHaveLength(1);
      expect(out.kpis![0]!.label).toBe(FINANCING_EXPORT_LABELS.unavailable);
      expect(out.sections).toBeUndefined();
    }
    expect(buildDreFinancingExport({kind: 'error'}, 1)!.kpis![0]!.value).toMatch(/Lucro Operacional não foi afetado/);
  });

  it('com valores: três KPIs da tela e seção com valores em reais', () => {
    const out = buildDreFinancingExport({kind: 'ok', figures: FIGURES}, 3000)!;
    expect(out.kpis!.map((k) => k.label)).toEqual([
      FINANCING_EXPORT_LABELS.interest,
      FINANCING_EXPORT_LABELS.late,
      FINANCING_EXPORT_LABELS.result,
    ]);
    // 3000,00 − 130,00 = 2870,00
    expect(out.kpis![2]!.value.replace(/\s/g, ' ')).toBe('R$ 2.870,00');
    const rows = out.sections![0]!.rows;
    expect(rows[0]).toMatchObject({line: FINANCING_EXPORT_LABELS.interest, value: 123.45});
    expect(rows[1]).toMatchObject({line: FINANCING_EXPORT_LABELS.late, value: 6.55});
    expect(rows[2]).toMatchObject({line: FINANCING_EXPORT_LABELS.result, value: 2870});
    // Amortização paga (o que reduziu o saldo) antes da programada (parcelas do período, pagas ou não).
    expect(rows[3]).toMatchObject({line: 'Amortização paga no período', value: 200, note: expect.stringMatching(/não é despesa/)});
    expect(rows[4]).toMatchObject({line: 'Amortização programada no período', value: 800, note: expect.stringMatching(/pagas ou não/)});
    expect(rows[5]).toMatchObject({value: 930});
    expect(rows).toHaveLength(6);
  });

  it('modo só custos: resultado "—"; caixa nulo com filtro; composição desconhecida e mês parcial avisados', () => {
    const out = buildDreFinancingExport(
      {
        kind: 'ok',
        figures: {...FIGURES, paymentsCents: null, unknownComposition: {count: 2, cents: 50_000}, partialMonths: true},
      },
      null,
    )!;
    expect(out.kpis![2]!.value).toBe('—');
    const rows = out.sections![0]!.rows;
    expect(rows[2]!.value).toBe('—');
    expect(rows.find((r) => String(r.line).includes('(caixa)'))!.value).toBe('—');
    expect(rows.some((r) => String(r.note).includes('2 parcelas'))).toBe(true);
    expect(rows.some((r) => String(r.line).includes('corta algum mês'))).toBe(true);
  });

  it('com filtro de cliente/rota/motorista: avisa que entra só o rateado', () => {
    const out = buildDreFinancingExport({kind: 'ok', figures: {...FIGURES, includesUnallocated: false}}, 1)!;
    expect(out.sections![0]!.rows.some((r) => String(r.line).includes('só a parte rateada'))).toBe(true);
  });

  it('a página do DRE monta o suplemento com o mesmo estado do card', () => {
    const source = read('app/(dashboard)/dashboard/dre/page.tsx');
    expect(source).toContain('buildDreFinancingExport(');
    expect(source).toContain('exportSupplement={exportSupplement}');
  });
});

const POSITION: DashboardFinancingPosition = {
  activeContracts: 2,
  financedVehicles: 3,
  monthlyInstallmentsCents: 700_000,
  outstandingPrincipalCents: 15_000_000,
  remainingNominalUnknownCents: 0,
  overdue: {count: 1, cents: 350_000, oldestDueDate: '2026-03-05'},
  upcoming30: {count: 2, cents: 700_000},
};

const PERIOD: DashboardFinancingPeriod = {
  interestAndChargesCents: 120_000,
  lateChargesCents: 0,
  financialCostCents: 120_000,
  amortizationCents: 580_000,
  paidAmortizationCents: 100_000,
  financialCostPerKmCents: 12,
  fleetCostSharePercent: 4.5,
  partialMonths: false,
  includesUnallocated: true,
  unknownComposition: {count: 0, cents: 0},
};

describe('Dashboard Executivo: indicadores de financiamento na exportação', () => {
  it('sem contratos ou sem dados: nada muda', () => {
    expect(buildDashboardFinancingExport(null, false)).toBeNull();
    expect(buildDashboardFinancingExport({kind: 'none'}, false)).toBeNull();
  });

  it('falha: uma seção avisa, sem números', () => {
    const out = buildDashboardFinancingExport(null, true)!;
    expect(out.kpis).toBeUndefined();
    expect(out.sections).toHaveLength(1);
    expect(String(out.sections![0]!.rows[0]!.line)).toMatch(/não foram afetados/);
  });

  it('posição atual e período em seções separadas, valores iguais aos do card', () => {
    const out = buildDashboardFinancingExport(
      {kind: 'ok', position: POSITION, period: PERIOD, costCenterFilter: false},
      false,
    )!;
    expect(out.kpis).toBeUndefined();
    const [position, period] = out.sections!;
    expect(position!.title).toMatch(/posição atual/);
    expect(position!.rows.find((r) => r.indicator === 'Saldo devedor (R$)')!.value).toBe(150_000);
    expect(position!.rows.find((r) => r.indicator === 'Parcelas vencidas (R$)')!.value).toBe(3500);
    expect(position!.rows.some((r) => String(r.indicator).includes('sem composição'))).toBe(false);
    expect(period!.rows.find((r) => r.indicator === 'Juros e encargos (R$)')!.value).toBe(1200);
    expect(period!.rows.find((r) => r.indicator === 'Amortização paga (R$)')!.value).toBe(1000);
    expect(period!.rows.find((r) => r.indicator === 'Amortização programada (R$)')!.value).toBe(5800);
    expect(period!.rows.find((r) => r.indicator === 'Custo financeiro médio por km (R$/km)')!.value).toBe(0.12);
    expect(period!.rows.find((r) => r.indicator === 'Participação no custo da frota (%)')!.value).toBe(4.5);
  });

  it('com centro de custo: período vira aviso; nominal sem composição aparece à parte', () => {
    const out = buildDashboardFinancingExport(
      {
        kind: 'ok',
        position: {...POSITION, remainingNominalUnknownCents: 100_000},
        period: null,
        costCenterFilter: true,
      },
      false,
    )!;
    expect(out.sections![0]!.rows.some((r) => r.note === 'Não é saldo devedor')).toBe(true);
    expect(out.sections![1]!.rows).toHaveLength(1);
    expect(String(out.sections![1]!.rows[0]!.indicator)).toMatch(/centro de custo/);
  });

  it('a página do Dashboard só troca a barra de exportação quando lê financiamentos', () => {
    const source = read('app/(dashboard)/dashboard/page.tsx');
    expect(source).toContain('payload={buildExecutiveDashboardExportPayload({core, filterOptions})}');
    expect(source).toContain('DashboardExportWithFinancing');
    expect(source).toMatch(/financingContext.canRead/);
  });
});

describe('M1: Dashboard Financeiro com a mesma origem do Fluxo de Caixa', () => {
  function chain(metricRows: Record<string, unknown>[], externalRows: Record<string, unknown>[]) {
    const inCalls: Array<[string, unknown]> = [];
    const tables: string[] = [];
    const builder = () => {
      const api: Record<string, unknown> = {};
      const self = () => api;
      for (const m of ['select', 'eq', 'is', 'gte', 'lte', 'order', 'not', 'or']) api[m] = vi.fn(self);
      api.in = vi.fn((column: string, values: unknown) => {
        inCalls.push([column, values]);
        return api;
      });
      api.range = vi.fn(async (from: number, to: number) => ({
        data: metricRows.slice(from, to + 1),
        error: null,
        count: metricRows.length,
      }));
      api.limit = vi.fn(async () => ({data: externalRows, error: null}));
      return api;
    };
    return {
      inCalls,
      tables,
      supabase: {
        from: vi.fn((table: string) => {
          tables.push(table);
          return builder();
        }),
      },
    };
  }

  const FIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const INST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const today = new Date().toISOString().slice(0, 10);

  beforeEach(() => vi.mocked(getCashFlowSummary).mockClear());

  it('sem origem externa: mesmas consultas e números de sempre, sem detalhamento', async () => {
    const {inCalls, tables, supabase} = chain(
      [{entry_type: 'expense', line_status: 'pending', line_amount: 50, source_module: 'accounts_payable', due_date: '2999-01-20', movement_date: '2999-01-20'}],
      [],
    );
    const data = await getFinancialDashboardData(supabase as never, 'c1');
    expect(vi.mocked(getCashFlowSummary).mock.calls[0]).toEqual([supabase, 'c1', undefined]);
    expect(inCalls.find(([c]) => c === 'source_module')![1]).not.toContain('vehicle_financing');
    expect(tables).toEqual(['financial_cash_flow_lines']);
    expect(data.externalBreakdown).toBeUndefined();
    expect(data.proximosVencimentos.map((r) => r.id)).toEqual(['ap-1']);
  });

  it('com a origem do financiamento: totais, detalhamento e próximos vencimentos como no Fluxo de Caixa', async () => {
    const lineOpen = `vf:${FIN}:${INST}:open`;
    const {inCalls, supabase} = chain(
      [
        {entry_type: 'expense', line_status: 'pending', line_amount: 50, source_module: 'accounts_payable', due_date: '2999-01-20', movement_date: '2999-01-20'},
        {entry_type: 'expense', line_status: 'pending', line_amount: 3500, source_module: 'vehicle_financing', due_date: '2999-01-10', movement_date: '2999-01-10'},
        {entry_type: 'expense', line_status: 'overdue', line_amount: 3500, source_module: 'vehicle_financing', due_date: '2000-01-10', movement_date: '2000-01-10'},
        {entry_type: 'expense', line_status: 'paid', line_amount: 3400, source_module: 'vehicle_financing', due_date: today, movement_date: today},
      ],
      [{line_id: lineOpen, line_status: 'pending', source_module: 'vehicle_financing', due_date: '2999-01-10', line_amount: 3500, supplier: 'Banco', client: null}],
    );
    const data = await getFinancialDashboardData(supabase as never, 'c1', {externalSources: [financingCashFlowSource]});
    expect(vi.mocked(getCashFlowSummary).mock.calls[0]![2]).toEqual({externalSources: [financingCashFlowSource]});
    expect(inCalls.find(([c]) => c === 'source_module')![1]).toContain('vehicle_financing');
    expect(data.externalBreakdown).toEqual([
      {originLabel: 'Financiamento', aPagar: 7000, quantidadeAPagar: 2, vencidasAPagar: 3500, pagoMes: 3400},
    ]);
    expect(data.proximosVencimentos.map((r) => r.id)).toEqual([lineOpen, 'ap-1']);
    expect(data.proximosVencimentos[0]).toMatchObject({
      href: `/financeiro/financiamentos/contratos/${FIN}`,
      originLabel: 'Financiamento',
      personName: 'Banco',
    });
  });

  it('a página do Dashboard Financeiro passa a origem só com o módulo legível', () => {
    const source = read('app/(dashboard)/financeiro/dashboard/page.tsx');
    expect(source).toContain('getFinancingReadContext');
    expect(source).toContain('externalSources: [financingCashFlowSource]');
  });
});

const CANDIDATE: FinancingDuplicateCandidate = {
  financialEntryId: 'e1',
  entryDescription: 'Parcela caminhão',
  entryAmount: 3500,
  entryDueDate: '2026-03-10',
  entryStatus: 'paid',
  vehicleId: 'v1',
  vehiclePlate: 'ABC1D23',
  financingId: 'f1',
  financingTitle: 'Contrato 1',
  installmentId: 'i1',
  installmentNumber: 3,
  installmentCount: 48,
  installmentDueDate: '2026-03-10',
  installmentTotal: 3500,
};

describe('M2: planilha de conferência e aviso no Fluxo de Caixa', () => {
  it('uma linha por par, decisão em branco, situação em português', () => {
    const out = buildFinancingDuplicatesExport([CANDIDATE], false);
    expect(DUPLICATES_EXPORT_FILENAME_PREFIX).toBe('financiamentos-possiveis-duplicidades');
    expect(out.rows).toHaveLength(1);
    expect(out.rows![0]).toMatchObject({entryStatus: 'Paga', installment: '3/48', vehicle: 'ABC1D23', decision: '', action: ''});
    expect(out.kpis![1]!.value).toMatch(/completa/);
  });

  it('lista limitada é avisada; sem placa usa o id do veículo', () => {
    const out = buildFinancingDuplicatesExport([{...CANDIDATE, vehiclePlate: null}], true);
    expect(out.kpis![1]!.value).toMatch(/limitada/);
    expect(out.rows![0]!.vehicle).toBe('v1');
  });

  it('Fluxo de Caixa: aviso só com candidatos; falha vira "sem aviso"', () => {
    const source = read('app/(dashboard)/financeiro/fluxo-de-caixa/page.tsx');
    expect(source).toContain('.catch(() => null)');
    expect(source).toContain('duplicates && duplicates.candidates.length > 0');
    expect(read('features/cash-flow/components/cash-flow-list.tsx')).toContain('notice = null');
  });
});

describe('E4-B1: texto técnico do PostgreSQL nunca chega à tela', () => {
  it('constraint conhecida vira mensagem própria', () => {
    expect(
      mapFinancingRpcError(
        {code: '23514', message: 'new row for relation "vehicle_financing_vehicles" violates check constraint "vehicle_financing_vehicles_share_check"'},
        'x',
      ),
    ).toBe('Cada veículo precisa de percentual maior que 0 e até 100.');
  });

  it('constraint desconhecida, not-null e FK viram a genérica', () => {
    for (const message of [
      'new row for relation "vehicle_financings" violates check constraint "vehicle_financings_status_check"',
      'null value in column "title" of relation "vehicle_financings" violates not-null constraint',
      'insert or update on table "vehicle_financing_payments" violates foreign key constraint "vehicle_financing_payments_installment_fkey"',
      'conflicting key value violates exclusion constraint "qualquer_excl"',
    ]) {
      const out = mapFinancingRpcError({code: '23514', message}, 'x');
      expect(out).toBe(FINANCING_CONSTRAINT_GENERIC);
      expect(out).not.toMatch(/relation|constraint|vehicle_/);
    }
  });

  it('duplicidade técnica não vaza; número de contrato e mensagens das RPCs continuam', () => {
    expect(
      mapFinancingRpcError({code: '23505', message: 'duplicate key value violates unique constraint "idx_vehicle_financing_payments_idempotency"'}, 'x'),
    ).toBe('Este pagamento já foi registrado. Atualize a página.');
    expect(
      mapFinancingRpcError({code: '23505', message: 'duplicate key value violates unique constraint "idx_vehicle_financings_contract_number"'}, 'x'),
    ).toMatch(/mesmo credor/);
    expect(mapFinancingRpcError({code: '23P01', message: 'O veículo já está vinculado a outro contrato no período.'}, 'x')).toBe(
      'O veículo já está vinculado a outro contrato no período.',
    );
    expect(mapFinancingRpcError({code: '23514', message: 'A soma dos percentuais precisa ser 100%.'}, 'x')).toBe(
      'A soma dos percentuais precisa ser 100%.',
    );
    expect(isPostgresConstraintText('Pagamento maior que o saldo da parcela')).toBe(false);
  });

  it('nenhuma mensagem RAISE da 115 é confundida com texto técnico', () => {
    const sql = read('supabase/migrations/115_vehicle_financing.sql');
    const raised = [...sql.matchAll(/raise exception '([^']+)'/g)].map((m) => m[1]!);
    expect(raised.length).toBeGreaterThan(10);
    for (const text of raised) expect(isPostgresConstraintText(text), text).toBe(false);
  });
});

describe('E4-B2: leitura que falha não mostra o texto do PostgREST', () => {
  it('a mensagem tem só o contexto; o detalhe vai para o log do servidor', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let caught: unknown;
    try {
      failFinancingRead('Erro ao carregar o contrato', {
        code: '42P01',
        message: 'relation "public.vehicle_financings" does not exist',
      });
    } catch (error) {
      caught = error;
    }
    expect((caught as Error).message).toBe('Erro ao carregar o contrato. Tente de novo em instantes.');
    expect((caught as Error).message).not.toMatch(/relation|vehicle_financings/);
    expect(log).toHaveBeenCalledWith('[vehicle-financing] leitura falhou', {
      context: 'Erro ao carregar o contrato',
      code: '42P01',
      message: 'relation "public.vehicle_financings" does not exist',
    });
    log.mockRestore();
  });

  it('as consultas do módulo não interpolam error.message em erros lançados', () => {
    for (const file of [
      'features/vehicle-financing/queries/financing-queries.ts',
      'features/vehicle-financing/queries/financing-cost-queries.ts',
    ]) {
      const code = read(file);
      expect(code, file).not.toMatch(/throw new Error\(`[^`]*\$\{[^}]*message/);
      expect(code, file).toContain("from './read-failure'");
    }
  });
});

describe('B1 da etapa 5: migration 117 e reversão', () => {
  const m117 = read('supabase/migrations/117_vehicle_financing_soft_delete_isolation.sql');
  const rollback = read('database/rollback/financiamentos-117.sql');

  it('117 só recusa fora de READ COMMITTED e em empresa que usa o módulo', () => {
    expect(m117).toContain("current_setting('transaction_isolation') in ('repeatable read', 'serializable')");
    expect(m117).toContain("m.module_code = 'vehicle_financing'");
    expect(m117).toContain('from public.vehicle_financings f');
    expect(m117).toContain("errcode = '55000'");
    // a checagem da 116 continua igual
    expect(m117).toContain("errcode = '23503'");
    expect(m117).toContain('from public, anon, authenticated, service_role');
  });

  it('117 não altera dados, não habilita o módulo e não tem begin/commit próprio', () => {
    const code = m117.replace(/--.*$/gm, '');
    expect(code).not.toMatch(/\b(insert|update|delete)\b\s+(into|from|public\.)/i);
    expect(code).not.toMatch(/company_enabled_modules\s*\(/i);
    expect(code).not.toMatch(/^\s*(begin|commit)\s*;/im);
  });

  it('a reversão volta à função da 116 (sem a recusa por isolamento)', () => {
    expect(rollback).not.toContain('transaction_isolation');
    expect(rollback).toContain("errcode = '23503'");
    expect(rollback).toMatch(/^begin;/m);
    expect(rollback).toMatch(/^commit;/m);
    const m116 = read('supabase/migrations/116_vehicle_financing_cash_flow_protections.sql');
    const body = (sql: string) =>
      /create or replace function public\.vehicle_financing_guard_vehicle_soft_delete\(\)[\s\S]*?\$\$;/
        .exec(sql)![0]
        .replace(/\r\n/g, '\n');
    expect(body(rollback)).toBe(body(m116));
  });
});

describe('Auditoria do PR #30 — M2: Contas a Pagar (sem financiamentos) no Executivo', () => {
  it('rótulo explícito, montado sobre o título genérico da tela', async () => {
    const {EXECUTIVE_ACCOUNTS_PAYABLE_TITLE_WITHOUT_FINANCING} = await import('../model/report-export');
    expect(EXECUTIVE_ACCOUNTS_PAYABLE_TITLE_WITHOUT_FINANCING).toBe(
      'Saldo em aberto — Contas a Pagar (sem financiamentos)',
    );
  });

  it('a grade usa o título genérico por padrão e só troca o rótulo', () => {
    const grid = read('features/organization/dashboard/components/executive-kpi-grid.tsx');
    expect(grid).toContain('accountsPayableTitle = EXECUTIVE_OPEN_BALANCE_LABELS.accountsPayableTitle');
    expect(grid).toContain('title={accountsPayableTitle}');
    expect(grid).toContain('value={formatCurrencyBr(kpis.accountsPayable)}');
  });

  it('a página aplica o rótulo só com financiamentos legíveis, na tela e na exportação', () => {
    const page = read('app/(dashboard)/dashboard/page.tsx');
    expect(page).toMatch(
      /accountsPayableTitle=\{\s*financingContext\.canRead \? EXECUTIVE_ACCOUNTS_PAYABLE_TITLE_WITHOUT_FINANCING : undefined\s*\}/,
    );
    expect(page).toContain('accountsPayableTitle: EXECUTIVE_ACCOUNTS_PAYABLE_TITLE_WITHOUT_FINANCING,');
    // Sem financiamentos legíveis, a barra de exportação original segue sem título novo.
    expect(page).toContain('payload={buildExecutiveDashboardExportPayload({core, filterOptions})}');
  });
});

describe('Auditoria do PR #30 — M1: procedimento da data de corte', () => {
  const doc = read('docs/financiamentos/procedimento-duplicidades.md');

  it('adota a opção 3 com as quatro regras', () => {
    expect(doc).toContain('opção 3');
    expect(doc).toMatch(/Parcelas anteriores à data de corte \*\*não\*\* são cadastradas no módulo/);
    expect(doc).toMatch(/pagas ou não, \*\*permanecem como estão\*\*/);
    expect(doc).toMatch(/Pagamentos que já ocorreram \*\*não\*\* são registrados de novo no módulo/);
    expect(doc).toContain('Cadastrar parcelas anteriores ao corte (retroativo)');
    expect(doc).toContain('Registrar de novo no módulo um pagamento que já ocorreu');
  });

  it('não orienta mais registrar no módulo pagamento feito em Contas a Pagar', () => {
    expect(doc).not.toMatch(/registrar o pagamento dessa parcela/i);
    expect(doc).not.toMatch(/Estornar a conta manual/);
  });

  it('a planilha de conferência repete a regra da data de corte', () => {
    const out = buildFinancingDuplicatesExport([CANDIDATE], false);
    const rule = out.kpis!.find((k) => k.label === 'Como decidir')!.value;
    expect(rule).toMatch(/data de corte/);
    expect(rule).toMatch(/nunca registrar o pagamento de novo/);
  });

  it('o roteiro testa a data de corte e o rótulo do Executivo', () => {
    const roteiro = read('docs/financiamentos/roteiro-homologacao.md');
    expect(roteiro).toContain('## 9. Duplicidades e data de corte (M2)');
    expect(roteiro).toContain('Contas a Pagar (sem financiamentos)');
    expect(roteiro).toContain('## 13a. Casos complementares');
  });
});
