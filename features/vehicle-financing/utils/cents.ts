/**
 * Dinheiro do módulo de financiamentos em centavos inteiros (planejamento,
 * seção 4): todo cálculo roda em inteiros e só arredonda no fim de cada etapa,
 * meio para cima.
 */

export type Cents = number;

export class FinancingMoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FinancingMoneyError';
  }
}

const DECIMAL_PATTERN = /^(-)?(\d+)(?:\.(\d+))?$/;

/**
 * Converte um valor em reais (número ou texto numérico do banco, ex.: "1020.07")
 * para centavos inteiros. Texto é lido dígito a dígito, sem ponto flutuante;
 * mais de 2 casas decimais é recusado (não é valor monetário).
 */
export function toCents(value: number | string): Cents {
  if (typeof value === 'string') {
    const match = DECIMAL_PATTERN.exec(value.trim());
    if (!match) throw new FinancingMoneyError(`Valor monetário inválido: ${value}`);
    const [, sign, units, fraction = ''] = match;
    if (fraction.length > 2 && /[1-9]/.test(fraction.slice(2))) {
      throw new FinancingMoneyError(`Valor com mais de 2 casas decimais: ${value}`);
    }
    const cents = Number(units) * 100 + Number(fraction.slice(0, 2).padEnd(2, '0'));
    return sign ? -cents : cents;
  }
  if (!Number.isFinite(value)) {
    throw new FinancingMoneyError(`Valor monetário inválido: ${value}`);
  }
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) > 1e-6) {
    throw new FinancingMoneyError(`Valor com mais de 2 casas decimais: ${value}`);
  }
  return rounded === 0 ? 0 : rounded;
}

/**
 * Limites das colunas da migration 115, em centavos (todos abaixo de
 * Number.MAX_SAFE_INTEGER, então a aritmética em inteiros é exata):
 * - numeric(14,2): financed_amount, down_payment → até 999.999.999.999,99;
 * - numeric(12,2): installment_amount, principal/interest/charges/total da
 *   parcela, valores pagos e pagamentos → até 9.999.999.999,99.
 * Valor acima disso seria recusado pelo banco na gravação; o motor recusa antes.
 */
export const MAX_CONTRACT_AMOUNT_CENTS: Cents = 99_999_999_999_999;
export const MAX_INSTALLMENT_AMOUNT_CENTS: Cents = 999_999_999_999;

/** Confere centavos inteiros, não negativos e dentro do limite da coluna. */
export function assertCentsInRange(cents: Cents, max: Cents, label: string): void {
  assertCents(cents);
  if (cents < 0 || cents > max) {
    throw new FinancingMoneyError(`${label} fora do limite aceito pelo banco (0 a ${max} centavos): ${cents}`);
  }
}

/** Centavos -> reais (número), para enviar ao banco/RPC. */
export function fromCents(cents: Cents): number {
  assertCents(cents);
  return cents / 100;
}

export function assertCents(cents: Cents): void {
  if (!Number.isSafeInteger(cents)) {
    throw new FinancingMoneyError(`Centavos precisam ser inteiros: ${cents}`);
  }
}

/**
 * Arredondamento meio para cima (afastando do zero) de um valor já em
 * centavos com fração — ex.: juros = saldo × taxa. A folga de 1e-9 absorve o
 * ruído do ponto flutuante em casos exatos como 177412.5.
 */
export function roundHalfUp(value: number): Cents {
  if (!Number.isFinite(value)) {
    throw new FinancingMoneyError(`Valor não finito: ${value}`);
  }
  const sign = value < 0 ? -1 : 1;
  const result = sign * Math.floor(Math.abs(value) + 0.5 + 1e-9);
  return result === 0 ? 0 : result;
}

/**
 * Divide `total` centavos proporcionalmente aos pesos, pelo método do maior
 * resto: a soma das partes é exatamente `total`. Empates no resto vão para o
 * menor índice (resultado determinístico). Total negativo é dividido pelo valor
 * absoluto e devolvido com sinal.
 */
export function distributeByLargestRemainder(total: Cents, weights: readonly number[]): Cents[] {
  assertCents(total);
  if (weights.length === 0) {
    throw new FinancingMoneyError('Sem pesos para distribuir o valor');
  }
  if (weights.some((w) => !Number.isFinite(w) || w < 0)) {
    throw new FinancingMoneyError('Pesos precisam ser números finitos e não negativos');
  }
  const weightSum = weights.reduce((sum, w) => sum + w, 0);
  if (weightSum <= 0) {
    throw new FinancingMoneyError('A soma dos pesos precisa ser positiva');
  }

  const sign = total < 0 ? -1 : 1;
  const absTotal = Math.abs(total);
  const raw = weights.map((w) => (absTotal * w) / weightSum);
  const parts = raw.map((value) => Math.floor(value + 1e-9));
  let remainder = absTotal - parts.reduce((sum, p) => sum + p, 0);

  const order = raw
    .map((value, index) => ({index, fraction: value - parts[index]!}))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);

  for (let k = 0; remainder > 0; k = (k + 1) % order.length) {
    parts[order[k]!.index]! += 1;
    remainder -= 1;
  }

  return parts.map((p) => (p === 0 ? 0 : sign * p));
}
