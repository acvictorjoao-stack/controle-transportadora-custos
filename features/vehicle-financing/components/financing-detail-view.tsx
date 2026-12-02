'use client';

import {ArrowLeft, Ban, CheckCircle2, FileText, ListChecks, Lock, Pencil, RotateCcw, Truck, XCircle} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import {RowActionsMenu, RowActionsMenuItem} from '@/components/common/row-actions-menu';
import {DataTable} from '@/components/data-display/data-table';
import {StatCard} from '@/components/data-display/stat-card';
import {TableContainer} from '@/components/data-display/table-container';
import {PageTemplate} from '@/components/layout/page-template';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button, buttonVariants} from '@/components/ui/button';
import {Card, CardContent, CardHeader, CardTitle} from '@/components/ui/card';
import {TabsNav} from '@/components/ui/tabs-nav';
import {ROUTES} from '@/constants/routes/paths';
import type {SupplierSelectOption} from '@/features/suppliers/types';
import type {VehicleSelectOption} from '@/features/vehicles/types';
import {formatDate, formatDateTime} from '@/lib/formatting/date';
import {STORAGE_FILE_ROUTE} from '@/lib/storage/private-files';
import {FINANCIAL_STORAGE_BUCKET} from '@/lib/storage/buckets';

import {cancelFinancingAction, cancelInstallmentAction} from '../actions/financing-actions';
import {
  ALLOCATION_SOURCE_LABELS,
  AMORTIZATION_SYSTEM_LABELS,
  type FinancingAction,
  HISTORY_ACTION_LABELS,
  HISTORY_ENTITY_LABELS,
  PAYMENT_METHOD_LABELS,
  receiptAccess,
} from '../constants';
import {formatCents, formatMonthlyRate, formatShare} from '../model/format';
import {sumMonthTotals, totalsByMonth} from '../model/monthly-totals';
import {canCancelInstallment, canReceivePayment, canSetComposition} from '../model/payment-preview';
import type {
  FinancingDetail,
  FinancingHistoryView,
  FinancingInstallmentView,
  FinancingPaymentContext,
  FinancingPaymentView,
  FinancingVehicleLinkView,
} from '../model/view-types';
import {CompositionBadge, FinancingStatusBadge, InstallmentStatusBadge} from './financing-badges';
import {InstallmentCompositionDialog, PaymentReversalDialog, ReasonDialog, VehicleLinksDialog} from './financing-dialogs';
import {FinancingFormModal} from './financing-form-modal';
import {FinancingSubnav} from './financing-subnav';
import {InstallmentPaymentDialog} from './installment-payment-dialog';
import {MonthlyFiguresTable} from './monthly-figures-table';

const TABS = [
  {id: 'resumo', label: 'Resumo'},
  {id: 'parcelas', label: 'Parcelas'},
  {id: 'pagamentos', label: 'Pagamentos'},
  {id: 'veiculos', label: 'Veículos'},
  {id: 'custos', label: 'Custos mensais'},
  {id: 'historico', label: 'Histórico'},
] as const;
type TabId = (typeof TABS)[number]['id'];

export interface FinancingDetailViewProps {
  detail: FinancingDetail;
  can: Record<FinancingAction, boolean>;
  companyId: string;
  /** Pode abrir comprovantes (financeiro:read, policy de leitura da 097). */
  canReadReceipts: boolean;
  vehicles: VehicleSelectOption[];
  suppliers: SupplierSelectOption[];
}

function receiptHref(path: string): string {
  return `${STORAGE_FILE_ROUTE}/${FINANCIAL_STORAGE_BUCKET}/${path}`;
}

const RECEIPT_DENIED_MESSAGE =
  'Você não tem permissão para abrir comprovantes. Abrir arquivos financeiros exige a permissão de leitura do Financeiro.';

function ReceiptCell({path, canRead}: {path: string | null; canRead: boolean}) {
  const access = receiptAccess(path, canRead);
  if (access === 'none') return <>—</>;
  if (access === 'denied') {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title={RECEIPT_DENIED_MESSAGE}>
        <Lock className="size-3.5 shrink-0" aria-hidden />
        <span>
          Anexado
          <span className="block">sem permissão para abrir</span>
        </span>
        <span className="sr-only">{RECEIPT_DENIED_MESSAGE}</span>
      </span>
    );
  }
  return (
    <a href={receiptHref(path!)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
      <FileText className="size-4" /> Abrir
    </a>
  );
}

