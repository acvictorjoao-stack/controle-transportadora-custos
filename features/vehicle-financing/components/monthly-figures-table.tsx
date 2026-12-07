'use client';

import {DataTable} from '@/components/data-display/data-table';
import {TableContainer} from '@/components/data-display/table-container';

import {formatCents, formatMonthLabel} from '../model/format';
import type {FinancingMonthTotals} from '../model/view-types';

export interface MonthlyFiguresTableProps {
  months: FinancingMonthTotals[];
  total?: FinancingMonthTotals;
  emptyDescription?: string;
}

const money = (value: number) => formatCents(value);

/**
 * Juros, encargos e atraso (custo financeiro, competência da parcela),
 * amortização (fora do resultado) e saída de caixa (data do pagamento).
 */
export function MonthlyFiguresTable({months, total, emptyDescription}: MonthlyFiguresTableProps) {
  const rows = total ? [...months, total] : months;
  const isTotal = (row: FinancingMonthTotals) => total !== undefined && row === total;
  const num = (id: keyof FinancingMonthTotals, header: string) => ({
    id,
    header,
    className: 'text-right tabular-nums whitespace-nowrap',
    headerClassName: 'text-right whitespace-nowrap',
    cell: (row: FinancingMonthTotals) => money(row[id] as number),
  });
  const columns = [
    {
      id: 'month',
      header: 'Mês',
      className: 'whitespace-nowrap',
      cell: (row: FinancingMonthTotals) => (isTotal(row) ? 'Total' : formatMonthLabel(row.month)),
    },
    num('interestCents', 'Juros'),
    num('chargesCents', 'Encargos'),
    num('lateChargesCents', 'Multa e mora'),
    num('financialCostCents', 'Custo financeiro'),
    num('amortizationCents', 'Amortização programada'),
    num('paidPrincipalCents', 'Amortização paga'),
    num('installmentTotalCents', 'Parcelas do mês'),
    num('unknownCompositionCents', 'Sem composição'),
    num('cashOutCents', 'Pago no mês'),
  ];
  return (
    <TableContainer>
      <DataTable
        columns={columns}
        data={rows}
        getRowKey={(row) => (isTotal(row) ? 'total' : row.month)}
        getRowClassName={(row) => (isTotal(row) ? 'bg-muted/50 font-semibold' : undefined)}
        emptyTitle="Sem valores no período"
        emptyDescription={emptyDescription}
      />
    </TableContainer>
  );
}
