// Fechamento do módulo: exportações (pendência da homologação). Gera de fato os
// arquivos (XLSX e CSV) do DRE e do Dashboard Executivo com o cenário da
// homologação, pelo mesmo caminho da tela (motor → suplemento → payload →
// arquivo), e relê a planilha. Nada é baixado nem lido de produção.
import * as XLSX from 'xlsx';
import {describe, expect, it} from 'vitest';

import type {AnalyticsExportPayload} from '@/features/analytics-nav/types';
import {
  analyticsPayloadToCsv,
  analyticsPayloadToXlsx,
  applyAnalyticsExportSupplement,
} from '@/features/analytics-nav/utils/export-analytics';

import {
  buildDashboardFinancingPeriod,
  buildDashboardFinancingPosition,
  buildDreFinancing,
  type FinancingLedgerInput,
} from '../model/dre-financing';
import {buildDashboardFinancingExport, buildDreFinancingExport} from '../model/report-export';
import type {FinancingInstallmentView, FinancingPaymentView} from '../model/view-types';
import {allocateFinancingCostByMonthlyMileage, costsFromVehicleFigures} from '../services/mileage-allocation';
import {computeMonthlyFigures, splitFiguresByVehicle} from '../services/monthly-figures';
import {buildPriceSchedule} from '../services/schedule';

const TODAY = '2026-12-07';
const OPERATING_PROFIT = 18_107.3; // Lucro Operacional da DRE Jun–Dez/2026 na homologação (reais)

function scenario() {
  const schedule = buildPriceSchedule({
    financedCents: 52_000_000,
    rate: 0.0139,
    ratePeriod: 'monthly',
    installmentCount: 48,
    firstDueDate: '2026-06-20',
    chargesPerInstallmentCents: 2_500,
    contractedPaymentCents: 1_491_867,
  });
  const installments = schedule.map((r) => {
    const paid = r.number === 1 ? r.totalCents : 0;
    return {
      id: `i${r.number}`,
      financingId: 'F',
      number: r.number,
      dueDate: r.dueDate,
      principalCents: r.principalCents,
      interestCents: r.interestCents,
      chargesCents: r.chargesCents,
      totalCents: r.totalCents,
      compositionSource: r.compositionSource,
      status: paid ? 'paid' : 'pending',
      paidTotalCents: paid,
      appliedInterestCents: paid ? r.interestCents! : 0,
      appliedPrincipalCents: paid ? r.principalCents! : 0,
      appliedChargesCents: paid ? r.chargesCents : 0,
      notes: null,
      cancelledAt: null,
      openCents: r.totalCents - paid,
      isOverdue: false,
      daysOverdue: 0,
      hasValidPayment: paid > 0,
    } as FinancingInstallmentView;
  });
  const payment = {
    id: 'p1',
    installmentId: 'i1',
    kind: 'payment',
    reversesPaymentId: null,
    paymentDate: '2026-06-20',
    amountCents: 1_494_367,
    lateChargesCents: 0,
    appliedInterestCents: 722_800,
    appliedPrincipalCents: 769_067,
    appliedChargesCents: 2_500,
    unappliedCents: 0,
  } as FinancingPaymentView;
  const links = [{financingId: 'F', vehicleId: 'v1', sharePercent: 100, startDate: '2026-05-20', endDate: null}];
  const ledger: FinancingLedgerInput = {
    contracts: [{id: 'F', status: 'active', financedCents: 52_000_000, installmentCents: 1_494_367}],
    installments,
    payments: [payment],
    links,
  };
  const monthly = computeMonthlyFigures({
    financings: [{id: 'F', status: 'active', deletedAt: null, financedAmountCents: 52_000_000}],
    installments,
    payments: [payment],
  });
  const figures = splitFiguresByVehicle(monthly, links);
  const financial = allocateFinancingCostByMonthlyMileage({basis: 'financial_cost', costs: costsFromVehicleFigures(figures, 'financial_cost'), trips: []});
  const late = allocateFinancingCostByMonthlyMileage({
    basis: 'financial_cost',
    costs: costsFromVehicleFigures(figures, 'financial_cost').map((c, k) => ({...c, amountCents: figures[k]!.lateChargesCents})),
    trips: [],
  });
  const dre = buildDreFinancing({
    filters: {dateFrom: '2026-06-01', dateTo: '2026-12-31'},
    trips: [],
    financial,
    late,
    figures,
    ledger,
    vehicleBranches: new Map(),
  });
  const position = buildDashboardFinancingPosition({
    ledger,
    balances: new Map([['F', {outstandingPrincipalCents: 52_000_000 - 769_067, remainingNominalCents: 47 * 1_494_367}]]),
    filters: {},
    vehicleBranches: new Map(),
    today: TODAY,
  });
  return {dre, position};
}

