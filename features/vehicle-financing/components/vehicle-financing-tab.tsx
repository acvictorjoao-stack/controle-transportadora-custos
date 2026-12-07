'use client';

import Link from 'next/link';

import {DataTable} from '@/components/data-display/data-table';
import {StatCard} from '@/components/data-display/stat-card';
import {TableContainer} from '@/components/data-display/table-container';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {buttonVariants} from '@/components/ui/button';
import {ROUTES} from '@/constants/routes/paths';
import {formatDate} from '@/lib/formatting/date';

import {formatCents, formatShare} from '../model/format';
import type {VehicleFinancingContractRow, VehicleFinancingSummary} from '../queries/financing-cost-queries';
import {FinancingStatusBadge} from './financing-badges';

export interface VehicleFinancingTabProps {
  vehicleId: string;
  summary: VehicleFinancingSummary | null;
  error?: string | null;
}

/** Aba "Financiamento" do detalhe do veículo (etapa 6). */
export function VehicleFinancingTab({vehicleId, summary, error}: VehicleFinancingTabProps) {
  if (error || !summary) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{error ?? 'Não foi possível carregar os financiamentos do veículo.'}</AlertDescription>
      </Alert>
    );
  }

  const columns = [
    {
      id: 'contract',
      header: 'Contrato',
      cell: (r: VehicleFinancingContractRow) => (
        <Link href={ROUTES.financiamentosContratoDetail(r.financingId)} className="hover:underline">
          <span className="font-medium">{r.title}</span>
          <span className="block text-xs text-muted-foreground">{r.creditorName}</span>
        </Link>
      ),
    },
    {id: 'status', header: 'Status', cell: (r: VehicleFinancingContractRow) => <FinancingStatusBadge status={r.status} />},
    {
      id: 'share',
      header: 'Participação do veículo',
      cell: (r: VehicleFinancingContractRow) =>
        r.sharePercent !== null ? (
          formatShare(r.sharePercent)
        ) : (
          <span className="text-xs text-muted-foreground">
            vínculo de {formatDate(r.linkStart)}
            {r.linkEnd ? ` a ${formatDate(r.linkEnd)}` : ''}
          </span>
        ),
    },
    {
      id: 'balance',
      header: 'Saldo do contrato',
      className: 'text-right tabular-nums whitespace-nowrap',
      headerClassName: 'text-right',
      cell: (r: VehicleFinancingContractRow) =>
        r.balance.outstandingPrincipalCents !== null ? (
          <span title="Saldo devedor do contrato inteiro">{formatCents(r.balance.outstandingPrincipalCents)}</span>
        ) : (
          <span title="Saldo de parcelas a vencer (sem composição)">
            {formatCents(r.balance.remainingNominalCents)}
            <span className="block text-xs text-muted-foreground">a vencer</span>
          </span>
        ),
    },
    {
      id: 'overdue',
      header: 'Vencidas',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (r: VehicleFinancingContractRow) =>
        r.balance.overdueCount > 0 ? (
          <span className="font-medium text-destructive">
            {r.balance.overdueCount} · {formatCents(r.balance.overdueCents)}
          </span>
        ) : (
          '0'
        ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <StatCard title="Contratos vinculados" value={summary.contracts.length} />
        <StatCard
          title={`Custo financeiro em ${summary.year}`}
          value={formatCents(summary.yearFinancialCostCents)}
          subtitle="Parte do veículo: juros, encargos, multa e mora"
        />
        <StatCard
          title={`Amortização paga em ${summary.year}`}
          value={formatCents(summary.yearPaidAmortizationCents)}
          subtitle={`Reduziu o saldo; não é custo · programada ${formatCents(summary.yearAmortizationCents)}`}
        />
      </div>
      <TableContainer>
        <DataTable
          columns={columns}
          data={summary.contracts}
          getRowKey={(r) => `${r.financingId}|${r.linkStart}`}
          emptyTitle="Nenhum financiamento vinculado"
          emptyDescription="Os contratos de financiamento deste veículo aparecem aqui."
        />
      </TableContainer>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          O saldo é do contrato inteiro; o custo do ano é só a parte deste veículo (percentual vigente no fim de cada mês).
        </p>
        <Link
          href={`${ROUTES.financiamentosCustoPorVeiculo}?veiculo=${vehicleId}`}
          className={buttonVariants({variant: 'outline', size: 'sm'})}
        >
          Ver custo por mês
        </Link>
      </div>
    </div>
  );
}
