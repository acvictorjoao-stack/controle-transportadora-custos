/**
 * Geometria do gráfico em cascata: cada barra começa onde a anterior terminou.
 * Só desenha valores já calculados pelo loader; nenhuma conta de resultado aqui.
 */

export type CascadeStepKey = 'revenue' | 'costs' | 'profit' | 'charges' | 'result';

export interface CascadeStep {
  key: CascadeStepKey;
  /** Valor com sinal, como aparece no rótulo (saídas negativas). */
  value: number;
  /** Posição e largura na escala comum, em % da área do gráfico. */
  left: number;
  width: number;
  /** Total (parte do zero) ou variação (parte do total anterior). */
  kind: 'total' | 'delta';
}

export interface CascadeInput {
  revenue: number;
  costs: number;
  profit: number;
  /** Etapa opcional depois do lucro. */
  after?: {charges: number; result: number};
}

/** Evita "-R$ 0,00". */
const negate = (value: number) => (value === 0 ? 0 : -value);

export function buildCascade({revenue, costs, profit, after}: CascadeInput): {
  steps: CascadeStep[];
  /** Posição do zero na mesma escala, em %. */
  zero: number;
} {
  const raw: Array<{key: CascadeStepKey; value: number; from: number; to: number; kind: CascadeStep['kind']}> = [
    {key: 'revenue', value: revenue, from: 0, to: revenue, kind: 'total'},
    {key: 'costs', value: negate(costs), from: revenue, to: profit, kind: 'delta'},
    {key: 'profit', value: profit, from: 0, to: profit, kind: 'total'},
  ];
  if (after) {
    raw.push(
      {key: 'charges', value: negate(after.charges), from: profit, to: after.result, kind: 'delta'},
      {key: 'result', value: after.result, from: 0, to: after.result, kind: 'total'},
    );
  }

  const points = raw.flatMap((step) => [step.from, step.to]);
  const min = Math.min(0, ...points);
  const span = Math.max(0, ...points) - min || 1;
  const position = (value: number) => ((value - min) / span) * 100;

  return {
    zero: position(0),
    steps: raw.map(({key, value, from, to, kind}) => ({
      key,
      value,
      kind,
      left: position(Math.min(from, to)),
      width: (Math.abs(to - from) / span) * 100,
    })),
  };
}
