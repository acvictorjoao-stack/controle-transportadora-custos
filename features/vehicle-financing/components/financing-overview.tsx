'use client';

import {AlertTriangle, CalendarClock, Landmark, Wallet} from 'lucide-react';
import Link from 'next/link';
import {useRouter} from 'next/navigation';

import {DataTable} from '@/components/data-display/data-table';
import {StatCard} from '@/components/data-display/stat-card';
import {TableContainer} from '@/components/data-display/table-container';
import {PageTemplate} from '@/components/layout/page-template';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {buttonVariants} from '@/components/ui/button';
import {Card, CardContent, CardHeader, CardTitle} from '@/components/ui/card';
import {nativeControlClassName} from '@/components/ui/form-styles';
import {ROUTES} from '@/constants/routes/paths';
import {formatDate} from '@/lib/formatting/date';

import {formatCents} from '../model/format';
import type {FinancingOverview as Overview, InstallmentListItem} from '../model/view-types';
import {InstallmentStatusBadge} from './financing-badges';
import {FinancingSubnav} from './financing-subnav';
import {MonthlyFiguresTable} from './monthly-figures-table';

export interface FinancingOverviewProps {
  overview: Overview | null;
  years: number[];
  error: string | null;
}

export function FinancingOverview({overview, years, error}: FinancingOverviewProps) {
  const router = useRouter();
  const upcomingColumns = [
    {id: 'due', header: 'Vencimento', className: 'whitespace-nowrap', cell: (r: InstallmentListItem) => formatDate(r.dueDate)},
    {
      id: 'contract',
      header: 'Contrato',
      cell: (r: InstallmentListItem) => (
        <Link href={ROUTES.financiamentosContratoDetail(r.financingId)} className="hover:underline">
          {r.financingTitle}
          <span className="block text-xs text-muted-foreground">
            Parcela {r.number}
            {r.plates.length ? ` · ${r.plates.join(', ')}` : ''}
          </span>
        </Link>
      ),
    },
    {
      id: 'open',
      header: 'Em aberto',
      className: 'text-right tabular-nums whitespace-nowrap',
      headerClassName: 'text-right',
      cell: (r: InstallmentListItem) => formatCents(r.openCents),
    },
    {id: 'status', header: 'Status', cell: (r: InstallmentListItem) => <InstallmentStatusBadge status={r.status} isOverdue={r.isOverdue} />},
  ];

  return (
    <PageTemplate
      title="Financiamentos"
      description="Saldo, vencimentos e custo financeiro dos veículos financiados"
      actions={
        <Link href={ROUTES.financiamentosContratos} className={buttonVariants({size: 'sm'})}>
          Ver contratos
        </Link>
      }
    >
      <FinancingSubnav />
      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {overview && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              title="Contratos ativos"
              value={overview.activeCount}
              subtitle={`${overview.contractCount} cadastrado(s)`}
              icon={<Landmark />}
            />
            <StatCard
              title="Saldo devedor"
              value={formatCents(overview.outstandingPrincipalCents)}
              subtitle="Contratos com composição conhecida"
              icon={<Wallet />}
            />
            <StatCard
              title="Saldo de parcelas a vencer"
              value={formatCents(overview.remainingNominalCents)}
              subtitle={
                overview.contractsWithoutComposition > 0
                  ? `Inclui ${formatCents(overview.remainingNominalUnknownCents)} de ${overview.contractsWithoutComposition} contrato(s) sem composição`
                  : 'Soma nominal em aberto'
              }
              icon={<CalendarClock />}
            />
            <StatCard
              title="Parcelas vencidas"
              value={overview.overdueCount}
              subtitle={overview.overdueCount ? formatCents(overview.overdueCents) : 'Nenhuma em atraso'}
              icon={<AlertTriangle />}
              className={overview.overdueCount ? 'border-destructive/40' : undefined}
            />
          </div>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <CardTitle className="text-base">Custos mensais de {overview.year}</CardTitle>
              <label className="flex items-center gap-2 text-sm" htmlFor="vf-year">
                <span className="text-muted-foreground">Ano</span>
                <select
                  id="vf-year"
                  className={`${nativeControlClassName} w-auto`}
                  value={overview.year}
                  onChange={(e) => router.push(`${ROUTES.financiamentos}?ano=${e.target.value}`)}
                >
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </label>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Juros e encargos no mês de vencimento; multa e mora no mês do pagamento. Amortização não é custo: a programada
                é o principal das parcelas que vencem no mês, pagas ou não; a paga é o principal quitado no mês (menos
                estornos), o que reduziu o saldo devedor. Parcelas sem composição aparecem só pelo total, sem juros estimados.
              </p>
              <MonthlyFiguresTable months={overview.months} total={overview.yearTotals} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <CardTitle className="text-base">Próximos vencimentos</CardTitle>
              <Link href={ROUTES.financiamentosParcelas} className={buttonVariants({variant: 'outline', size: 'sm'})}>
                Ver parcelas
              </Link>
            </CardHeader>
            <CardContent>
              <TableContainer>
                <DataTable
                  columns={upcomingColumns}
                  data={overview.upcoming}
                  getRowKey={(r) => r.id}
                  emptyTitle="Nenhuma parcela em aberto"
                />
              </TableContainer>
            </CardContent>
          </Card>
        </div>
      )}
    </PageTemplate>
  );
}
