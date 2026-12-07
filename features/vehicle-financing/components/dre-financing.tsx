import {Landmark, TriangleAlert} from 'lucide-react';
import Link from 'next/link';

import {Alert, AlertDescription} from '@/components/ui/alert';
import {buttonVariants} from '@/components/ui/button';
import {Card, CardContent, CardHeader, CardTitle} from '@/components/ui/card';
import {ROUTES} from '@/constants/routes/paths';

import {resultAfterFinancingCents} from '../model/dre-financing';
import {formatCents} from '../model/format';
import type {DreFinancingResult} from '../queries/financing-dre-queries';

export type DreFinancingState = DreFinancingResult | {kind: 'error'};

function Line({label, cents, emphasize = false}: {label: string; cents: number | null; emphasize?: boolean}) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className={emphasize ? 'font-medium' : 'text-muted-foreground'}>{label}</span>
      <span
        className={`font-financial tabular-nums ${emphasize ? 'font-semibold' : ''} ${
          cents !== null && cents < 0 ? 'text-destructive' : ''
        }`}
      >
        {cents === null ? '—' : formatCents(cents)}
      </span>
    </div>
  );
}

/**
 * Linhas novas abaixo do Lucro Operacional (planejamento, seções 6–7). O Lucro
 * Operacional acima não é recalculado: o resultado é ele menos o custo financeiro.
 */
export function DreFinancingResultLines({
  state,
  operatingProfit,
}: {
  state: DreFinancingState;
  /** Lucro Operacional do DRE, em reais; null no modo só custos. */
  operatingProfit: number | null;
}) {
  if (state.kind === 'none') return null;
  const wrap = (content: React.ReactNode) => <div className="space-y-2 border-t pt-3">{content}</div>;

  if (state.kind === 'error') {
    return wrap(
      <p className="text-xs text-destructive">
        Não foi possível carregar os custos de financiamento. O Lucro Operacional acima não foi afetado.
      </p>,
    );
  }
  if (state.kind === 'cost-center') {
    return wrap(
      <p className="text-xs text-muted-foreground">
        Custos de financiamento não exibidos: com filtro de centro de custo, eles não pertencem a um centro de custo.
      </p>,
    );
  }
  if (state.kind === 'no-period') {
    return wrap(
      <p className="text-xs text-muted-foreground">
        Custos de financiamento: selecione um período (de e até) para vê-los abaixo do Lucro Operacional.
      </p>,
    );
  }

  const {figures} = state;
  return wrap(
    <>
      <Line label="(−) Juros e encargos de financiamentos" cents={figures.interestAndChargesCents} />
      <Line label="(−) Encargos de atraso" cents={figures.lateChargesCents} />
      <Line
        label="= Resultado após custos financeiros"
        cents={resultAfterFinancingCents(operatingProfit, figures.financialCostCents)}
        emphasize
      />
    </>,
  );
}

/**
 * Informações fora do resultado: amortização e pagamentos (caixa) nunca são
 * despesa no DRE. Avisos de composição desconhecida e das regras de período.
 */
export function DreFinancingPanel({state}: {state: DreFinancingState}) {
  if (state.kind !== 'ok') return null;
  const {figures} = state;
  const unknown = figures.unknownComposition;
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <Landmark className="size-4" aria-hidden /> Financiamentos: fora do resultado
        </CardTitle>
        <Link href={ROUTES.financiamentosCustoPorVeiculo} className={buttonVariants({variant: 'outline', size: 'sm'})}>
          Custo por veículo
        </Link>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <p className="text-xs text-muted-foreground">Amortização paga no período</p>
            <p className="font-financial text-lg font-semibold tabular-nums">{formatCents(figures.paidAmortizationCents)}</p>
            <p className="text-xs text-muted-foreground">
              Principal quitado (menos estornos): reduziu o saldo devedor. Não é despesa. Programada no período (parcelas que
              vencem nele, pagas ou não): {formatCents(figures.amortizationCents)}.
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Pagamentos de financiamento no período (caixa)</p>
            {figures.paymentsCents === null ? (
              <p className="text-xs text-muted-foreground">
                O pagamento é do contrato: aparece sem filtros de filial, veículo, cliente, rota ou motorista.
              </p>
            ) : (
              <>
                <p className="font-financial text-lg font-semibold tabular-nums">{formatCents(figures.paymentsCents)}</p>
                <p className="text-xs text-muted-foreground">Saída de caixa, menos estornos. Não é despesa.</p>
              </>
            )}
          </div>
        </div>

        {unknown.count > 0 && (
          <Alert>
            <TriangleAlert className="size-4 text-warning" aria-hidden />
            <AlertDescription>
              {unknown.count === 1 ? '1 parcela' : `${unknown.count} parcelas`} com vencimento no período (
              {formatCents(unknown.cents)}) {unknown.count === 1 ? 'está' : 'estão'} sem composição de juros e principal. O
              custo financeiro delas não foi calculado nem estimado: informe a composição no contrato para que ele apareça.
            </AlertDescription>
          </Alert>
        )}

        <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          <li>
            Juros e encargos entram no mês de vencimento da parcela; encargos de atraso, no mês do pagamento. Não incluem
            amortização. Sem depreciação.
          </li>
          {!figures.includesUnallocated && (
            <li>Com filtro de cliente, rota ou motorista, entra só a parte rateada às viagens filtradas.</li>
          )}
          {figures.includesUnallocated && figures.partialMonths && (
            <li>
              O período corta algum mês ao meio: desse mês entra só a parte rateada às viagens do período; o não rateado e a
              amortização entram apenas para meses inteiros.
            </li>
          )}
        </ul>
      </CardContent>
    </Card>
  );
}
