import {describe, expect, it} from 'vitest';

import * as engine from '../index';
import {
  buildContractSchedule,
  buildCreditorSchedule,
  buildDueDates,
  buildPriceSchedule,
  buildSacSchedule,
  buildUnknownCompositionSchedule,
  computePricePaymentCents,
  FinancingScheduleError,
  resolveMonthlyRate,
  validateSchedule,
} from '../services/schedule';
import type {ScheduleInstallment} from '../types';

const sum = (values: number[]) => values.reduce((s, v) => s + v, 0);
const monthly = (rate: number) => ({rate, ratePeriod: 'monthly'});
const code = (fn: () => unknown) => {
  try {
    fn();
    return 'OK';
  } catch (error) {
    return error instanceof FinancingScheduleError ? error.code : String(error);
  }
};

/** Invariantes de qualquer cronograma Price calculado. */
function expectPriceInvariants(rows: ScheduleInstallment[], financedCents: number, paymentCents: number, charges = 0) {
  expect(sum(rows.map((r) => r.principalCents!))).toBe(financedCents);
  let balance = financedCents;
  for (const r of rows) {
    expect(r.principalCents! + r.interestCents! + r.chargesCents).toBe(r.totalCents);
    expect(r.interestCents!).toBeGreaterThanOrEqual(0);
    expect(r.totalCents).toBeLessThanOrEqual(paymentCents + charges);
    balance -= r.principalCents!;
  }
  expect(balance).toBe(0);
}

describe('taxa: só mensal, sem conversão, sem período ausente', () => {
  it('aceita taxa mensal (inclusive zero)', () => {
    expect(resolveMonthlyRate(0.015, 'monthly')).toBe(0.015);
    expect(resolveMonthlyRate(0, 'monthly')).toBe(0);
  });

  it('recusa anual, diária, período ausente, taxa ausente ou inválida — nada é convertido', () => {
    expect(code(() => resolveMonthlyRate(0.24, 'yearly'))).toBe('RATE_PERIOD_NOT_MONTHLY');
    expect(code(() => resolveMonthlyRate(0.0005, 'daily'))).toBe('RATE_PERIOD_NOT_MONTHLY');
    expect(code(() => resolveMonthlyRate(0.015, null))).toBe('RATE_PERIOD_REQUIRED');
    expect(code(() => resolveMonthlyRate(0.015, undefined))).toBe('RATE_PERIOD_REQUIRED');
    expect(code(() => resolveMonthlyRate(0.015, ''))).toBe('RATE_PERIOD_REQUIRED');
    expect(code(() => resolveMonthlyRate(null, 'monthly'))).toBe('RATE_REQUIRED');
    expect(code(() => resolveMonthlyRate(-0.01, 'monthly'))).toBe('INVALID_INPUT');
    expect(code(() => resolveMonthlyRate(Number.NaN, 'monthly'))).toBe('INVALID_INPUT');
    expect(code(() => resolveMonthlyRate('0.015', 'monthly'))).toBe('INVALID_INPUT');
  });

  it('nenhum caminho calcula com taxa não mensal: Price, SAC, valor da parcela e ponto único', () => {
    const base = {financedCents: 12_000_000, installmentCount: 48, firstDueDate: '2026-02-10'};
    for (const ratePeriod of ['yearly', 'daily', null, 'MONTHLY', 'mensal']) {
      const input = {...base, rate: 0.24, ratePeriod};
      expect(code(() => buildPriceSchedule(input))).not.toBe('OK');
      expect(code(() => buildSacSchedule(input))).not.toBe('OK');
      expect(code(() => computePricePaymentCents(input))).not.toBe('OK');
      expect(
        code(() => buildContractSchedule({...input, amortizationSystem: 'price', installmentCents: 391_222})),
      ).not.toBe('OK');
    }
    // Objeto sem ratePeriod (ex.: chamada antiga com só a taxa) também é recusado.
    const legacy = {...base, rate: 0.015} as unknown as Parameters<typeof buildPriceSchedule>[0];
    expect(code(() => buildPriceSchedule(legacy))).toBe('RATE_PERIOD_REQUIRED');
  });

  it('não exporta função que calcule parcela a partir de uma taxa solta', () => {
    expect('pricePaymentCents' in engine).toBe(false);
    expect('pricePayment' in engine).toBe(false);
  });
});

