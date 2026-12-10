'use client';

import {CalendarRange, Gauge, Route as RouteIcon, Wallet} from 'lucide-react';
import Link from 'next/link';
import {usePathname, useRouter, useSearchParams} from 'next/navigation';

import {DataTable} from '@/components/data-display/data-table';
import {StatCard} from '@/components/data-display/stat-card';
import {TableContainer} from '@/components/data-display/table-container';
import {PageTemplate} from '@/components/layout/page-template';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Card, CardContent, CardHeader, CardTitle} from '@/components/ui/card';
import {nativeControlClassName} from '@/components/ui/form-styles';
import {ROUTES} from '@/constants/routes/paths';
import {formatDate} from '@/lib/formatting/date';

import {formatCents, formatMonthLabel} from '../model/format';
import type {VehicleCostMonthRow} from '../model/vehicle-cost';
import type {VehicleCostReport, VehicleCostTrailRow} from '../queries/financing-cost-queries';
import {FinancingSubnav} from './financing-subnav';

export interface VehicleCostViewProps {
  report: VehicleCostReport | null;
  years: number[];
  error: string | null;
}

type Row = VehicleCostMonthRow & {label: string};

const km = (value: number) => `${value.toLocaleString('pt-BR', {maximumFractionDigits: 1})} km`;
const perKm = (cents: number | null) =>
  cents === null ? '—' : `${(cents / 100).toLocaleString('pt-BR', {style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 4})}/km`;

