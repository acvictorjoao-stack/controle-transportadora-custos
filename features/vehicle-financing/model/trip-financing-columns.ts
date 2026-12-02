/**
 * Colunas da rentabilidade por viagem (etapa 6), ao lado das atuais.
 * O resultado com rateio da tela não muda: a coluna nova é ele menos o custo
 * financeiro rateado à viagem (parte do mês de conclusão, pelo km).
 */

import type {Cents} from '../utils/cents';

export interface TripResultInput {
  id: string;
  /** Resultado com rateio atual, em reais; null no modo só custos. */
  allocatedResult: number | null;
}

export interface TripMoneyColumn {
  id: string;
  header: string;
  description?: string;
  values: Record<string, number | null>;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

export function buildTripFinancingColumns(rows: readonly TripResultInput[], byTrip: ReadonlyMap<string, Cents>): TripMoneyColumn[] {
  const cost: Record<string, number | null> = {};
  const result: Record<string, number | null> = {};
  for (const row of rows) {
    const cents = byTrip.get(row.id) ?? 0;
    cost[row.id] = cents / 100;
    result[row.id] = row.allocatedResult === null ? null : round2(row.allocatedResult - cents / 100);
  }
  return [
    {
      id: 'financing-cost',
      header: 'Custo financeiro',
      description:
        'Juros e encargos dos financiamentos do veículo no mês de conclusão da viagem, rateados pelo km. Não inclui amortização. Sem depreciação.',
      values: cost,
    },
    {
      id: 'financing-result',
      header: 'Resultado após custo financeiro',
      description: 'Resultado com rateio − custo financeiro rateado à viagem.',
      values: result,
    },
  ];
}
