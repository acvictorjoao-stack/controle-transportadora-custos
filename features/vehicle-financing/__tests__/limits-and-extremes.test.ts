import {describe, expect, it} from 'vitest';

import {allocatePayment} from '../services/payment-allocation';
import {
  buildContractSchedule,
  buildCreditorSchedule,
  buildPriceSchedule,
  buildSacSchedule,
  buildUnknownCompositionSchedule,
  computePricePaymentCents,
  FinancingScheduleError,
  MAX_MONTHLY_RATE_EXCLUSIVE,
  MONTHLY_RATE_DECIMALS,
  monthlyRateFromPercent,
  resolveMonthlyRate,
  validateSchedule,
} from '../services/schedule';
import {
  assertCentsInRange,
  FinancingMoneyError,
  MAX_CONTRACT_AMOUNT_CENTS,
  MAX_INSTALLMENT_AMOUNT_CENTS,
} from '../utils/cents';

const sum = (values: number[]) => values.reduce((s, v) => s + v, 0);
const monthly = (rate: number) => ({rate, ratePeriod: 'monthly'});
const code = (fn: () => unknown) => {
  try {
    fn();
    return 'OK';
  } catch (error) {
    if (error instanceof FinancingScheduleError) return error.code;
    if (error instanceof FinancingMoneyError) return 'MONEY';
    return String(error);
  }
};
/** Valor exato da parcela Price, para conferir o arredondamento para cima. */
const exactPayment = (pv: number, rate: number, n: number) =>
  rate === 0 ? pv / n : (pv * rate) / -Math.expm1(-n * Math.log1p(rate));

describe('Price: parcela calculada pela taxa arredondada PARA CIMA ao centavo', () => {
  it('sobe o centavo quando o valor exato tem fração, mesmo abaixo de meio centavo', () => {
    // [financiado, taxa, parcelas, parcela esperada] — exato entre parênteses.
    const cases: [number, number, number, number][] = [
      [99_999, 0.03, 7, 16_051], // 16.050,4749 (meio para cima daria 16.050)
      [3_333_333, 0.0149, 72, 75_801], // 75.800,0124 (meio para cima daria 75.800)
      [25_000_000, 0.0001, 360, 70_706], // 70.705,4161
      [5_000_000, 0.0199, 60, 143_492], // 143.491,7772
      [300_000, 0.01, 3, 102_007], // 102.006,6334
      [100_000, 0, 3, 33_334], // 33.333,33 sem juros
    ];
    for (const [pv, rate, n, expected] of cases) {
      expect(computePricePaymentCents({financedCents: pv, ...monthly(rate), installmentCount: n})).toBe(expected);
    }
  });

  it('não sobe o centavo quando o valor exato é inteiro (só ruído de ponto flutuante)', () => {
    expect(computePricePaymentCents({financedCents: 1_000_000, ...monthly(0.012), installmentCount: 1})).toBe(1_012_000);
    expect(computePricePaymentCents({financedCents: 120_000, ...monthly(0), installmentCount: 12})).toBe(10_000);
    // Exemplo do planejamento: 352.499,9953 → R$ 3.525,00.
    expect(computePricePaymentCents({financedCents: 12_000_000, ...monthly(0.015), installmentCount: 48})).toBe(352_500);
  });

  it('o valor contratado informado pelo credor continua prevalecendo (até 1 centavo do cálculo)', () => {
    const base = {financedCents: 99_999, ...monthly(0.03), installmentCount: 7, firstDueDate: '2026-01-10'};
    // Credor arredondou meio para cima (R$ 160,50); o cálculo dá R$ 160,51.
    const rows = buildPriceSchedule({...base, contractedPaymentCents: 16_050});
    expect(rows.every((r) => r.totalCents === 16_050)).toBe(true);
    expect(sum(rows.map((r) => r.principalCents!))).toBe(99_999);
    expect(code(() => buildPriceSchedule({...base, contractedPaymentCents: 16_049}))).toBe('CONTRACTED_PAYMENT_MISMATCH');
    // Pelo ponto único: installment_amount do contrato é a parcela fixa.
    const viaContract = buildContractSchedule({amortizationSystem: 'price', financedCents: 99_999, installmentCents: 16_050, installmentCount: 7, firstDueDate: '2026-01-10', ...monthly(0.03)});
    expect(viaContract.every((r) => r.totalCents === 16_050)).toBe(true);
  });

  it('contratos a partir de R$ 10.000, até 72 parcelas e até 10% a.m.: nenhuma recusa', () => {
    const refused: string[] = [];
    for (const n of [1, 6, 12, 24, 36, 48, 60, 72]) {
      for (const rate of [0, 0.000001, 0.0001, 0.001, 0.005, 0.0099, 0.0149, 0.0199, 0.0299, 0.05, 0.1]) {
        for (const pv of [1_000_000, 1_234_567, 15_000_000, 99_999_999, 1_000_000_000, 50_000_000_000]) {
          const c = code(() => buildPriceSchedule({financedCents: pv, ...monthly(rate), installmentCount: n, firstDueDate: '2026-01-31'}));
          if (c !== 'OK') refused.push(`${c} R$${pv / 100} ${n}x ${rate}`);
        }
      }
    }
    expect(refused).toEqual([]);
  });
});