export function FinancingDetailView({detail, can, companyId, canReadReceipts, vehicles, suppliers}: FinancingDetailViewProps) {
  const {contract, balance} = detail;
  const [tab, setTab] = React.useState<TabId>('resumo');
  const [editOpen, setEditOpen] = React.useState(false);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const [linksOpen, setLinksOpen] = React.useState(false);
  const [paying, setPaying] = React.useState<FinancingInstallmentView | null>(null);
  const [composing, setComposing] = React.useState<FinancingInstallmentView | null>(null);
  const [cancellingInstallment, setCancellingInstallment] = React.useState<FinancingInstallmentView | null>(null);
  const [reversing, setReversing] = React.useState<FinancingPaymentView | null>(null);
  const [menu, setMenu] = React.useState<string | null>(null);

  const paymentContext: FinancingPaymentContext = {
    financingId: contract.id,
    financingTitle: contract.title,
    creditorName: contract.creditorName,
    financingStatus: contract.status,
    allowsPartialPayment: contract.allowsPartialPayment,
    paymentAllocationRule: contract.paymentAllocationRule,
  };
  const active = contract.status === 'active';
  const hasValidPayment = detail.installments.some((i) => i.hasValidPayment);
  const currentLinks = detail.links.filter(
    (l) => l.startDate <= detail.today && (l.endDate === null || l.endDate >= detail.today),
  );
  const months = React.useMemo(() => totalsByMonth(detail.monthly), [detail.monthly]);
  const monthsTotal = React.useMemo(() => sumMonthTotals(months, 'total'), [months]);
  const contractInterest = detail.installments
    .filter((i) => i.status !== 'cancelled')
    .reduce((sum, i) => sum + (i.interestCents ?? 0), 0);

  const installmentColumns = [
    {id: 'number', header: 'Nº', className: 'w-12 tabular-nums', cell: (r: FinancingInstallmentView) => r.number},
    {id: 'due', header: 'Vencimento', className: 'whitespace-nowrap', cell: (r: FinancingInstallmentView) => formatDate(r.dueDate)},
    {
      id: 'principal',
      header: 'Amortização',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (r: FinancingInstallmentView) => formatCents(r.principalCents),
    },
    {
      id: 'interest',
      header: 'Juros',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (r: FinancingInstallmentView) => formatCents(r.interestCents),
    },
    {
      id: 'charges',
      header: 'Encargos',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (r: FinancingInstallmentView) => formatCents(r.chargesCents),
    },
    {
      id: 'total',
      header: 'Parcela',
      className: 'text-right font-medium tabular-nums',
      headerClassName: 'text-right',
      cell: (r: FinancingInstallmentView) => formatCents(r.totalCents),
    },
    {
      id: 'paid',
      header: 'Pago',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (r: FinancingInstallmentView) => formatCents(r.paidTotalCents),
    },
    {id: 'composition', header: 'Composição', cell: (r: FinancingInstallmentView) => <CompositionBadge source={r.compositionSource} />},
    {
      id: 'status',
      header: 'Status',
      cell: (r: FinancingInstallmentView) => (
        <div className="flex flex-col gap-0.5">
          <InstallmentStatusBadge status={r.status} isOverdue={r.isOverdue} />
          {r.isOverdue && <span className="text-xs text-destructive">{r.daysOverdue} dia(s)</span>}
        </div>
      ),
    },
    {
      id: 'actions',
      header: '',
      className: 'w-12',
      cell: (r: FinancingInstallmentView) => {
        const pay = can.create && canReceivePayment(r, paymentContext);
        const compose = can.update && active && canSetComposition(r);
        const cancel = can.update && active && canCancelInstallment(r);
        if (!pay && !compose && !cancel) return null;
        return (
          <RowActionsMenu open={menu === r.id} onOpenChange={(open) => setMenu(open ? r.id : null)}>
            {pay && (
              <RowActionsMenuItem onClick={() => {
                setMenu(null);
                setPaying(r);
              }}>
                <CheckCircle2 className="size-4" /> Registrar pagamento
              </RowActionsMenuItem>
            )}
            {compose && (
              <RowActionsMenuItem onClick={() => {
                setMenu(null);
                setComposing(r);
              }}>
                <ListChecks className="size-4" /> Informar composição do credor
              </RowActionsMenuItem>
            )}
            {cancel && (
              <RowActionsMenuItem destructive onClick={() => {
                setMenu(null);
                setCancellingInstallment(r);
              }}>
                <XCircle className="size-4" /> Cancelar parcela
              </RowActionsMenuItem>
            )}
          </RowActionsMenu>
        );
      },
    },
  ];

  const paymentColumns = [
    {id: 'date', header: 'Data', className: 'whitespace-nowrap', cell: (p: FinancingPaymentView) => formatDate(p.paymentDate)},
    {
      id: 'kind',
      header: 'Movimento',
      cell: (p: FinancingPaymentView) =>
        p.kind === 'reversal' ? (
          <Badge variant="destructive">Estorno</Badge>
        ) : p.reversed ? (
          <Badge variant="outline">Pagamento estornado</Badge>
        ) : (
          <Badge variant="success">Pagamento</Badge>
        ),
    },
    {id: 'installment', header: 'Parcela', className: 'tabular-nums', cell: (p: FinancingPaymentView) => p.installmentNumber ?? '—'},
    {
      id: 'amount',
      header: 'Valor',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (p: FinancingPaymentView) => formatCents(p.kind === 'reversal' ? -p.amountCents : p.amountCents),
    },
    {
      id: 'applied',
      header: 'Aplicação',
      cell: (p: FinancingPaymentView) => (
        <div className="space-y-0.5 text-xs">
          <div>Juros {formatCents(p.appliedInterestCents)} · Principal {formatCents(p.appliedPrincipalCents)}</div>
          <div className="text-muted-foreground">
            Encargos {formatCents(p.appliedChargesCents)} · Atraso {formatCents(p.lateChargesCents)}
            {p.unappliedCents > 0 && ` · Sem aplicação ${formatCents(p.unappliedCents)}`}
          </div>
          <div className="text-muted-foreground">{ALLOCATION_SOURCE_LABELS[p.allocationSource]}</div>
        </div>
      ),
    },
    {
      id: 'method',
      header: 'Forma',
      cell: (p: FinancingPaymentView) => (p.paymentMethod ? PAYMENT_METHOD_LABELS[p.paymentMethod] : '—'),
    },
    {
      id: 'receipt',
      header: 'Comprovante',
      cell: (p: FinancingPaymentView) => <ReceiptCell path={p.receiptPath} canRead={canReadReceipts} />,
    },
    {
      id: 'reason',
      header: 'Motivo / observação',
      cell: (p: FinancingPaymentView) => <span className="text-xs">{p.reason ?? p.notes ?? '—'}</span>,
    },
    {
      id: 'actions',
      header: '',
      className: 'w-12',
      cell: (p: FinancingPaymentView) =>
        can.create && p.kind === 'payment' && !p.reversed ? (
          <Button size="sm" variant="ghost" onClick={() => setReversing(p)}>
            <RotateCcw className="size-4" /> Estornar
          </Button>
        ) : null,
    },
  ];

  const linkColumns = [
    {id: 'plate', header: 'Veículo', cell: (l: FinancingVehicleLinkView) => [l.plate, l.model].filter(Boolean).join(' — ') || '—'},
    {
      id: 'share',
      header: 'Percentual',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (l: FinancingVehicleLinkView) => formatShare(l.sharePercent),
    },
    {id: 'start', header: 'Início', cell: (l: FinancingVehicleLinkView) => formatDate(l.startDate)},
    {id: 'end', header: 'Fim', cell: (l: FinancingVehicleLinkView) => (l.endDate ? formatDate(l.endDate) : 'Vigente')},
  ];

  const historyColumns = [
    {id: 'date', header: 'Data', className: 'whitespace-nowrap', cell: (h: FinancingHistoryView) => formatDateTime(h.createdAt)},
    {id: 'entity', header: 'Registro', cell: (h: FinancingHistoryView) => HISTORY_ENTITY_LABELS[h.entity] ?? h.entity},
    {id: 'action', header: 'Ação', cell: (h: FinancingHistoryView) => HISTORY_ACTION_LABELS[h.action] ?? h.action},
    {
      id: 'fields',
      header: 'Campos alterados',
      cell: (h: FinancingHistoryView) => <span className="text-xs">{h.changedFields.length ? h.changedFields.join(', ') : '—'}</span>,
    },
  ];

  const summaryRows: [string, React.ReactNode][] = [
    ['Credor', contract.creditorName],
    ['Número do contrato', contract.contractNumber ?? '—'],
    ['Data do contrato', formatDate(contract.contractDate)],
    ['Valor financiado', formatCents(contract.financedCents)],
    ['Entrada', formatCents(contract.downPaymentCents)],
    ['Sistema', AMORTIZATION_SYSTEM_LABELS[contract.amortizationSystem]],
    ['Taxa', contract.ratePeriod === 'monthly' ? formatMonthlyRate(contract.interestRate) : 'Não informada'],
    [contract.amortizationSystem === 'sac' ? '1ª parcela' : 'Parcela contratada', formatCents(contract.installmentCents)],
    ['Prazo', `${contract.installmentCount} parcelas · ${formatDate(contract.firstDueDate)} a ${formatDate(contract.expectedEndDate)}`],
    ['Pagamento parcial', contract.allowsPartialPayment ? 'Permitido' : 'Não permitido'],
    [
      'Ordem de aplicação',
      contract.paymentAllocationRule === 'contract_clause' ? 'Cláusula do contrato' : 'Juros antes do capital (art. 354 CC)',
    ],
    ...(contract.allocationClauseText ? [['Cláusula', contract.allocationClauseText] as [string, React.ReactNode]] : []),
    ['Observações', contract.notes ?? '—'],
  ];

  return (
    <PageTemplate
      title={contract.title}
      description={[contract.creditorName, contract.contractNumber].filter(Boolean).join(' · ')}
      actions={
        <div className="flex flex-wrap gap-2">
          <Link href={ROUTES.financiamentosContratos} className={buttonVariants({variant: 'outline', size: 'sm'})}>
            <ArrowLeft className="size-4" /> Voltar
          </Link>
          {can.update && contract.status !== 'cancelled' && (
            <Button size="sm" variant="outline" onClick={() => setEditOpen(true)}>
              <Pencil className="size-4" /> Editar
            </Button>
          )}
          {can.update && active && (
            <Button size="sm" variant="outline" onClick={() => setLinksOpen(true)}>
              <Truck className="size-4" /> Trocar veículos
            </Button>
          )}
          {can.delete && active && !hasValidPayment && (
            <Button size="sm" variant="destructive" onClick={() => setCancelOpen(true)}>
              <Ban className="size-4" /> Cancelar contrato
            </Button>
          )}
        </div>
      }
    >
      <FinancingSubnav />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FinancingStatusBadge status={contract.status} />
        <span className="text-sm text-muted-foreground">{AMORTIZATION_SYSTEM_LABELS[contract.amortizationSystem]}</span>
      </div>

      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {balance.outstandingPrincipalCents !== null ? (
          <StatCard title="Saldo devedor" value={formatCents(balance.outstandingPrincipalCents)} subtitle="Valor financiado − principal amortizado" />
        ) : (
          <StatCard
            title="Saldo de parcelas a vencer"
            value={formatCents(balance.remainingNominalCents)}
            subtitle="Soma nominal: há parcela sem composição (não é saldo devedor)"
          />
        )}
        <StatCard title="Principal amortizado" value={formatCents(balance.principalPaidCents)} />
        <StatCard
          title="Juros do contrato"
          value={balance.compositionKnown ? formatCents(contractInterest) : 'Composição incompleta'}
          subtitle={balance.compositionKnown ? 'Soma dos juros das parcelas' : 'Juros só das parcelas com composição'}
        />
        <StatCard
          title="Parcelas vencidas"
          value={balance.overdueCount}
          subtitle={balance.overdueCount ? formatCents(balance.overdueCents) : 'Nenhuma em atraso'}
        />
      </div>

      <TabsNav items={TABS} value={tab} onChange={setTab} className="mb-4" />

      {tab === 'resumo' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Dados do contrato</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {summaryRows.map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
                  <dd className="mt-1 whitespace-pre-line break-words text-sm">{value}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      )}

      {tab === 'parcelas' && (
        <div className="space-y-3">
          {!balance.compositionKnown && (
            <Alert>
              <AlertDescription>
                Há parcelas com composição não informada: juros e amortização delas não são calculados nem estimados. Informe a
                composição fornecida pelo credor, parcela a parcela.
              </AlertDescription>
            </Alert>
          )}
          <TableContainer>
            <DataTable
              columns={installmentColumns}
              data={detail.installments}
              getRowKey={(r) => r.id}
              getRowClassName={(r) => (r.status === 'cancelled' ? 'opacity-60' : undefined)}
              emptyTitle="Sem parcelas"
            />
          </TableContainer>
        </div>
      )}

      {tab === 'pagamentos' && (
        <TableContainer>
          <DataTable
            columns={paymentColumns}
            data={detail.payments}
            getRowKey={(p) => p.id}
            emptyTitle="Nenhum pagamento registrado"
            emptyDescription="Registre pagamentos na aba Parcelas ou na tela de parcelas."
          />
        </TableContainer>
      )}

      {tab === 'veiculos' && (
        <TableContainer>
          <DataTable columns={linkColumns} data={detail.links} getRowKey={(l) => l.id} emptyTitle="Sem veículos vinculados" />
        </TableContainer>
      )}

      {tab === 'custos' && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Custo financeiro = juros + encargos (mês de vencimento da parcela) + multa e juros de atraso (mês do pagamento).
            Amortização não é custo. &quot;Pago no mês&quot; é a saída de caixa na data do pagamento. Sem depreciação.
          </p>
          <MonthlyFiguresTable months={months} total={months.length ? monthsTotal : undefined} />
        </div>
      )}

      {tab === 'historico' && (
        <TableContainer>
          <DataTable
            columns={historyColumns}
            data={detail.history}
            getRowKey={(h) => h.id}
            emptyTitle="Sem histórico"
            emptyDescription="Inclusões e alterações do contrato, veículos, parcelas e pagamentos aparecem aqui."
          />
        </TableContainer>
      )}

      <FinancingFormModal open={editOpen} onClose={() => setEditOpen(false)} contract={contract} vehicles={vehicles} suppliers={suppliers} />
      <InstallmentPaymentDialog
        open={paying !== null}
        onClose={() => setPaying(null)}
        companyId={companyId}
        installment={paying}
        contract={paymentContext}
      />
      <InstallmentCompositionDialog open={composing !== null} onClose={() => setComposing(null)} installment={composing} />
      <PaymentReversalDialog open={reversing !== null} onClose={() => setReversing(null)} payment={reversing} financingId={contract.id} />
      <VehicleLinksDialog
        open={linksOpen}
        onClose={() => setLinksOpen(false)}
        financingId={contract.id}
        currentLinks={currentLinks}
        vehicles={vehicles}
      />
      <ReasonDialog
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title="Cancelar contrato"
        description="Só é possível sem pagamento válido. Todas as parcelas em aberto são canceladas; os dados ficam no histórico."
        confirmLabel="Cancelar contrato"
        successMessage="Contrato cancelado"
        onConfirm={(reason) => cancelFinancingAction(contract.id, {reason})}
      />
      <ReasonDialog
        open={cancellingInstallment !== null}
        onClose={() => setCancellingInstallment(null)}
        title={cancellingInstallment ? `Cancelar parcela ${cancellingInstallment.number}` : 'Cancelar parcela'}
        description="Só é possível em parcela sem pagamento válido."
        confirmLabel="Cancelar parcela"
        successMessage="Parcela cancelada"
        onConfirm={(reason) => cancelInstallmentAction(cancellingInstallment!.id, contract.id, {reason})}
      />
    </PageTemplate>
  );
}