export function VehicleCostView({report, years, error}: VehicleCostViewProps) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  function go(patch: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const query = next.toString();
    router.push(query ? `${pathname}?${query}` : pathname);
  }

  const totals = (report?.rows ?? []).reduce(
    (acc, r) => ({
      financial: acc.financial + r.financialCostCents,
      amortization: acc.amortization + r.amortizationCents,
      paidAmortization: acc.paidAmortization + r.paidAmortizationCents,
      unallocated: acc.unallocated + r.unallocatedCents,
      km: acc.km + r.km,
    }),
    {financial: 0, amortization: 0, paidAmortization: 0, unallocated: 0, km: 0},
  );

  const num = (id: keyof Row, header: string, render: (r: Row) => React.ReactNode) => ({
    id: String(id),
    header,
    className: 'text-right tabular-nums whitespace-nowrap',
    headerClassName: 'text-right whitespace-nowrap',
    cell: render,
  });

  const columns = [
    {
      id: 'vehicle',
      header: 'Veículo',
      className: 'whitespace-nowrap',
      cell: (r: Row) => (
        <button type="button" className="text-left hover:underline" onClick={() => go({veiculo: r.vehicleId})}>
          {r.label}
        </button>
      ),
    },
    {id: 'month', header: 'Mês', className: 'whitespace-nowrap', cell: (r: Row) => formatMonthLabel(r.month)},
    num('financialCostCents', 'Custo financeiro', (r) => formatCents(r.financialCostCents)),
    num('amortizationCents', 'Amortização programada', (r) => formatCents(r.amortizationCents)),
    num('paidAmortizationCents', 'Amortização paga', (r) => formatCents(r.paidAmortizationCents)),
    num('installmentTotalCents', 'Parcelas do mês', (r) => formatCents(r.installmentTotalCents)),
    num('km', 'Km do mês', (r) => (
      <span title={`Km real (odômetro) ${km(r.odometerKm)} em ${r.tripCount} viagem(ns) · planejado sem odômetro ${km(r.plannedKm)}, fora do rateio`}>
        {km(r.km)}
        {r.plannedKm > 0 && <span className="block text-xs text-warning">+{km(r.plannedKm)} planejado sem odômetro (fora do rateio)</span>}
      </span>
    )),
    num('financialCostPerKmCents', 'Custo financeiro/km', (r) => perKm(r.financialCostPerKmCents)),
    num('allocatedCents', 'Rateado às viagens', (r) => formatCents(r.allocatedCents)),
    num('unallocatedCents', 'Não rateado', (r) =>
      r.unallocatedCents ? (
        <span title="Sem km de viagens concluídas no mês: o custo fica no veículo, fora das viagens.">{formatCents(r.unallocatedCents)}</span>
      ) : (
        formatCents(0)
      ),
    ),
    num('cashReferencePerKmCents', 'Parcelas programadas/km (ref.)', (r) => perKm(r.cashReferencePerKmCents)),
  ];

  const trailColumns = [
    {id: 'month', header: 'Mês', className: 'whitespace-nowrap', cell: (t: VehicleCostTrailRow) => formatMonthLabel(t.month)},
    {
      id: 'trip',
      header: 'Viagem',
      cell: (t: VehicleCostTrailRow) =>
        t.kind === 'unallocated' ? (
          <Badge variant="warning">Não rateado (sem km no mês)</Badge>
        ) : (
          <span>
            {t.tripNumber ?? '—'}
            {t.completedDate && <span className="block text-xs text-muted-foreground">concluída {formatDate(t.completedDate)}</span>}
          </span>
        ),
    },
    {
      id: 'km',
      header: 'Km da viagem / do mês',
      className: 'whitespace-nowrap tabular-nums',
      cell: (t: VehicleCostTrailRow) =>
        t.kind === 'allocated' ? (
          <span>
            {km(t.tripKm ?? 0)} / {km(t.monthKm ?? 0)}
          </span>
        ) : (
          '—'
        ),
    },
    {
      id: 'contract',
      header: 'Contrato · parcelas',
      cell: (t: VehicleCostTrailRow) => (
        <Link href={ROUTES.financiamentosContratoDetail(t.financingId)} className="hover:underline">
          {t.financingTitle}
          <span className="block text-xs text-muted-foreground">parcela(s) {t.installmentNumbers.join(', ') || '—'}</span>
        </Link>
      ),
    },
    {
      id: 'amount',
      header: 'Valor',
      className: 'text-right tabular-nums whitespace-nowrap',
      headerClassName: 'text-right',
      cell: (t: VehicleCostTrailRow) => formatCents(t.amountCents),
    },
  ];

  return (
    <PageTemplate title="Custo por veículo" description="Custo financeiro do financiamento por veículo e mês, com o rateio por km">
      <FinancingSubnav />
      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {report && (
        <div className="space-y-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <label className="flex items-center gap-2 text-sm" htmlFor="vfc-year">
              <span className="text-muted-foreground">Ano</span>
              <select
                id="vfc-year"
                className={`${nativeControlClassName} w-auto`}
                value={report.year}
                onChange={(e) => go({ano: e.target.value, veiculo: null})}
              >
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm" htmlFor="vfc-vehicle">
              <span className="text-muted-foreground">Veículo</span>
              <select
                id="vfc-vehicle"
                className={`${nativeControlClassName} w-auto min-w-48`}
                value={report.vehicleId ?? ''}
                onChange={(e) => go({veiculo: e.target.value || null})}
              >
                <option value="">Todos</option>
                {report.vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard title="Custo financeiro" value={formatCents(totals.financial)} subtitle="Juros, encargos, multa e mora" icon={<Wallet />} />
            <StatCard
              title="Amortização paga"
              value={formatCents(totals.paidAmortization)}
              subtitle={`Reduziu o saldo devedor · programada ${formatCents(totals.amortization)}; não é custo`}
              icon={<CalendarRange />}
            />
            <StatCard
              title="Não rateado"
              value={formatCents(totals.unallocated)}
              subtitle="Meses sem km: fica no veículo, fora das viagens"
              icon={<RouteIcon />}
            />
            <StatCard
              title="Custo financeiro por km"
              value={perKm(totals.km > 0 ? totals.financial / totals.km : null)}
              subtitle={`${km(totals.km)} em viagens concluídas`}
              icon={<Gauge />}
            />
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Mês a mês</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Cada mês usa só o próprio km real: viagens concluídas no mês com odômetro inicial e final. Viagem sem odômetro não recebe rateio, mesmo com km planejado. A divisão entre
                veículos segue os percentuais vigentes no último dia do mês. &quot;Parcelas programadas/km&quot; é só referência
                (parcela inteira, paga ou não), não é caixa e nunca entra no resultado. Sem depreciação.
              </p>
              {report.usesPlannedKm && (
                <p className="text-xs text-warning">
                  Há meses com viagens concluídas sem odômetro: elas ficam fora do rateio (o km planejado não é usado). Corrija o
                  odômetro dessas viagens em Viagens › Pendências de KM.
                </p>
              )}
              {report.noVehicleCents > 0 && (
                <p className="text-xs text-muted-foreground">
                  {formatCents(report.noVehicleCents)} de meses sem veículo vigente no contrato ficaram fora de todos os veículos.
                </p>
              )}
              <TableContainer>
                <DataTable
                  columns={columns}
                  data={report.rows}
                  getRowKey={(r) => `${r.vehicleId}|${r.month}`}
                  emptyTitle="Sem custo de financiamento no ano"
                  emptyDescription="Os valores aparecem quando há parcelas de contratos com veículos vinculados."
                />
              </TableContainer>
            </CardContent>
          </Card>

          {report.vehicleId && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Histórico do rateio por viagem</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  Parte de cada viagem = custo financeiro do mês × km da viagem ÷ km do mês, com os centavos distribuídos para a
                  soma bater com o custo do mês.
                </p>
                <TableContainer>
                  <DataTable
                    columns={trailColumns}
                    data={report.trail}
                    getRowKey={(t) => t.key}
                    emptyTitle="Sem rateio no ano"
                  />
                </TableContainer>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </PageTemplate>
  );
}
