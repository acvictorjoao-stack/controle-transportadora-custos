'use client';

import {DataTable} from '@/components/data-display/data-table';
import {TableContainer} from '@/components/data-display/table-container';
import {formatDate} from '@/lib/formatting/date';

import {formatCents} from '../model/format';
import type {ScheduleInstallment} from '../types';

/** Prévia do cronograma montado pelo motor, antes de salvar o contrato. */
export function SchedulePreviewTable({rows}: {rows: ScheduleInstallment[]}) {
  const unknown = rows.every((row) => row.compositionSource === 'unknown');
  const last = rows.at(-1);
  const columns = [
    {id: 'number', header: 'Nº', className: 'w-12 tabular-nums', cell: (r: ScheduleInstallment) => r.number},
    {id: 'due', header: 'Vencimento', cell: (r: ScheduleInstallment) => formatDate(r.dueDate)},
    {
      id: 'principal',
      header: 'Amortização',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (r: ScheduleInstallment) => formatCents(r.principalCents),
    },
    {
      id: 'interest',
      header: 'Juros',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (r: ScheduleInstallment) => formatCents(r.interestCents),
    },
    {
      id: 'charges',
      header: 'Encargos',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (r: ScheduleInstallment) => formatCents(r.chargesCents),
    },
    {
      id: 'total',
      header: 'Parcela',
      className: 'text-right font-medium tabular-nums',
      headerClassName: 'text-right',
      cell: (r: ScheduleInstallment) => formatCents(r.totalCents),
    },
  ];
  return (
    <div className="space-y-2">
      {unknown && (
        <p className="text-xs text-muted-foreground">
          Sem taxa mensal e sistema Price/SAC, juros e amortização não são calculados: cada parcela fica com
          &quot;composição não informada&quot;, sem estimativa. A composição fornecida pelo credor pode ser informada depois, parcela
          a parcela.
        </p>
      )}
      {last?.roundingAdjustmentCents !== undefined && last.roundingAdjustmentCents !== 0 && (
        <p className="text-xs text-muted-foreground">
          Os juros da última parcela absorvem {formatCents(last.roundingAdjustmentCents)} de arredondamento acumulado, para
          manter a parcela fixa e zerar o saldo.
        </p>
      )}
      <TableContainer className="max-h-72 overflow-y-auto">
        <DataTable columns={columns} data={rows} getRowKey={(r) => String(r.number)} emptyTitle="Sem parcelas" />
      </TableContainer>
    </div>
  );
}