describe('Price: parcela fixa, juros da última absorvem os centavos', () => {
  it('exemplo do planejamento: 48 × R$ 3.525,00, total R$ 169.200,00, juros R$ 49.200,00', () => {
    const rows = buildPriceSchedule({financedCents: 12_000_000, ...monthly(0.015), installmentCount: 48, firstDueDate: '2026-01-10'});
    expect(computePricePaymentCents({financedCents: 12_000_000, ...monthly(0.015), installmentCount: 48})).toBe(352_500);
    expect(rows.every((r) => r.totalCents === 352_500)).toBe(true);
    expect(rows.slice(0, 3).map((r) => [r.interestCents, r.principalCents])).toEqual([
      [180_000, 172_500],
      [177_413, 175_087],
      [174_786, 177_714],
    ]);
    expect(rows[47]).toMatchObject({principalCents: 347_292, interestCents: 5_208, totalCents: 352_500, roundingAdjustmentCents: -1});
    expect(sum(rows.map((r) => r.totalCents))).toBe(16_920_000);
    expect(sum(rows.map((r) => r.interestCents!))).toBe(4_920_000);
    expectPriceInvariants(rows, 12_000_000, 352_500);
  });

  it('R$ 3.000, 1%, 3x: todas as parcelas R$ 1.020,07; a última ajusta os juros (+1 centavo)', () => {
    const rows = buildPriceSchedule({financedCents: 300_000, ...monthly(0.01), installmentCount: 3, firstDueDate: '2026-01-10'});
    expect(rows.map((r) => [r.dueDate, r.principalCents, r.interestCents, r.totalCents])).toEqual([
      ['2026-01-10', 99_007, 3_000, 102_007],
      ['2026-02-10', 99_997, 2_010, 102_007],
      ['2026-03-10', 100_996, 1_011, 102_007],
    ]);
    expect(rows[2]!.roundingAdjustmentCents).toBe(1);
    expectPriceInvariants(rows, 300_000, 102_007);
  });

  it('contratos que geram arredondamento: parcela fixa, nunca acima do contratado, saldo zera', () => {
    // [financiado, taxa, parcelas, resíduo esperado na última parcela (centavos)]
    const cases: [number, number, number, number][] = [
      [5_000_000, 0.0199, 60, 27],
      [12_345_678, 0.0087, 36, Number.NaN],
      [99_999, 0.03, 7, 5],
      [1_000_000, 0.012, 1, 0],
      [3_333_333, 0.0149, 72, 126],
      [100_001, 0.0001, 12, 1],
      // Prazo longo: a fração de centavo da parcela arredondada para cima
      // capitaliza em 360 meses (juros da última R$ 24,61 acima de saldo × taxa).
      [25_000_000, 0.0099, 360, 2_461],
    ];
    for (const [pv, rate, n, expected] of cases) {
      const payment = computePricePaymentCents({financedCents: pv, ...monthly(rate), installmentCount: n});
      const rows = buildPriceSchedule({financedCents: pv, ...monthly(rate), installmentCount: n, firstDueDate: '2026-03-31'});
      expect(rows).toHaveLength(n);
      expect(rows.every((r) => r.totalCents === payment)).toBe(true);
      if (!Number.isNaN(expected)) expect(rows[n - 1]!.roundingAdjustmentCents).toBe(expected);
      expectPriceInvariants(rows, pv, payment);
    }
  });

  it('se o saldo antes da última passar da parcela contratada, recusa em vez de ultrapassar o valor', () => {
    // Parcela calculada (arredondada para cima) R$ 707,06 passa; a contratada
    // pelo credor 1 centavo abaixo (R$ 707,05) deixa saldo final R$ 708,34.
    const base = {financedCents: 25_000_000, ...monthly(0.0001), installmentCount: 360, firstDueDate: '2026-01-10'};
    expect(code(() => buildPriceSchedule(base))).toBe('OK');
    expect(code(() => buildPriceSchedule({...base, contractedPaymentCents: 70_705}))).toBe('ROUNDING_DRIFT');
    expect(
      code(() => buildPriceSchedule({financedCents: 100_001, ...monthly(0.0001), installmentCount: 12, firstDueDate: '2026-01-10', contractedPaymentCents: 8_338})),
    ).toBe('ROUNDING_DRIFT');
  });

  it('usa o valor contratado da parcela (até 1 centavo do cálculo); diferença maior exige o credor', () => {
    const base = {financedCents: 300_000, ...monthly(0.01), installmentCount: 3, firstDueDate: '2026-01-10'};
    const contracted = buildPriceSchedule({...base, contractedPaymentCents: 102_008});
    expect(contracted.every((r) => r.totalCents === 102_008)).toBe(true);
    expectPriceInvariants(contracted, 300_000, 102_008);
    expect(code(() => buildPriceSchedule({...base, contractedPaymentCents: 102_010}))).toBe('CONTRACTED_PAYMENT_MISMATCH');
    // O ponto único usa o valor contratado do contrato (installment_amount).
    const viaContract = buildContractSchedule({
      amortizationSystem: 'price',
      financedCents: 300_000,
      installmentCents: 102_006,
      installmentCount: 3,
      firstDueDate: '2026-01-10',
      ...monthly(0.01),
    });
    expect(viaContract.every((r) => r.totalCents === 102_006)).toBe(true);
    expectPriceInvariants(viaContract, 300_000, 102_006);
  });

  it('com encargos fixos: total = parcela + encargos, encargos separados de juros', () => {
    const rows = buildPriceSchedule({
      financedCents: 300_000,
      ...monthly(0.01),
      installmentCount: 3,
      firstDueDate: '2026-01-10',
      chargesPerInstallmentCents: 1_500,
    });
    expect(rows.every((r) => r.totalCents === 103_507 && r.chargesCents === 1_500)).toBe(true);
    expectPriceInvariants(rows, 300_000, 102_007, 1_500);
  });

  it('taxa zero: sem juros inventados; a última fica menor ou igual à contratada', () => {
    const rows = buildPriceSchedule({financedCents: 100_000, ...monthly(0), installmentCount: 3, firstDueDate: '2026-01-05'});
    expect(rows.map((r) => [r.principalCents, r.interestCents, r.totalCents])).toEqual([
      [33_334, 0, 33_334],
      [33_334, 0, 33_334],
      [33_332, 0, 33_332],
    ]);
    expectPriceInvariants(rows, 100_000, 33_334);
  });
});

