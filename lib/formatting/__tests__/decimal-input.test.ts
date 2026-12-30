import {describe, expect, it} from 'vitest';

import {formatDecimalForInput, parseDecimalInput, sanitizeDecimalInput} from '../decimal-input';

describe('parseDecimalInput', () => {
  it.each([
    ['3,89', 4, 3.89],
    ['3.89', 4, 3.89],
    ['5.899', 4, 5.899],
    ['5,8999', 4, 5.8999],
    ['100.5', 3, 100.5],
    ['100.500', 3, 100.5],
    ['389', 2, 389],
    ['3,', 2, 3],
    ['3.', 2, 3],
    [',5', 2, 0.5],
    ['.5', 2, 0.5],
    ['05,89', 4, 5.89],
    ['0', 2, 0],
  ])('decimal com vírgula ou ponto: %s (%i casas)', (raw, decimals, expected) => {
    expect(parseDecimalInput(raw, decimals)).toBe(expected);
  });

  it.each([
    ['201.000', 2, 201000],
    ['1.250', 2, 1250],
    ['1.250,50', 2, 1250.5],
    ['1,250.50', 2, 1250.5],
    ['1.250.000', 3, 1250000],
    ['1.250.000,75', 2, 1250000.75],
  ])('separador de milhar: %s (%i casas)', (raw, decimals, expected) => {
    expect(parseDecimalInput(raw, decimals)).toBe(expected);
  });

  it.each([
    ['', 2],
    [',', 2],
    ['5..8', 2],
    ['5,8,9', 2],
    ['12.34,5', 2],
    ['3,899', 2],
    ['201.0005', 2],
    ['-5', 2],
    ['abc', 2],
  ])('vazio, ambíguo ou com casas demais: "%s"', (raw, decimals) => {
    expect(parseDecimalInput(raw, decimals)).toBeNull();
  });
});

describe('formatDecimalForInput', () => {
  it('usa vírgula, sem milhar, e volta ao mesmo valor', () => {
    expect(formatDecimalForInput(3.89, 4)).toBe('3,89');
    expect(formatDecimalForInput(201000, 2)).toBe('201000');
    expect(formatDecimalForInput(null, 2)).toBe('');
    for (const value of [0, 0.5, 3.8999, 1250.5, 201000]) {
      expect(parseDecimalInput(formatDecimalForInput(value, 4), 4)).toBe(value);
    }
  });
});

it('sanitizeDecimalInput remove letras, sinais e espaços', () => {
  expect(sanitizeDecimalInput('R$ 1.250,50')).toBe('1.250,50');
  expect(sanitizeDecimalInput('-5e3')).toBe('53');
});