describe('contratos longos e taxas extremas', () => {
  const COUNTS = [12, 24, 48, 60, 72, 120, 240, 360];
  const RATES = [0, 0.000001, 0.0001, 0.005, 0.0099, 0.0149, 0.0299, 0.1, 0.2, 0.5, 0.999999];
  const PVS = [100_000, 1_000_000, 15_000_000, 99_999_999, 10_000_000_000];

  it('Price: ou o cronograma fecha todas as invariantes, ou a recusa é segura (sem valor inventado)', () => {
    const outcomes: Record<string, number> = {};
    for (const n of COUNTS) {
      for (const rate of RATES) {
        for (const pv of PVS) {
          let rows;
          try {
            rows = buildPriceSchedule({financedCents: pv, ...monthly(rate), installmentCount: n, firstDueDate: '2026-01-31'});
          } catch (error) {
            const c = (error as FinancingScheduleError).code;
            outcomes[c] = (outcomes[c] ?? 0) + 1;
            expect(['NEGATIVE_AMORTIZATION', 'ROUNDING_DRIFT', 'AMOUNT_OUT_OF_RANGE']).toContain(c);
            // Taxas extremas: a amortização do mês arredonda para zero centavo
            // (juros consomem a parcela) ou a parcela passa de numeric(12,2).
            if (c !== 'ROUNDING_DRIFT') expect(rate).toBeGreaterThanOrEqual(0.1);
            // Prazos longos: a fração de centavo capitalizada não fecha o saldo.
            // (ou taxas extremas, em que a fração capitalizada cresce rápido).
            if (c === 'ROUNDING_DRIFT') expect(n > 120 || rate >= 0.1).toBe(true);
            // Contratos a partir de R$ 10.000 em até 120 meses e até 2,99% a.m.: sem recusa.
            expect(pv >= 1_000_000 && n <= 120 && rate < 0.1).toBe(false);
            continue;
          }
          outcomes.OK = (outcomes.OK ?? 0) + 1;
          const payment = computePricePaymentCents({financedCents: pv, ...monthly(rate), installmentCount: n});
          const exact = exactPayment(pv, rate, n);
          expect(payment).toBeGreaterThanOrEqual(exact - 1e-6);
          expect(payment - exact).toBeLessThan(1);
          expect(rows).toHaveLength(n);
          expect(sum(rows.map((r) => r.principalCents!))).toBe(pv);
          let balance = pv;
          rows.forEach((r, k) => {
            expect(Number.isSafeInteger(r.totalCents)).toBe(true);
            expect(r.principalCents!).toBeGreaterThan(0);
            expect(r.interestCents!).toBeGreaterThanOrEqual(0);
            expect(r.principalCents! + r.interestCents!).toBe(r.totalCents);
            expect(r.totalCents).toBeLessThanOrEqual(payment);
            expect(r.totalCents).toBeLessThanOrEqual(MAX_INSTALLMENT_AMOUNT_CENTS);
            if (rate > 0) expect(r.totalCents).toBe(payment);
            if (k > 0) expect(r.dueDate > rows[k - 1]!.dueDate).toBe(true);
            balance -= r.principalCents!;
          });
          expect(balance).toBe(0);
          if (n === 360) expect(rows.at(-1)!.dueDate).toBe('2055-12-31');
        }
      }
    }
    expect(outcomes.OK).toBeGreaterThan(0);
  });

  it('prazo longo que o cálculo não fecha: recusa com ROUNDING_DRIFT e aceita a composição do credor', () => {
    // R$ 150 mil, 360x, 2,99% a.m.: a fração de centavo da parcela (~R$ 0,9 a
    // mais por mês) capitalizada a 2,99% quitaria o saldo antes da parcela 360.
    const input = {amortizationSystem: 'price' as const, financedCents: 15_000_000, installmentCount: 360, firstDueDate: '2026-01-31', ...monthly(0.0299)};
    const installmentCents = computePricePaymentCents(input);
    expect(code(() => buildContractSchedule({...input, installmentCents}))).toBe('ROUNDING_DRIFT');
    const creditor = buildContractSchedule({
      ...input,
      installmentCents,
      creditorSchedule: [{number: 1, dueDate: '2026-01-31', principalCents: 15_000_000, interestCents: 0, totalCents: 15_000_000}],
    });
    expect(creditor[0]!.compositionSource).toBe('informed');
  });

  it('SAC: contratos longos e taxas extremas fecham a soma e não passam do limite da parcela', () => {
    for (const n of COUNTS) {
      for (const rate of RATES) {
        const rows = buildSacSchedule({financedCents: 15_000_000, ...monthly(rate), installmentCount: n, firstDueDate: '2026-12-31'});
        expect(sum(rows.map((r) => r.principalCents!))).toBe(15_000_000);
        rows.forEach((r, k) => {
          expect(r.principalCents! + r.interestCents!).toBe(r.totalCents);
          if (k > 0) expect(r.interestCents!).toBeLessThanOrEqual(rows[k - 1]!.interestCents!);
        });
      }
    }
  });

  it('o maior valor financiado aceito pelo banco calcula sem perda de precisão em 360 meses', () => {
    const rows = buildPriceSchedule({financedCents: MAX_CONTRACT_AMOUNT_CENTS, ...monthly(0.000001), installmentCount: 360, firstDueDate: '2026-01-10'});
    expect(sum(rows.map((r) => r.principalCents!))).toBe(MAX_CONTRACT_AMOUNT_CENTS);
    expect(rows.every((r) => Number.isSafeInteger(r.totalCents) && r.totalCents <= MAX_INSTALLMENT_AMOUNT_CENTS)).toBe(true);
  });
});

