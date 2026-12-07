import {Landmark} from 'lucide-react';
import Link from 'next/link';

import {Badge} from '@/components/ui/badge';
import {buttonVariants} from '@/components/ui/button';
import {Card, CardContent, CardDescription, CardHeader, CardTitle} from '@/components/ui/card';
import {ROUTES} from '@/constants/routes/paths';

import {overdueFinancingSeverity} from '../model/dre-financing';
import {formatCents} from '../model/format';
import type {DashboardFinancingResult} from '../queries/financing-dre-queries';

const percent = (value: number | null) =>
  value === null ? '—' : `${value.toLocaleString('pt-BR', {minimumFractionDigits: 1, maximumFractionDigits: 1})}%`;
const perKm = (cents: number | null) =>
  cents === null
    ? '—'
    : `${(cents / 100).toLocaleString('pt-BR', {style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 4})}/km`;
const count = (n: number, one: string, many: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;

function Indicator({
  title,
  value,
  hint,
  tone,
}: {
  title: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: 'critical' | 'warning';
}) {
  const toneClass = tone === 'critical' ? 'text-destructive' : tone === 'warning' ? 'text-warning' : '';
  return (
    <div className="rounded-lg border border-border bg-card px-3.5 py-3">
      <p className="text-xs text-muted-foreground">{title}</p>
      <p className={`font-financial text-lg font-semibold tabular-nums ${toneClass}`}>{value}</p>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/**
 * Card "Financiamentos" do Dashboard Executivo (planejamento, seções 8–9).
 * Os indicadores atuais do Dashboard não mudam: este card é somado abaixo
 * deles, só com o módulo habilitado, financiamentos:read e contratos.
 */
export function DashboardFinancingCard({
  data,
  failed = false,
  today,
}: {
  data: DashboardFinancingResult | null;
  failed?: boolean;
  /** Data civil de São Paulo: a cor das vencidas segue a severidade do alerta (até 30 dias, Atenção). */
  today?: string;
}) {
  if (!failed && (!data || data.kind === 'none')) return null;

  const header = (
    <CardHeader className="px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          <Landmark className="size-4" aria-hidden /> Financiamentos
        </CardTitle>
        <Link href={ROUTES.financiamentos} className={buttonVariants({variant: 'outline', size: 'sm'})}>
          Ver financiamentos
        </Link>
      </div>
      <CardDescription>
        Custo financeiro fora do Lucro Operacional. Amortização não é despesa: só a paga reduz o saldo devedor. Sem depreciação.
      </CardDescription>
    </CardHeader>
  );

  if (failed || !data || data.kind !== 'ok') {
    return (
      <Card className="gap-4 py-5">
        {header}
        <CardContent className="px-5">
          <p className="text-sm text-destructive">
            Não foi possível carregar os financiamentos. Os demais indicadores do Dashboard não foram afetados.
          </p>
        </CardContent>
      </Card>
    );
  }

  const {position, period} = data;
  return (
    <Card className="gap-4 py-5">
      {header}
      <CardContent className="space-y-5 px-5">
        <section className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-muted-foreground">Posição atual</h3>
            <Badge variant="outline" className="text-[11px] font-medium text-muted-foreground">
              Não muda com o período
            </Badge>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <Indicator
              title="Veículos financiados"
              value={position.financedVehicles.toLocaleString('pt-BR')}
              hint={count(position.activeContracts, 'contrato ativo', 'contratos ativos')}
            />
            <Indicator title="Parcelas mensais vigentes" value={formatCents(position.monthlyInstallmentsCents)} hint="soma dos contratos ativos" />
            <Indicator
              title="Saldo devedor"
              value={formatCents(position.outstandingPrincipalCents)}
              hint={
                position.remainingNominalUnknownCents > 0
                  ? `+ ${formatCents(position.remainingNominalUnknownCents)} de parcelas a vencer sem composição (não é saldo devedor)`
                  : 'contratos com composição conhecida'
              }
            />
            <Indicator
              title="Parcelas vencidas"
              value={formatCents(position.overdue.cents)}
              hint={position.overdue.count === 0 ? 'nenhuma parcela vencida' : count(position.overdue.count, 'parcela', 'parcelas')}
              tone={position.overdue.count > 0 ? overdueFinancingSeverity(position.overdue.oldestDueDate, today) : undefined}
            />
            <Indicator
              title="Próximos vencimentos (30 dias)"
              value={formatCents(position.upcoming30.cents)}
              hint={count(position.upcoming30.count, 'parcela', 'parcelas')}
            />
          </div>
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-medium text-muted-foreground">No período</h3>
          {period === null ? (
            <p className="text-sm text-muted-foreground">
              {data.costCenterFilter
                ? 'Com filtro de centro de custo, o custo financeiro não é exibido: ele não pertence a um centro de custo.'
                : 'Selecione um período para ver o custo financeiro.'}
            </p>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                <Indicator
                  title="Juros e encargos"
                  value={formatCents(period.interestAndChargesCents)}
                  hint={period.lateChargesCents !== 0 ? `+ ${formatCents(period.lateChargesCents)} de encargos de atraso` : 'mês de vencimento da parcela'}
                />
                <Indicator
                  title="Amortização paga"
                  value={formatCents(period.paidAmortizationCents)}
                  hint={`fora do resultado · programada ${formatCents(period.amortizationCents)}`}
                />
                <Indicator title="Custo financeiro médio por km" value={perKm(period.financialCostPerKmCents)} />
                <Indicator
                  title="Participação no custo da frota"
                  value={percent(period.fleetCostSharePercent)}
                  hint="custo financeiro ÷ (custos operacionais + custo financeiro)"
                />
              </div>
              {!period.includesUnallocated && (
                <p className="text-xs text-muted-foreground">
                  Com filtro de cliente, rota ou motorista, entra só a parte rateada às viagens filtradas.
                </p>
              )}
              {period.includesUnallocated && period.partialMonths && (
                <p className="text-xs text-muted-foreground">
                  O período corta algum mês ao meio: desse mês entra só a parte rateada às viagens do período.
                </p>
              )}
            </>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