describe('SAC (regra mantida)', () => {
  it('amortização constante e juros decrescentes (R$ 3.000, 1%, 3x)', () => {
    const rows = buildSacSchedule({financedCents: 300_000, ...monthly(0.01), installmentCount: 3, firstDueDate: '2026-01-20'});
    expect(rows.map((r) => [r.principalCents, r.interestCents, r.totalCents])).toEqual([
      [100_000, 3_000, 103_000],
      [100_000, 2_000, 102_000],
      [100_000, 1_000, 101_000],
    ]);
    expect(rows.every((r) => r.compositionSource === 'computed_sac' && r.roundingAdjustmentCents === undefined)).toBe(true);
  });

  it('divisão não exata: a última amortização absorve os centavos e o saldo zera', () => {
    for (const [pv, rate, n] of [[100_000, 0.02, 3], [12_345_678, 0.0101, 47], [99_999, 0.015, 360]] as const) {
      const rows = buildSacSchedule({financedCents: pv, ...monthly(rate), installmentCount: n, firstDueDate: '2026-01-20'});
      expect(sum(rows.map((r) => r.principalCents!))).toBe(pv);
      expect(new Set(rows.slice(0, n - 1).map((r) => r.principalCents)).size).toBe(1);
      expect(rows.every((r) => r.principalCents! + r.interestCents! === r.totalCents)).toBe(true);
    }
  });
});

describe('composição do credor e composição desconhecida', () => {
  const creditorRows = [
    {number: 1, dueDate: '2026-01-10', principalCents: 99_000, interestCents: 3_007, totalCents: 102_007},
    {number: 2, dueDate: '2026-02-10', principalCents: 100_000, interestCents: 2_007, totalCents: 102_007},
    {number: 3, dueDate: '2026-03-10', principalCents: 101_000, interestCents: 1_007, totalCents: 102_007},
  ];

  it('composição do credor prevalece sobre a simulação, mesmo com taxa mensal disponível', () => {
    const rows = buildContractSchedule({
      amortizationSystem: 'price',
      financedCents: 300_000,
      installmentCents: 102_007,
      installmentCount: 3,
      firstDueDate: '2026-01-10',
      ...monthly(0.01),
      creditorSchedule: creditorRows,
    });
    expect(rows.map((r) => [r.principalCents, r.interestCents, r.compositionSource])).toEqual([
      [99_000, 3_007, 'informed'],
      [100_000, 2_007, 'informed'],
      [101_000, 1_007, 'informed'],
    ]);
    expect(validateSchedule(rows, {installmentCount: 3, firstDueDate: '2026-01-10', financedCents: 300_000, amortizationSystem: 'price'})).toEqual([]);
  });

  it('sem taxa mensal: só a composição do credor é aceita para Price/SAC — nunca cai para estimativa', () => {
    const base = {financedCents: 300_000, installmentCents: 102_007, installmentCount: 3, firstDueDate: '2026-01-10'};
    expect(code(() => buildContractSchedule({...base, amortizationSystem: 'price', rate: 0.12, ratePeriod: 'yearly'}))).toBe('RATE_PERIOD_NOT_MONTHLY');
    expect(code(() => buildContractSchedule({...base, amortizationSystem: 'sac', rate: null, ratePeriod: null}))).toBe('RATE_REQUIRED');
    expect(
      buildContractSchedule({...base, amortizationSystem: 'price', rate: 0.12, ratePeriod: 'yearly', creditorSchedule: creditorRows}).every(
        (r) => r.compositionSource === 'informed',
      ),
    ).toBe(true);
  });

  it('sistema desconhecido ou outro, sem credor: só o total, juros e principal nulos', () => {
    const rows = buildContractSchedule({
      amortizationSystem: 'unknown',
      financedCents: 500_000,
      installmentCents: 300_000,
      installmentCount: 2,
      firstDueDate: '2026-01-15',
      rate: null,
      ratePeriod: null,
    });
    expect(rows.every((r) => r.compositionSource === 'unknown' && r.principalCents === null && r.interestCents === null)).toBe(true);
    expect(buildUnknownCompositionSchedule({installmentCents: 300_000, installmentCount: 2, firstDueDate: '2026-01-15'})).toEqual(rows);
  });

  it('composição do credor incoerente é recusada, sem recalcular', () => {
    expect(code(() => buildCreditorSchedule([{...creditorRows[0]!, totalCents: 102_008}]))).toBe('INVALID_CREDITOR_SCHEDULE');
    expect(code(() => buildCreditorSchedule([]))).toBe('INVALID_CREDITOR_SCHEDULE');
    expect(code(() => buildCreditorSchedule([{...creditorRows[0]!, interestCents: -1, principalCents: 102_008}]))).toBe('INVALID_CREDITOR_SCHEDULE');
  });
});

