// Prontidão comercial — M1: a exportação da Rentabilidade por Veículo leva as
// colunas de financiamento da tela; e a cor do card de vencidas segue a
// severidade do alerta. Gera de fato o XLSX e o CSV e relê a planilha.
import * as XLSX from 'xlsx';
import {describe, expect, it} from 'vitest';

import {buildRankingExportPayload} from '@/features/analytics-nav/utils/related-insights';
import {
  analyticsPayloadToCsv,
  analyticsPayloadToXlsx,
  applyAnalyticsExportSupplement,
} from '@/features/analytics-nav/utils/export-analytics';

import {buildOverdueFinancingAlert, overdueFinancingSeverity} from '../model/dre-financing';
import {formatCents} from '../model/format';
import {buildProfitabilityFinancingExport} from '../model/report-export';
import type {ProfitabilityFinancingColumns} from '../queries/financing-cost-queries';

/** Números da homologação (2026, HML-1A01), os mesmos da tela em produção. */
const HML: ProfitabilityFinancingColumns = {
  rows: [
    {
      vehicleId: 'v1',
      label: 'HML-1A01',
      revenueCents: 3_232_000,
      operationalProfitCents: 2_678_300,
      financialCostCents: 4_847_335,
      allocatedCents: 1_374_422,
      unallocatedCents: 3_472_913,
      resultAfterFinancingCents: -2_169_035,
      marginAfterFinancingPercent: -67.11076732673267,
      totalCostPerKmCents: 3_700.0213,
      amortizationCents: 5_613_234,
      paidAmortizationCents: 769_067,
      cashReferencePerKmCents: 7_164.7734,
    },
  ],
  totals: {
    financialCostCents: 4_847_335,
    allocatedCents: 1_374_422,
    unallocatedCents: 3_472_913,
    amortizationCents: 5_613_234,
    paidAmortizationCents: 769_067,
    noVehicleCents: 0,
  },
  includesUnallocated: true,
  partialMonths: false,
};

const BASE = buildRankingExportPayload({
  title: 'Rentabilidade por Veículo',
  kpis: [{label: 'Receita', value: 'R$ 144.110,00'}],
  columns: [
    {id: 'name', header: 'Veículo'},
    {id: 'profit', header: 'Lucro'},
  ],
  rows: [{name: 'HML-1A01', profit: 26_783}],
});

async function sheet(payload: ReturnType<typeof applyAnalyticsExportSupplement>): Promise<unknown[][]> {
  const buffer = await analyticsPayloadToXlsx(payload);
  const book = XLSX.read(new Uint8Array(buffer), {type: 'array'});
  return XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]!]!, {header: 1, defval: null});
}

