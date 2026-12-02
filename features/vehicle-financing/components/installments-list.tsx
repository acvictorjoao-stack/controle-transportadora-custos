'use client';

import {CheckCircle2} from 'lucide-react';
import Link from 'next/link';
import {usePathname, useRouter, useSearchParams} from 'next/navigation';
import * as React from 'react';

import {DataTable} from '@/components/data-display/data-table';
import {ListPagination} from '@/components/data-display/list-pagination';
import {TableContainer} from '@/components/data-display/table-container';
import {PageTemplate} from '@/components/layout/page-template';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Button} from '@/components/ui/button';
import {TabsNav} from '@/components/ui/tabs-nav';
import {ROUTES} from '@/constants/routes/paths';
import {formatDate} from '@/lib/formatting/date';

import {INSTALLMENT_TAB_LABELS, INSTALLMENT_TABS, type InstallmentTab} from '../constants';
import {formatCents} from '../model/format';
import {canReceivePayment} from '../model/payment-preview';
import type {InstallmentListItem, PaginatedInstallments} from '../model/view-types';
import {CompositionBadge, InstallmentStatusBadge} from './financing-badges';
import {FinancingSubnav} from './financing-subnav';
import {InstallmentPaymentDialog} from './installment-payment-dialog';

export interface InstallmentsListProps {
  data: PaginatedInstallments;
  tab: InstallmentTab;
  canPay: boolean;
  companyId: string;
  error: string | null;
}

const TAB_ITEMS = INSTALLMENT_TABS.map((id) => ({id, label: INSTALLMENT_TAB_LABELS[id]}));

export function InstallmentsList({data, tab, canPay, companyId, error}: InstallmentsListProps) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [paying, setPaying] = React.useState<InstallmentListItem | null>(null);

  function go(patch: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const query = next.toString();
    router.push(query ? `${pathname}?${query}` : pathname);
  }

  const columns = [
    {id: 'due', header: 'Vencimento', className: 'whitespace-nowrap', cell: (r: InstallmentListItem) => formatDate(r.dueDate)},
    {
      id: 'contract',
      header: 'Contrato',
      cell: (r: InstallmentListItem) => (
        <Link href={ROUTES.financiamentosContratoDetail(r.financingId)} className="block min-w-40 hover:underline">
          <span className="font-medium">{r.financingTitle}</span>
          <span className="block text-xs text-muted-foreground">
            {r.creditorName}
            {r.plates.length ? ` · ${r.plates.join(', ')}` : ''}
          </span>
        </Link>
      ),
    },
    {id: 'number', header: 'Nº', className: 'tabular-nums', cell: (r: InstallmentListItem) => r.number},
    {
      id: 'total',
      header: 'Parcela',
      className: 'text-right tabular-nums whitespace-nowrap',
      headerClassName: 'text-right',
      cell: (r: InstallmentListItem) => formatCents(r.totalCents),
    },
    {
      id: 'interest',
      header: 'Juros',
      className: 'text-right tabular-nums whitespace-nowrap',
      headerClassName: 'text-right',
      cell: (r: InstallmentListItem) => formatCents(r.interestCents),
    },
    {
      id: 'open',
      header: 'Em aberto',
      className: 'text-right tabular-nums whitespace-nowrap',
      headerClassName: 'text-right',
      cell: (r: InstallmentListItem) => formatCents(r.openCents),
    },
    {id: 'composition', header: 'Composição', cell: (r: InstallmentListItem) => <CompositionBadge source={r.compositionSource} />},
    {
      id: 'status',
      header: 'Status',
      cell: (r: InstallmentListItem) => (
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
      cell: (r: InstallmentListItem) =>
        canPay && canReceivePayment(r, r) ? (
          <Button size="sm" variant="outline" onClick={() => setPaying(r)}>
            <CheckCircle2 className="size-4" /> Pagar
          </Button>
        ) : null,
    },
  ];

  return (
    <PageTemplate title="Parcelas de financiamento" description="Vencimentos, pagamentos e atrasos dos contratos">
      <FinancingSubnav />
      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <TabsNav items={TAB_ITEMS} value={tab} onChange={(id) => go({aba: id === 'pendentes' ? null : id, page: null})} className="mb-4" />
      <TableContainer>
        <DataTable
          columns={columns}
          data={data.items}
          getRowKey={(r) => r.id}
          getRowClassName={(r) => (r.status === 'cancelled' ? 'opacity-60' : undefined)}
          emptyTitle="Nenhuma parcela nesta aba"
          emptyDescription="As parcelas são geradas no cadastro do contrato."
        />
      </TableContainer>
      <ListPagination
        page={data.page}
        pageSize={data.pageSize}
        total={data.total}
        totalPages={data.totalPages}
        itemLabel="parcela"
        onPageChange={(page) => go({page: page > 1 ? String(page) : null})}
      />
      <InstallmentPaymentDialog
        open={paying !== null}
        onClose={() => setPaying(null)}
        companyId={companyId}
        installment={paying}
        contract={paying}
      />
    </PageTemplate>
  );
}
