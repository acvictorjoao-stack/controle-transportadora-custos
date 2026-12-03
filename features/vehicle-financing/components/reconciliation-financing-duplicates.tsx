import Link from 'next/link';

import {DataTable} from '@/components/data-display/data-table';
import {TableContainer} from '@/components/data-display/table-container';
import {Section} from '@/components/layout/section';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {ROUTES} from '@/constants/routes/paths';
import {analyticsFilenameBase} from '@/features/analytics-nav/utils/export-analytics';
import {formatCurrencyBr, formatDateBr} from '@/features/financial/utils/financial-format';

import {buildFinancingDuplicatesExport, DUPLICATES_EXPORT_FILENAME_PREFIX} from '../model/duplicates-export';
import type {FinancingDuplicateCandidate, FinancingDuplicatesResult} from '../queries/financing-duplicate-queries';
import {FinancingDuplicatesExportButton} from './financing-duplicates-export-button';

export type FinancingDuplicatesState = FinancingDuplicatesResult | {error: string};

function candidateKey(candidate: FinancingDuplicateCandidate): string {
  return `${candidate.financialEntryId}:${candidate.installmentId}`;
}

/**
 * Conciliação (etapa 5): aviso de possível duplicidade entre uma conta a pagar
 * manual e a parcela de um veículo financiado. Só aponta; a correção é
 * cancelar o lançamento manual em Contas a Pagar, se for mesmo a parcela.
 */
export function ReconciliationFinancingDuplicates({
  state,
  period = {},
}: {
  state: FinancingDuplicatesState;
  /** Período da tela (vencimento da parcela), para o nome da planilha. */
  period?: {dateFrom?: string; dateTo?: string};
}) {
  const failed = 'error' in state;
  const candidates = failed ? [] : state.candidates;

  return (
    <Section
      title={`Financiamentos: possíveis parcelas lançadas em Contas a Pagar${
        candidates.length > 0 ? ` (${candidates.length})` : ''
      }`}
      description="Conta a pagar manual do mesmo veículo, com valor igual ao da parcela e vencimento no mesmo mês. A parcela do financiamento já entra no custo e no caixa; se a conta for a mesma parcela, cancele-a em Contas a Pagar."
    >
      {failed ? (
        <Alert variant="destructive" className="mb-3">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      ) : null}
      {!failed && candidates.length > 0 ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            Confira cada par pela data de corte do contrato: antes do corte, a conta fica como está; a
            partir do corte, a conta pendente é cancelada. A planilha traz colunas para a decisão.
          </p>
          <FinancingDuplicatesExportButton
            payload={buildFinancingDuplicatesExport(candidates, state.truncated)}
            filenameBase={analyticsFilenameBase(DUPLICATES_EXPORT_FILENAME_PREFIX, period)}
          />
        </div>
      ) : null}
      {!failed ? (
        <TableContainer>
          <DataTable
            columns={[
              {
                id: 'severity',
                header: 'Severidade',
                className: 'w-28',
                cell: () => <Badge variant="outline">Aviso</Badge>,
              },
              {
                id: 'entry',
                header: 'Conta a pagar',
                cell: (candidate: FinancingDuplicateCandidate) => (
                  <div className="flex flex-col">
                    <Link
                      href={ROUTES.contasAPagarDetail(candidate.financialEntryId)}
                      className="font-medium hover:underline"
                    >
                      {candidate.entryDescription ?? 'Conta a pagar'}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      Vence {formatDateBr(candidate.entryDueDate)} · {candidate.vehiclePlate ?? 'veículo'}
                    </span>
                  </div>
                ),
              },
              {
                id: 'installment',
                header: 'Parcela do financiamento',
                cell: (candidate: FinancingDuplicateCandidate) => (
                  <div className="flex flex-col">
                    <Link
                      href={ROUTES.financiamentosContratoDetail(candidate.financingId)}
                      className="font-medium hover:underline"
                    >
                      {candidate.financingTitle}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      Parcela {candidate.installmentNumber}/{candidate.installmentCount} · vence{' '}
                      {formatDateBr(candidate.installmentDueDate)}
                    </span>
                  </div>
                ),
              },
              {
                id: 'amount',
                header: 'Valor',
                className: 'text-right',
                headerClassName: 'text-right',
                cell: (candidate: FinancingDuplicateCandidate) => formatCurrencyBr(candidate.entryAmount),
              },
            ]}
            data={candidates}
            getRowKey={candidateKey}
            emptyTitle="Nenhuma possível duplicidade"
            emptyDescription="Nenhuma conta a pagar manual coincide com parcelas de financiamento no período."
          />
        </TableContainer>
      ) : null}
      {!failed && state.truncated ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Listagem limitada: há mais possíveis duplicidades do que as exibidas. Escolha um período menor.
        </p>
      ) : null}
    </Section>
  );
}