const BASE: AnalyticsExportPayload = {
  title: 'DRE Gerencial',
  columns: [{id: 'line', header: 'Linha'}, {id: 'value', header: 'Valor'}],
  rows: [{line: 'Lucro Operacional', value: OPERATING_PROFIT}],
  kpis: [{label: 'Lucro Operacional', value: 'R$ 18.107,30'}],
};

async function readBack(payload: AnalyticsExportPayload): Promise<unknown[][]> {
  const buffer = await analyticsPayloadToXlsx(payload);
  const book = XLSX.read(new Uint8Array(buffer), {type: 'array'});
  return XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]!]!, {header: 1, defval: null});
}

const rowOf = (matrix: unknown[][], label: string) => matrix.find((r) => r[0] === label);

describe('exportação da DRE (Excel e CSV) com o cenário da homologação', () => {
  it('planilha relida: custo financeiro, resultado, amortização paga × programada e caixa', async () => {
    const {dre} = scenario();
    const supplement = buildDreFinancingExport({kind: 'ok', figures: dre}, OPERATING_PROFIT);
    const payload = applyAnalyticsExportSupplement(BASE, supplement);
    const sheet = await readBack(payload);

    // Linha original da DRE preservada, antes do financiamento.
    expect(sheet.filter((r) => r[0] === 'Lucro Operacional').map((r) => r[1])).toEqual(['R$ 18.107,30', OPERATING_PROFIT]);
    expect(sheet.some((r) => r[0] === 'Financiamentos')).toBe(true);
    expect(rowOf(sheet, 'Amortização paga no período')?.[1]).toBe(7_690.67);
    expect(rowOf(sheet, 'Amortização programada no período')?.[1]).toBe(56_132.34);
    expect(rowOf(sheet, 'Pagamentos de financiamento no período (caixa)')?.[1]).toBe(14_943.67);
    const numbers = sheet.filter((r) => typeof r[1] === 'number').map((r) => r[1]);
    expect(numbers).toContain(48_473.35); // juros e encargos
    expect(numbers).toContain(-30_366.05); // resultado após o custo financeiro
  });

  it('CSV traz as mesmas linhas', () => {
    const {dre} = scenario();
    const csv = analyticsPayloadToCsv(applyAnalyticsExportSupplement(BASE, buildDreFinancingExport({kind: 'ok', figures: dre}, OPERATING_PROFIT)));
    expect(csv).toContain('Amortização paga no período');
    expect(csv).toContain('7690.67');
    expect(csv).toContain('56132.34');
    expect(csv).toContain('-30366.05');
  });
});

describe('exportação do Dashboard Executivo com o cenário da homologação', () => {
  it('planilha relida: saldo devedor, vencidas (com a mais antiga) e período', async () => {
    const {dre, position} = scenario();
    const period = buildDashboardFinancingPeriod(dre, {totalCosts: 5_547, totalKm: 1_460});
    const supplement = buildDashboardFinancingExport({kind: 'ok', position, period, costCenterFilter: false}, false);
    const sheet = await readBack(applyAnalyticsExportSupplement({...BASE, title: 'Dashboard Executivo'}, supplement));

    expect(rowOf(sheet, 'Saldo devedor (R$)')?.[1]).toBe(512_309.33);
    expect(rowOf(sheet, 'Parcelas vencidas (R$)')?.slice(1)).toEqual([74_718.35, '5 em aberto; a mais antiga venceu em 20/07/2026']);
    expect(rowOf(sheet, 'Amortização paga (R$)')?.[1]).toBe(7_690.67);
    expect(rowOf(sheet, 'Amortização programada (R$)')?.[1]).toBe(56_132.34);
    expect(rowOf(sheet, 'Juros e encargos (R$)')?.[1]).toBe(48_473.35);
  });

  it('falha na leitura: o arquivo sai com o aviso e sem números de financiamento', async () => {
    const sheet = await readBack(applyAnalyticsExportSupplement({...BASE, title: 'Dashboard Executivo'}, buildDashboardFinancingExport(null, true)));
    expect(sheet.flat().some((c) => typeof c === 'string' && c.includes('Financiamentos'))).toBe(true);
    expect(rowOf(sheet, 'Saldo devedor (R$)')).toBeUndefined();
  });

  it('empresa sem contratos: exportação idêntica à de antes', async () => {
    const payload = applyAnalyticsExportSupplement(BASE, buildDashboardFinancingExport({kind: 'none'}, false));
    expect(payload).toBe(BASE);
  });
});
