/**
 * Etapa 8 (M2): planilha de conferência das possíveis duplicidades entre contas
 * a pagar manuais e parcelas de financiamento. É a lista de trabalho do
 * procedimento da data de corte (docs/financiamentos/procedimento-duplicidades.md):
 * uma linha por par conta × parcela, com colunas em branco para a decisão.
 * Função pura; nada é alterado no banco.
 */

import type {AnalyticsExportPayload} from '@/features/analytics-nav/types';

import type {FinancingDuplicateCandidate} from '../queries/financing-duplicate-queries';

const STATUS_LABELS: Record<string, string> = {
  pending: 'Pendente',
  overdue: 'Vencida',
  paid: 'Paga',
};

export const DUPLICATES_EXPORT_FILENAME_PREFIX = 'financiamentos-possiveis-duplicidades';

export function buildFinancingDuplicatesExport(
  candidates: readonly FinancingDuplicateCandidate[],
  truncated: boolean,
): AnalyticsExportPayload {
  return {
    title: 'Financiamentos: possíveis parcelas lançadas em Contas a Pagar',
    kpis: [
      {label: 'Pares listados', value: String(candidates.length)},
      {
        label: 'Abrangência',
        value: truncated ? 'Lista limitada: escolha um período menor e exporte de novo' : 'Lista completa do período',
      },
      {
        label: 'Como decidir',
        value:
          'Pela data de corte do contrato: conta antes do corte não se mexe; conta pendente a partir do corte é cancelada em Contas a Pagar; conta paga a partir do corte indica corte errado (rever o corte, nunca registrar o pagamento de novo no módulo).',
      },
    ],
    tableTitle: 'Pares conta a pagar × parcela',
    columns: [
      {id: 'entryId', header: 'Conta a pagar (ID)'},
      {id: 'entryDescription', header: 'Descrição'},
      {id: 'entryDueDate', header: 'Vencimento da conta'},
      {id: 'entryStatus', header: 'Situação da conta'},
      {id: 'entryAmount', header: 'Valor (R$)'},
      {id: 'vehicle', header: 'Veículo'},
      {id: 'financingTitle', header: 'Contrato'},
      {id: 'installment', header: 'Parcela'},
      {id: 'installmentDueDate', header: 'Vencimento da parcela'},
      {id: 'installmentTotal', header: 'Valor da parcela (R$)'},
      {id: 'decision', header: 'Decisão (mesma parcela? s/n)'},
      {id: 'action', header: 'Ação feita / responsável / data'},
    ],
    rows: candidates.map((c) => ({
      entryId: c.financialEntryId,
      entryDescription: c.entryDescription ?? '',
      entryDueDate: c.entryDueDate ?? '',
      entryStatus: STATUS_LABELS[c.entryStatus] ?? c.entryStatus,
      entryAmount: c.entryAmount,
      vehicle: c.vehiclePlate ?? c.vehicleId,
      financingTitle: c.financingTitle,
      installment: `${c.installmentNumber}/${c.installmentCount}`,
      installmentDueDate: c.installmentDueDate,
      installmentTotal: c.installmentTotal,
      decision: '',
      action: '',
    })),
  };
}
