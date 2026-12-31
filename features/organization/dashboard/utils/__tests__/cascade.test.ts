import {describe, expect, it} from 'vitest';

import {buildCascade} from '../cascade';

const end = (step: {left: number; width: number}) => step.left + step.width;

describe('gráfico em cascata', () => {
  it('cada desconto parte do total anterior e termina no seguinte', () => {
    const {steps, zero} = buildCascade({revenue: 1000, costs: 600, profit: 400, after: {charges: 100, result: 300}});
    const [revenue, costs, profit, charges, result] = steps as Required<typeof steps>;
    expect(zero).toBe(0);
    expect(end(costs!)).toBeCloseTo(end(revenue!));
    expect(costs!.left).toBeCloseTo(end(profit!));
    expect(end(charges!)).toBeCloseTo(end(profit!));
    expect(charges!.left).toBeCloseTo(end(result!));
    expect(steps.map((s) => s.value)).toEqual([1000, -600, 400, -100, 300]);
  });

  it('juros maiores que o lucro cruzam o zero; o resultado fica à esquerda dele', () => {
    const {steps, zero} = buildCascade({revenue: 1000, costs: 900, profit: 100, after: {charges: 300, result: -200}});
    const charges = steps[3]!;
    const result = steps[4]!;
    expect(zero).toBeGreaterThan(0);
    expect(charges.left).toBeLessThan(zero);
    expect(end(charges)).toBeGreaterThan(zero);
    expect(end(result)).toBeCloseTo(zero);
  });

  it('nada sai da escala com prejuízo, valores grandes, zeros ou sem faturamento', () => {
    for (const input of [
      {revenue: 444_444.04, costs: 1_088_831.43, profit: -644_387.39, after: {charges: 7100, result: -651_487.39}},
      {revenue: 987_654_321.99, costs: 1, profit: 987_654_320.99},
      {revenue: 0, costs: 500, profit: -500},
      {revenue: 0, costs: 0, profit: 0, after: {charges: 0, result: 0}},
    ]) {
      const {steps, zero} = buildCascade(input);
      for (const step of steps) {
        expect(step.left).toBeGreaterThanOrEqual(0);
        expect(step.width).toBeGreaterThanOrEqual(0);
        expect(end(step)).toBeLessThanOrEqual(100.0001);
      }
      expect(zero).toBeGreaterThanOrEqual(0);
      expect(zero).toBeLessThanOrEqual(100);
      expect(steps.some((step) => Object.is(step.value, -0))).toBe(false);
    }
  });

  it('sem a etapa de juros, termina no lucro', () => {
    expect(buildCascade({revenue: 10, costs: 4, profit: 6}).steps.map((s) => s.key)).toEqual([
      'revenue',
      'costs',
      'profit',
    ]);
  });
});
