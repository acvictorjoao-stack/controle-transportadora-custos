import {describe, expect, it} from 'vitest';

import {
  distributeByLargestRemainder,
  FinancingMoneyError,
  fromCents,
  roundHalfUp,
  toCents,
} from '../utils/cents';
import {
  addMonthsClamped,
  competenceMonth,
  competenceMonthOfInstant,
  daysBetween,
  lastDayOfMonth,
} from '../utils/civil-month';

describe('centavos', () => {
  it('converte texto do banco e números sem ponto flutuante', () => {
    expect(toCents('1020.07')).toBe(102007);
    expect(toCents('3525')).toBe(352500);
    expect(toCents('0.1')).toBe(10);
    expect(toCents('-12.30')).toBe(-1230);
    expect(toCents('1774.130')).toBe(177413);
    expect(toCents(1020.07)).toBe(102007);
    expect(toCents(0.29)).toBe(29);
    expect(fromCents(102007)).toBe(1020.07);
  });

  it('recusa mais de 2 casas decimais e valores inválidos', () => {
    expect(() => toCents('1.005')).toThrow(FinancingMoneyError);
    expect(() => toCents(1.005)).toThrow(FinancingMoneyError);
    expect(() => toCents('abc')).toThrow(FinancingMoneyError);
    expect(() => toCents(Number.NaN)).toThrow(FinancingMoneyError);
    expect(() => fromCents(1.5)).toThrow(FinancingMoneyError);
  });

  it('arredonda meio para cima, inclusive em casos exatos de .5', () => {
    expect(roundHalfUp(177412.5)).toBe(177413);
    expect(roundHalfUp(174786.195)).toBe(174786);
    expect(roundHalfUp(0.4999)).toBe(0);
    expect(roundHalfUp(-0.5)).toBe(-1);
  });

  it('maior resto: soma exata, empates no menor índice, total negativo', () => {
    expect(distributeByLargestRemainder(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(distributeByLargestRemainder(10001, [60, 40])).toEqual([6001, 4000]);
    expect(distributeByLargestRemainder(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
    expect(distributeByLargestRemainder(0, [1, 2])).toEqual([0, 0]);
    const parts = distributeByLargestRemainder(123457, [800, 2200, 3000, 1]);
    expect(parts.reduce((s, p) => s + p, 0)).toBe(123457);
    expect(() => distributeByLargestRemainder(100, [0, 0])).toThrow(FinancingMoneyError);
    expect(() => distributeByLargestRemainder(100, [])).toThrow(FinancingMoneyError);
  });
});

describe('meses civis', () => {
  it('soma meses mantendo o dia de referência (29–31 vão ao último dia)', () => {
    expect(addMonthsClamped('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsClamped('2026-01-31', 2)).toBe('2026-03-31');
    expect(addMonthsClamped('2027-12-29', 2)).toBe('2028-02-29');
    expect(addMonthsClamped('2026-11-10', 3)).toBe('2027-02-10');
  });

  it('competência, último dia e diferença em dias', () => {
    expect(competenceMonth('2026-02-28')).toBe('2026-02-01');
    expect(lastDayOfMonth('2028-02-10')).toBe('2028-02-29');
    expect(daysBetween('2026-02-10', '2026-03-02')).toBe(20);
    expect(() => competenceMonth('2026-02-30')).toThrow();
  });

  it('instante do banco vira mês no fuso de negócio (America/Sao_Paulo)', () => {
    // 02:30 UTC de 01/12 = 23:30 de 30/11 em São Paulo.
    expect(competenceMonthOfInstant('2026-12-01T02:30:00Z')).toBe('2026-11-01');
    expect(competenceMonthOfInstant('2026-12-01T03:30:00Z')).toBe('2026-12-01');
    expect(competenceMonthOfInstant('2026-12-15')).toBe('2026-12-01');
    expect(competenceMonthOfInstant(null)).toBeNull();
  });
});
