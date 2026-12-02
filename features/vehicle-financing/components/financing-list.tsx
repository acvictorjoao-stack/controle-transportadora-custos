'use client';

import {Eye, Plus} from 'lucide-react';
import Link from 'next/link';
import {usePathname, useRouter, useSearchParams} from 'next/navigation';
import * as React from 'react';

import {DataTable} from '@/components/data-display/data-table';
import {TableContainer} from '@/components/data-display/table-container';
import {SearchInput} from '@/components/forms/search-input';
import {PageTemplate} from '@/components/layout/page-template';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Button, buttonVariants} from '@/components/ui/button';
import {nativeControlClassName} from '@/components/ui/form-styles';
import {ROUTES} from '@/constants/routes/paths';
import type {SupplierSelectOption} from '@/features/suppliers/types';
import type {VehicleSelectOption} from '@/features/vehicles/types';
import {formatDate} from '@/lib/formatting/date';

import {FINANCING_STATUS_LABELS} from '../constants';
import {formatCents, formatShare} from '../model/format';
import type {FinancingListItem} from '../model/view-types';
import type {FinancingStatus} from '../types';
import {FinancingStatusBadge} from './financing-badges';
import {FinancingFormModal} from './financing-form-modal';
import {FinancingSubnav} from './financing-subnav';

export interface FinancingListProps {
  items: FinancingListItem[];
  initialSearch: string;
  status: FinancingStatus | 'all';
  canCreate: boolean;
  vehicles: VehicleSelectOption[];
  suppliers: SupplierSelectOption[];
  error: string | null;
}

export function FinancingList({items, initialSearch, status, canCreate, vehicles, suppliers, error}: FinancingListProps) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [search, setSearch] = React.useState(initialSearch);
  const [createOpen, setCreateOpen] = React.useState(false);

  const pushParams = React.useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(params.toString());
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      const query = next.toString();
      router.push(query ? `${pathname}?${query}` : pathname);
    },
    [params, pathname, router],
  );

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      if (search !== initialSearch) pushParams({q: search || null});
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search, initialSearch, pushParams]);

  const columns = [
    {
      id: 'contract',
      header: 'Contrato',
      cell: (row: FinancingListItem) => (
        <Link href={ROUTES.financiamentosContratoDetail(row.id)} className="block min-w-40 hover:underline">
          <span className="font-medium">{row.title}</span>
          <span className="block text-xs text-muted-foreground">
            {row.creditorName}
            {row.contractNumber ? ` · nº ${row.contractNumber}` : ''}
          </span>
        </Link>
      ),
    },
    {
      id: 'vehicles',
      header: 'Veículos',
      cell: (row: FinancingListItem) =>
        row.vehicles.length === 0
          ? '—'
          : row.vehicles.map((v) => (row.vehicles.length > 1 ? `${v.plate ?? '—'} (${formatShare(v.sharePercent)})` : v.plate ?? '—')).join(', '),
    },
    {
      id: 'installments',
      header: 'Parcelas',
      className: 'whitespace-nowrap tabular-nums',
      cell: (row: FinancingListItem) => `${row.paidCount}/${row.installmentCount} pagas`,
    },
    {
      id: 'installment',
      header: 'Parcela',
      className: 'text-right tabular-nums whitespace-nowrap',
      headerClassName: 'text-right',
      cell: (row: FinancingListItem) => formatCents(row.installmentCents),
    },
    {
      id: 'balance',
      header: 'Saldo',
      className: 'text-right tabular-nums whitespace-nowrap',
      headerClassName: 'text-right',
      cell: (row: FinancingListItem) =>
        row.balance.outstandingPrincipalCents !== null ? (
          <span title="Saldo devedor">{formatCents(row.balance.outstandingPrincipalCents)}</span>
        ) : (
          <span title="Saldo de parcelas a vencer (sem composição)">
            {formatCents(row.balance.remainingNominalCents)}
            <span className="block text-xs text-muted-foreground">a vencer</span>
          </span>
        ),
    },
    {
      id: 'overdue',
      header: 'Vencidas',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (row: FinancingListItem) =>
        row.balance.overdueCount > 0 ? <span className="font-medium text-destructive">{row.balance.overdueCount}</span> : '0',
    },
    {
      id: 'end',
      header: 'Término',
      className: 'whitespace-nowrap',
      cell: (row: FinancingListItem) => formatDate(row.expectedEndDate),
    },
    {id: 'status', header: 'Status', cell: (row: FinancingListItem) => <FinancingStatusBadge status={row.status} />},
    {
      id: 'actions',
      header: '',
      className: 'w-12',
      cell: (row: FinancingListItem) => (
        <Link
          href={ROUTES.financiamentosContratoDetail(row.id)}
          aria-label={`Abrir contrato ${row.title}`}
          className={buttonVariants({variant: 'ghost', size: 'icon-sm'})}
        >
          <Eye className="size-4" />
        </Link>
      ),
    },
  ];

  return (
    <PageTemplate
      title="Contratos de financiamento"
      description="Contratos, cronogramas e saldos dos veículos financiados"
      actions={
        canCreate ? (
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" /> Novo contrato
          </Button>
        ) : undefined
      }
    >
      <FinancingSubnav />
      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <SearchInput value={search} onValueChange={setSearch} placeholder="Buscar por título, credor, número ou placa..." className="max-w-md" />
        <label className="flex items-center gap-2 text-sm" htmlFor="vf-status-filter">
          <span className="text-muted-foreground">Status</span>
          <select
            id="vf-status-filter"
            className={`${nativeControlClassName} w-auto`}
            value={status}
            onChange={(e) => pushParams({status: e.target.value === 'all' ? null : e.target.value})}
          >
            <option value="all">Todos</option>
            {(Object.keys(FINANCING_STATUS_LABELS) as FinancingStatus[]).map((s) => (
              <option key={s} value={s}>
                {FINANCING_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <TableContainer>
        <DataTable
          columns={columns}
          data={items}
          getRowKey={(row) => row.id}
          emptyTitle="Nenhum contrato encontrado"
          emptyDescription="Cadastre os contratos de financiamento dos veículos da frota."
          emptyAction={canCreate ? {label: 'Novo contrato', onClick: () => setCreateOpen(true)} : undefined}
        />
      </TableContainer>
      <FinancingFormModal open={createOpen} onClose={() => setCreateOpen(false)} vehicles={vehicles} suppliers={suppliers} />
    </PageTemplate>
  );
}