describe('taxa mensal: DECIMAL, abaixo de 100% a.m., até 6 casas', () => {
  it('limite documentado: 1 (100% a.m.), exclusivo; 6 casas como numeric(9,6)', () => {
    expect(MAX_MONTHLY_RATE_EXCLUSIVE).toBe(1);
    expect(MONTHLY_RATE_DECIMALS).toBe(6);
  });

  it('percentual passado no lugar do decimal (1, 1,5, 2,99, 150) é recusado', () => {
    for (const rate of [1, 1.5, 2.99, 150]) {
      expect(code(() => resolveMonthlyRate(rate, 'monthly'))).toBe('RATE_OUT_OF_RANGE');
      expect(code(() => buildPriceSchedule({financedCents: 12_000_000, ...monthly(rate), installmentCount: 48, firstDueDate: '2026-01-10'}))).toBe(
        'RATE_OUT_OF_RANGE',
      );
      expect(code(() => buildSacSchedule({financedCents: 12_000_000, ...monthly(rate), installmentCount: 48, firstDueDate: '2026-01-10'}))).toBe(
        'RATE_OUT_OF_RANGE',
      );
      expect(code(() => computePricePaymentCents({financedCents: 12_000_000, ...monthly(rate), installmentCount: 48}))).toBe('RATE_OUT_OF_RANGE');
    }
  });

  it('logo abaixo do limite é aceito (0,999999 = 99,9999% a.m.)', () => {
    expect(resolveMonthlyRate(0.999999, 'monthly')).toBe(0.999999);
  });

  it('mais de 6 casas decimais é recusado; ruído de ponto flutuante é normalizado', () => {
    for (const rate of [0.0123456789, 0.0000001, 0.0149999, 0.9999999]) {
      expect(code(() => resolveMonthlyRate(rate, 'monthly'))).not.toBe('OK');
    }
    expect(code(() => resolveMonthlyRate(0.0123456789, 'monthly'))).toBe('RATE_PRECISION');
    expect(code(() => buildPriceSchedule({financedCents: 12_000_000, ...monthly(0.0123456789), installmentCount: 48, firstDueDate: '2026-01-10'}))).toBe(
      'RATE_PRECISION',
    );
    expect(resolveMonthlyRate(0.012346, 'monthly')).toBe(0.012346);
    expect(resolveMonthlyRate(0.000001, 'monthly')).toBe(0.000001);
    // 0.1 + 0.2 = 0.30000000000000004 em ponto flutuante: é 0,3 com 6 casas.
    expect(resolveMonthlyRate(0.1 + 0.2, 'monthly')).toBe(0.3);
    expect(resolveMonthlyRate(0.0149 * 1, 'monthly')).toBe(0.0149);
  });

  it('monthlyRateFromPercent: única conversão de unidade, explícita', () => {
    expect(monthlyRateFromPercent(1.5)).toBe(0.015);
    expect(monthlyRateFromPercent(0.99)).toBe(0.0099);
    expect(monthlyRateFromPercent(2.9999)).toBe(0.029999);
    expect(monthlyRateFromPercent(0)).toBe(0);
    expect(monthlyRateFromPercent(99.9999)).toBe(0.999999);
    expect(code(() => monthlyRateFromPercent(1.23456))).toBe('RATE_PRECISION');
    expect(code(() => monthlyRateFromPercent(100))).toBe('RATE_OUT_OF_RANGE');
    expect(code(() => monthlyRateFromPercent(-1))).toBe('INVALID_INPUT');
    expect(code(() => monthlyRateFromPercent('1.5'))).toBe('INVALID_INPUT');
    expect(code(() => monthlyRateFromPercent(Number.NaN))).toBe('INVALID_INPUT');
    // O resultado sempre passa pela validação do motor sem mudar.
    for (const percent of [0.0001, 0.5, 1.49, 2.99, 12.3456, 99.9999]) {
      const rate = monthlyRateFromPercent(percent);
      expect(resolveMonthlyRate(rate, 'monthly')).toBe(rate);
    }
  });
});