describe('vencimentos (regra mantida: ancorados no dia original)', () => {
  it('29–31 vão ao último dia do mês curto e voltam ao dia contratado depois, sem deslocamento acumulado', () => {
    expect(buildDueDates('2026-01-31', 6)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30']);
    expect(buildDueDates('2026-01-29', 4)).toEqual(['2026-01-29', '2026-02-28', '2026-03-29', '2026-04-29']);
    expect(buildDueDates('2027-11-30', 6)).toEqual(['2027-11-30', '2027-12-30', '2028-01-30', '2028-02-29', '2028-03-30', '2028-04-30']);
    const twelveYears = buildDueDates('2026-01-31', 144);
    expect(twelveYears.filter((d) => d.endsWith('-31')).length).toBe(84);
    expect(twelveYears.at(-1)).toBe('2037-12-31');
  });

  it('quantidade fora de 1–360 é recusada', () => {
    expect(code(() => buildDueDates('2026-01-31', 0))).toBe('INVALID_INPUT');
    expect(code(() => buildDueDates('2026-01-31', 361))).toBe('INVALID_INPUT');
  });
});

describe('conferência do cronograma (mesmas regras da RPC create_vehicle_financing)', () => {
  const contract: Parameters<typeof validateSchedule>[1] = {
    installmentCount: 3,
    firstDueDate: '2026-01-10',
    financedCents: 300_000,
    amortizationSystem: 'price',
  };
  const good = () => buildPriceSchedule({financedCents: 300_000, ...monthly(0.01), installmentCount: 3, firstDueDate: '2026-01-10'});

  it('cronograma gerado passa sem apontamentos', () => {
    expect(validateSchedule(good(), contract)).toEqual([]);
  });

  it('aponta quantidade, numeração, datas, soma e sistema divergentes', () => {
    const rows = good();
    const codes = (r: ScheduleInstallment[], c = contract) => validateSchedule(r, c).map((i) => i.code);
    expect(codes(rows.slice(0, 2))).toContain('COUNT_MISMATCH');
    expect(codes([rows[0]!, {...rows[1]!, number: 3}, {...rows[2]!, number: 2}])).toContain('NUMBERING');
    expect(codes([rows[0]!, {...rows[1]!, dueDate: '2026-01-10'}, rows[2]!])).toContain('DUE_DATES_NOT_INCREASING');
    expect(codes(rows, {...contract, firstDueDate: '2026-01-11'})).toContain('FIRST_DUE_DATE_MISMATCH');
    expect(codes(rows, {...contract, financedCents: 299_999})).toContain('PRINCIPAL_SUM_MISMATCH');
    expect(codes(rows, {...contract, amortizationSystem: 'sac'})).toContain('COMPOSITION_SOURCE_MISMATCH');
    expect(codes([{...rows[0]!, compositionSource: 'unknown'}, rows[1]!, rows[2]!])).toContain('UNKNOWN_WITH_VALUES');
    expect(codes([{...rows[0]!, totalCents: 1}, rows[1]!, rows[2]!])).toContain('TOTAL_MISMATCH');
  });
});