describe('M1: exportação da Rentabilidade por Veículo com financiamento', () => {
  it('sem módulo/permissão (estado nulo) ou sem linhas: a exportação é a de sempre', () => {
    expect(buildProfitabilityFinancingExport(null)).toBeNull();
    expect(buildProfitabilityFinancingExport({kind: 'ok', data: {...HML, rows: []}})).toBeNull();
    expect(applyAnalyticsExportSupplement(BASE, buildProfitabilityFinancingExport(null))).toBe(BASE);
  });

  it('as colunas da tela saem como números, nas mesmas unidades', () => {
    const supplement = buildProfitabilityFinancingExport({kind: 'ok', data: HML})!;
    const [table, notes] = supplement.sections!;
    expect(table!.columns.map((c) => c.header)).toEqual([
      'Veículo',
      'Lucro Operacional (R$)',
      'Custo financeiro (R$)',
      'Rateado às viagens (R$)',
      'Não rateado (R$)',
      'Resultado após custos financeiros (R$)',
      'Margem após custos financeiros (%)',
      'Custo total/km (R$)',
      'Amortização programada (R$)',
      'Amortização paga (R$)',
      'Parcelas programadas/km (ref.) (R$)',
    ]);
    expect(table!.rows[0]).toEqual({
      vehicle: 'HML-1A01',
      profit: 26_783,
      financial: 48_473.35,
      allocated: 13_744.22,
      unallocated: 34_729.13,
      result: -21_690.35,
      margin: -67.1,
      costPerKm: 37.0002,
      amortization: 56_132.34,
      paidAmortization: 7_690.67,
      cashPerKm: 71.6477,
    });
    expect(notes!.rows[0]).toMatchObject({line: 'Total do custo financeiro no período', value: 48_473.35});
    expect(supplement.kpis).toEqual([{label: 'Custo financeiro dos financiamentos', value: formatCents(4_847_335)}]);
  });

  it('XLSX: a planilha relida traz a seção de financiamento depois da tabela atual, que não muda', async () => {
    const payload = applyAnalyticsExportSupplement(BASE, buildProfitabilityFinancingExport({kind: 'ok', data: HML}));
    const rows = await sheet(payload);
    const flat = rows.map((r) => r.filter((c) => c !== null));
    expect(flat).toContainEqual(['HML-1A01', 26_783]);
    expect(flat).toContainEqual(['Financiamentos: custo financeiro por veículo']);
    expect(flat).toContainEqual([
      'HML-1A01',
      26_783,
      48_473.35,
      13_744.22,
      34_729.13,
      -21_690.35,
      -67.1,
      37.0002,
      56_132.34,
      7_690.67,
      71.6477,
    ]);
    expect(flat).toContainEqual(['Custo financeiro dos financiamentos', formatCents(4_847_335)]);
  });

  it('CSV: sem coluna deslocada (observações com vírgula ficam entre aspas)', () => {
    const payload = applyAnalyticsExportSupplement(BASE, buildProfitabilityFinancingExport({kind: 'ok', data: HML}));
    const csv = analyticsPayloadToCsv(payload);
    const lines = csv.split(/\r?\n/);
    const line = lines.find((l) => l.startsWith('HML-1A01;26783;48473.35'));
    expect(line?.split(';')).toHaveLength(11);
    const total = lines.find((l) => l.startsWith('Total do custo financeiro'));
    // A observação tem vírgula (R$ 13.744,22): vai entre aspas, numa coluna só.
    expect(total).toBe(`Total do custo financeiro no período;48473.35;"Rateado ${formatCents(1_374_422)} · não rateado ${formatCents(3_472_913)}"`);
  });

  it('filtro de centro de custo e falha de leitura viram uma linha de aviso', () => {
    const cc = buildProfitabilityFinancingExport({kind: 'cost-center'})!;
    expect(cc.sections![0]!.rows[0]!.line).toMatch(/centro de custo/);
    const err = buildProfitabilityFinancingExport({kind: 'error'})!;
    expect(err.sections![0]!.rows[0]!.line).toMatch(/Não foi possível carregar/);
  });

  it('filtro de cliente/rota/motorista e mês cortado entram como observação, como na tela', () => {
    const filtered = buildProfitabilityFinancingExport({kind: 'ok', data: {...HML, includesUnallocated: false}})!;
    expect(filtered.sections![1]!.rows.map((r) => r.line)).toContain(
      'Com filtro de cliente, rota ou motorista, entra só a parte rateada às viagens filtradas.',
    );
    const partial = buildProfitabilityFinancingExport({kind: 'ok', data: {...HML, partialMonths: true}})!;
    expect(partial.sections![1]!.rows.some((r) => String(r.line).startsWith('O período corta algum mês ao meio'))).toBe(true);
  });
});

describe('cor do card "Parcelas vencidas" = severidade do alerta', () => {
  const money = (c: number) => `R$ ${c}`;
  it.each([
    ['2026-12-01', '2026-12-07', 'warning', 'warning'],
    ['2026-11-07', '2026-12-07', 'warning', 'warning'],
    ['2026-11-06', '2026-12-07', 'critical', 'destructive'],
    ['2026-07-20', '2026-12-07', 'critical', 'destructive'],
    [null, '2026-12-07', 'critical', 'destructive'],
  ] as const)('mais antiga %s, hoje %s: card %s, alerta %s', (oldest, today, card, alert) => {
    expect(overdueFinancingSeverity(oldest, today)).toBe(card);
    expect(buildOverdueFinancingAlert({count: 1, cents: 100, oldestDueDate: oldest}, money, '/x', today)!.variant).toBe(alert);
  });

  it('sem a data de hoje: Crítico (como o alerta)', () => {
    expect(overdueFinancingSeverity('2026-12-01')).toBe('critical');
  });
});
