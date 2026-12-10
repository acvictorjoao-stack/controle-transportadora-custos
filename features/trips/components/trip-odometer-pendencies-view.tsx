import {Info} from 'lucide-react';
import Link from 'next/link';

import {DataTable} from '@/components/data-display/data-table';
import {STAT_CARD_GRID_CLASS, StatCard} from '@/components/data-display/stat-card';
import {TableContainer} from '@/components/data-display/table-container';
import {PageTemplate} from '@/components/layout/page-template';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {ROUTES} from '@/constants/routes/paths';

import {
  summarizeTripOdometerPendencies,
  TRIP_ODOMETER_ISSUE_LABELS,
  type TripOdometerPendencyRow,
} from '../utils/trip-odometer-pendency';
import {formatDateTimeBr} from '../utils/trip-status';

export interface TripOdometerPendenciesViewProps {
  rows: TripOdometerPendencyRow[];
  canCorrect: boolean;
  error?: string | null;
}

function km(value: number | null): string {
  return value === null ? '—' : value.toLocaleString('pt-BR', {maximumFractionDigits: 2});
}

/**
 * Levantamento (somente leitura) das viagens concluídas sem KM real válido.
 * Nada é corrigido automaticamente: a correção é feita viagem a viagem, pela
 * ação "Corrigir KM" (permissão trips:odometer_correct, auditada).
 */
function TripOdometerPendenciesView({rows, canCorrect, error = null}: TripOdometerPendenciesViewProps) {
  const summary = summarizeTripOdometerPendencies(rows);

  return (
    <PageTemplate
      title="Pendências de KM"
      description="Viagens concluídas sem quilometragem real pelo odômetro. Elas ficam fora do custo/KM e do rateio por KM até a correção das leituras."
      breadcrumbItems={[{label: 'Viagens', href: ROUTES.viagens}, {label: 'Pendências de KM'}]}
    >
      {error ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className={`${STAT_CARD_GRID_CLASS} mb-4`}>
        <StatCard title="Viagens pendentes" value={String(summary.total)} subtitle="Concluídas sem KM real válido" />
        <StatCard
          title="Só com KM planejado"
          value={String(summary.withPlannedOnly)}
          subtitle="O planejado não é usado como realizado"
        />
        <StatCard
          title="Sem odômetro inicial e final"
          value={String(summary.byIssue.missing_both)}
          subtitle={`${summary.byIssue.missing_initial} sem inicial · ${summary.byIssue.missing_final} sem final`}
        />
      </div>

      <Alert className="mb-4">
        <Info />
        <AlertDescription>
          Nenhum valor é preenchido automaticamente e o KM planejado não substitui a leitura real. Para regularizar, abra a
          viagem e use &quot;Corrigir KM&quot; com as leituras do odômetro (diário de bordo, tacógrafo, rastreador ou
          abastecimento com hodômetro).{' '}
          {canCorrect
            ? 'Cada correção registra usuário, data, valores anteriores e novos e o motivo.'
            : 'A correção exige a permissão específica de correção de KM.'}
        </AlertDescription>
      </Alert>

      <TableContainer>
        <DataTable
          data={rows}
          getRowKey={(row) => row.id}
          emptyTitle="Nenhuma pendência de KM"
          emptyDescription="Todas as viagens concluídas têm odômetro inicial e final válidos."
          columns={[
            {
              id: 'trip',
              header: 'Viagem',
              cell: (row) => (
                <div className="flex flex-col">
                  <Link href={ROUTES.viagemDetail(row.id)} className="font-medium hover:underline">
                    {row.tripNumber}
                  </Link>
                  <span className="text-xs text-muted-foreground">{formatDateTimeBr(row.completedAt)}</span>
                </div>
              ),
            },
            {
              id: 'context',
              header: 'Veículo · rota · cliente',
              cell: (row) => (
                <div className="flex flex-col text-xs">
                  <span>{row.vehicleLabel ?? 'Sem veículo'}</span>
                  <span className="text-muted-foreground">{row.routeLabel ?? 'Sem rota'}</span>
                  <span className="text-muted-foreground">{row.customerLabel ?? 'Sem cliente'}</span>
                </div>
              ),
            },
            {
              id: 'issue',
              header: 'Situação',
              cell: (row) => <Badge variant="warning">{TRIP_ODOMETER_ISSUE_LABELS[row.issue]}</Badge>,
            },
            {
              id: 'initial',
              header: 'KM inicial',
              className: 'text-right',
              headerClassName: 'text-right',
              cell: (row) => km(row.initialOdometerKm),
            },
            {
              id: 'final',
              header: 'KM final',
              className: 'text-right',
              headerClassName: 'text-right',
              cell: (row) => km(row.finalOdometerKm),
            },
            {
              id: 'planned',
              header: 'KM planejado (referência)',
              className: 'text-right',
              headerClassName: 'text-right',
              cell: (row) => km(row.plannedDistanceKm),
            },
          ]}
        />
      </TableContainer>
    </PageTemplate>
  );
}

export {TripOdometerPendenciesView};