describe('limites das colunas da migration 115', () => {
  const first = '2026-01-10';

  it('constantes = numeric(14,2) e numeric(12,2)', () => {
    expect(MAX_CONTRACT_AMOUNT_CENTS).toBe(99_999_999_999_999); // 999.999.999.999,99
    expect(MAX_INSTALLMENT_AMOUNT_CENTS).toBe(999_999_999_999); // 9.999.999.999,99
    expect(Number.isSafeInteger(MAX_CONTRACT_AMOUNT_CENTS)).toBe(true);
    expect(code(() => assertCentsInRange(MAX_INSTALLMENT_AMOUNT_CENTS, MAX_INSTALLMENT_AMOUNT_CENTS, 'x'))).toBe('OK');
    expect(code(() => assertCentsInRange(MAX_INSTALLMENT_AMOUNT_CENTS + 1, MAX_INSTALLMENT_AMOUNT_CENTS, 'x'))).toBe('MONEY');
    expect(code(() => assertCentsInRange(-1, MAX_INSTALLMENT_AMOUNT_CENTS, 'x'))).toBe('MONEY');
  });

  it('valor financiado acima de numeric(14,2) é recusado', () => {
    const input = {financedCents: MAX_CONTRACT_AMOUNT_CENTS + 1, ...monthly(0.000001), installmentCount: 360, firstDueDate: first};
    expect(code(() => buildPriceSchedule(input))).toBe('AMOUNT_OUT_OF_RANGE');
    expect(code(() => buildSacSchedule(input))).toBe('AMOUNT_OUT_OF_RANGE');
    expect(code(() => computePricePaymentCents(input))).toBe('AMOUNT_OUT_OF_RANGE');
  });

  it('parcela acima de numeric(12,2) é recusada em Price, SAC, desconhecida e credor', () => {
    // R$ 20 bi a 1%: em 12x a parcela (~R$ 1,78 bi) cabe; em 1x passa de R$ 9,99 bi.
    expect(code(() => buildPriceSchedule({financedCents: 2_000_000_000_000, ...monthly(0.01), installmentCount: 12, firstDueDate: first}))).toBe('OK');
    expect(code(() => buildPriceSchedule({financedCents: 2_000_000_000_000, ...monthly(0.01), installmentCount: 1, firstDueDate: first}))).toBe(
      'AMOUNT_OUT_OF_RANGE',
    );
    expect(code(() => buildSacSchedule({financedCents: 2_000_000_000_000, ...monthly(0.01), installmentCount: 1, firstDueDate: first}))).toBe(
      'AMOUNT_OUT_OF_RANGE',
    );
    // Parcela no limite + encargos passa do limite.
    expect(
      code(() =>
        buildPriceSchedule({financedCents: MAX_INSTALLMENT_AMOUNT_CENTS, ...monthly(0), installmentCount: 1, firstDueDate: first, chargesPerInstallmentCents: 1}),
      ),
    ).toBe('AMOUNT_OUT_OF_RANGE');
    expect(code(() => buildPriceSchedule({financedCents: MAX_INSTALLMENT_AMOUNT_CENTS, ...monthly(0), installmentCount: 1, firstDueDate: first}))).toBe('OK');
    expect(
      code(() => buildPriceSchedule({financedCents: 300_000, ...monthly(0.01), installmentCount: 3, firstDueDate: first, chargesPerInstallmentCents: MAX_INSTALLMENT_AMOUNT_CENTS + 1})),
    ).toBe('AMOUNT_OUT_OF_RANGE');
    expect(
      code(() => buildPriceSchedule({financedCents: 300_000, ...monthly(0.01), installmentCount: 3, firstDueDate: first, contractedPaymentCents: MAX_INSTALLMENT_AMOUNT_CENTS + 1})),
    ).toBe('AMOUNT_OUT_OF_RANGE');
    expect(code(() => buildUnknownCompositionSchedule({installmentCents: MAX_INSTALLMENT_AMOUNT_CENTS, installmentCount: 2, firstDueDate: first}))).toBe('OK');
    expect(code(() => buildUnknownCompositionSchedule({installmentCents: MAX_INSTALLMENT_AMOUNT_CENTS + 1, installmentCount: 2, firstDueDate: first}))).toBe(
      'AMOUNT_OUT_OF_RANGE',
    );
    const big = MAX_INSTALLMENT_AMOUNT_CENTS + 1;
    expect(code(() => buildCreditorSchedule([{number: 1, dueDate: first, principalCents: big - 1, interestCents: 1, totalCents: big}]))).toBe(
      'AMOUNT_OUT_OF_RANGE',
    );
  });

  it('a conferência do cronograma aponta valores acima de numeric(12,2)', () => {
    const rows = buildUnknownCompositionSchedule({installmentCents: 100_000, installmentCount: 1, firstDueDate: first});
    const contract = {installmentCount: 1, firstDueDate: first, financedCents: 100_000, amortizationSystem: 'unknown' as const};
    expect(validateSchedule(rows, contract)).toEqual([]);
    const over = [{...rows[0]!, totalCents: MAX_INSTALLMENT_AMOUNT_CENTS + 1}];
    expect(validateSchedule(over, contract).map((i) => i.code)).toContain('AMOUNT_OUT_OF_RANGE');
  });

  it('pagamento acima de numeric(12,2) é recusado; no limite é aceito', () => {
    const inst = {
      status: 'pending' as const,
      compositionSource: 'unknown' as const,
      totalCents: MAX_INSTALLMENT_AMOUNT_CENTS,
      principalCents: null,
      interestCents: null,
      chargesCents: 0,
      paidTotalCents: 0,
      appliedInterestCents: 0,
      appliedPrincipalCents: 0,
      appliedChargesCents: 0,
    };
    const contract = {status: 'active' as const, deleted: false, allowsPartialPayment: true, paymentAllocationRule: 'legal_default' as const};
    const ok = allocatePayment({installment: inst, contract, paymentDate: first, amountCents: MAX_INSTALLMENT_AMOUNT_CENTS});
    expect(ok.ok).toBe(true);
    const over = allocatePayment({installment: inst, contract, paymentDate: first, amountCents: MAX_INSTALLMENT_AMOUNT_CENTS + 1, lateChargesCents: 1});
    expect(over).toMatchObject({ok: false, code: 'INVALID_PAYMENT'});
  });
});
