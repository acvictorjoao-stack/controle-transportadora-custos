'use client';

import {Landmark} from 'lucide-react';
import Link from 'next/link';

import {DataTable} from '@/components/data-display/data-table';
import {TableContainer} from '@/components/data-display/table-container';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {buttonVariants} from '@/components/ui/button';
import {Card, CardContent, CardHeader, CardTitle} from '@/components/ui/card';
import {ROUTES} from '@/constants/routes/paths';

import {formatCents} from '../model/format';
import type {VehicleProfitabilityFinancingRow} from '../model/vehicle-cost';
import type {ProfitabilityFinancingColumns} from '../queries/financing-cost-queries';

export interface FinancingProfitabilityPanelProps {
  data: ProfitabilityFinancingColumns | null;
  /** Filtro de centro de custo: o custo financeiro não tem centro de custo. */
  costCenterFilter?: boolean;
  error?: string | null;
}

const percent = (value: number | null) =>
  value === null ? '—' : `${value.toLocaleString('pt-BR', {minimumFractionDigits: 1, maximumFractionDigits: 1})}%`;
const perKm = (cents: number | null) =>
  cents === null ? '—' : `${(cents / 100).toLocaleString('pt-BR', {style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 4})}/km`;

/**
 * Colunas novas da rentabilidade por veículo (etapa 6), ao lado das atuais:
 * os valores e o Lucro Operacional da tela não mudam.
 */
export function FinancingProfitabilityPanel({data, costCenterFilter, error}: FinancingProfitabilityPanelProps) {
  const header = (
    <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
      <CardTitle className="flex items-center gap-2 text-base">
        <Landmark className="size-4" /> Financiamentos: custo financeiro por veículo
      </CardTitle>
      <Link href={ROUTES.financiamentosCustoPorVeiculo} className={buttonVariants({variant: 'outline', size: 'sm'})}>
        Custo por veículo
      </Link>
    </CardHeader>
  );

  if (costCenterFilter) {
    return (
      <Card className="mt-6">
        {header}
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Com filtro de centro de custo, o custo financeiro dos financiamentos não é exibido: ele não pertence a um centro de
            custo.
          </p>
        </CardContent>
      </Card>
    );
  }

  if (error || !data) {
    return (
      <Card className="mt-6">
        {header}
        <CardContent>
          <Alert variant="destructive">
            <AlertDescription>{error ?? 'Não foi possível carregar o custo dos financiamentos.'}</AlertDescription>
          </Alert>
        </CardContent>
      </Card>
    );
  }

  if (data.rows.length === 0) return null;

  const num = (id: string, header: string, cell: (r: VehicleProfitabilityFinancingRow) => React.ReactNode) => ({
    id,
    header,
    className: 'text-right tabular-nums whitespace-nowrap',
    headerClassName: 'text-right whitespace-nowrap',
    cell,
  });

  const columns = [
    {id: 'vehicle', header: 'Veículo', className: 'whitespace-nowrap', cell: (r: VehicleProfitabilityFinancingRow) => r.label},
    num('profit', 'Lucro Operacional', (r) => formatCents(r.operationalProfitCents)),
    num('financial', 'Custo financeiro', (r) => (
      <span title={`Rateado às viagens ${formatCents(r.allocatedCents)} · não rateado ${formatCents(r.unallocatedCents)}`}>
        {formatCents(r.financialCostCents)}
        {r.unallocatedCents !== 0 && (
          <span className="block text-xs text-muted-foreground">{formatCents(r.unallocatedCents)} não rateado</span>
        )}
      </span>
    )),
    num('result', 'Resultado após custos financeiros', (r) => (
      <span className={r.resultAfterFinancingCents !== null && r.resultAfterFinancingCents < 0 ? 'text-destructive' : undefined}>
        {formatCents(r.resultAfterFinancingCents)}
      </span>
    )),
    num('margin', 'Margem após custos financeiros', (r) => percent(r.marginAfterFinancingPercent)),
    num('costPerKm', 'Custo total/km', (r) => perKm(r.totalCostPerKmCents)),
    num('amortization', 'Amortização programada', (r) => formatCents(r.amortizationCents)),
    num('paidAmortization', 'Amortização paga', (r) => formatCents(r.paidAmortizationCents)),
    num('cashPerKm', 'Parcelas programadas/km (ref.)', (r) => perKm(r.cashReferencePerKmCents)),
  ];

  return (
    <Card className="mt-6">
      {header}
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Colunas novas, ao lado da análise acima: o Lucro Operacional e os totais atuais não mudam. Custo financeiro = juros e
          encargos (mês da parcela) + multa e mora (mês do pagamento), rateado às viagens pelo km de cada mês. Amortização não é
          custo: a <strong>programada</strong> é o principal das parcelas que vencem no período, pagas ou não; a{' '}
          <strong>paga</strong> é o principal efetivamente quitado no período (menos estornos), o que de fato reduziu o saldo
          devedor. &quot;Parcelas programadas/km&quot; é só referência, não é caixa. Sem depreciação.
        </p>
        {!data.includesUnallocated && (
          <p className="text-xs text-muted-foreground">
            Com filtro de cliente, rota ou motorista, entra só a parte rateada às viagens filtradas (sem o não rateado do veículo).
          </p>
        )}
        {data.includesUnallocated && data.partialMonths && (
          <p className="text-xs text-muted-foreground">
            O período corta algum mês ao meio: desses meses entra só a parte rateada às viagens do período; o não rateado e a
            amortização entram apenas para meses inteiros.
          </p>
        )}
        {data.totals.noVehicleCents > 0 && (
          <p className="text-xs text-muted-foreground">
            {formatCents(data.totals.noVehicleCents)} de meses sem veículo vigente no contrato não pertencem a nenhum veículo.
          </p>
        )}
        <TableContainer>
          <DataTable columns={columns} data={data.rows} getRowKey={(r) => r.vehicleId} emptyTitle="Sem custo de financiamento" />
        </TableContainer>
        <p className="text-sm">
          Total do custo financeiro no período: <strong className="tabular-nums">{formatCents(data.totals.financialCostCents)}</strong>
          <span className="text-muted-foreground">
            {' '}
            (rateado {formatCents(data.totals.allocatedCents)} · não rateado {formatCents(data.totals.unallocatedCents)})
          </span>
        </p>
      </CardContent>
    </Card>
  );
}
