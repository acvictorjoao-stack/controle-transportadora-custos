'use client';

import {CheckCircle2, Eye, Gauge, Pencil, Play, Plus, Trash2} from 'lucide-react';
import Link from 'next/link';
import {useRouter} from 'next/navigation';
import * as React from 'react';

import {useSyncedListData} from '@/hooks/use-synced-list-data';

import {RowActionsMenu, RowActionsMenuItem} from '@/components/common/row-actions-menu';
import {DataTable} from '@/components/data-display/data-table';
import {ListPagination} from '@/components/data-display/list-pagination';
import {TableContainer} from '@/components/data-display/table-container';
import {SearchInput} from '@/components/forms/search-input';
import {PageTemplate} from '@/components/layout/page-template';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button, buttonVariants} from '@/components/ui/button';
import {useConfirm} from '@/contexts/feedback/confirm-context';
import {useToast} from '@/contexts/feedback/toast-context';
import {ROUTES} from '@/constants/routes/paths';
import type {Customer} from '@/features/customers/types';
import type {BranchSelectOption} from '@/features/organization/branches/types';
import type {DriverSelectOption} from '@/features/drivers/types';
import type {RouteFilterOptions, RouteSelectOption} from '@/features/routes/types';
import type {VehicleSelectOption} from '@/features/vehicles/types';
import {MSG} from '@/lib/feedback/messages';

import {deleteTripAction, startTripAction} from '../actions';
import type {

  PaginatedTrips,
  Trip,
  TripListFilters,
  TripResourceAvailability,
  TripSortOptions,
} from '../types';
import {TRIP_STATUS_INDICATORS, TRIP_STATUS_LABELS} from '../types';
import {
  canCompleteTrip,
  canStartTrip,
  getTripFreightValue,
} from '../utils/trip-lifecycle';
import {buildTripsListUrl} from '../utils/list-url';
import {getTripRouteLabel} from '../utils/route-planning';
import {getTripStatusVariant} from '../utils/trip-status';
import {TripCompleteModal} from './trip-complete-modal';
import {TripFilters} from './trip-filters';
import {TripFormModal} from './trip-form-modal';
import {FiltersDisclosure} from '@/components/forms/filters-disclosure';

export interface TripsListProps {
  initialData: PaginatedTrips;
  initialSearch: string;
  initialFilters: TripListFilters;
  initialSort: TripSortOptions;
  branches: BranchSelectOption[];
  drivers: DriverSelectOption[];
  vehicles: VehicleSelectOption[];
  customers: Customer[];
  routes: RouteSelectOption[];
  routeFilterOptions: RouteFilterOptions;
  resourceAvailability: TripResourceAvailability;
  error: string | null;
}

function formatMoney(value: number) {
  return value.toLocaleString('pt-BR', {style: 'currency', currency: 'BRL'});
}

function TripsList({
  initialData,
  initialSearch,
  initialFilters,
  initialSort,
  branches,
  drivers,
  vehicles,
  customers,
  routes,
  routeFilterOptions,
  resourceAvailability,
  error: initialError,
}: TripsListProps) {
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();
  const [search, setSearch] = React.useState(initialSearch);
  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingTrip, setEditingTrip] = React.useState<Trip | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(initialError);
  const [actionLoading, setActionLoading] = React.useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = React.useState<string | null>(null);
  const [completingTrip, setCompletingTrip] = React.useState<Trip | null>(null);

  const {data, removeItem, patchItem, upsertItem} = useSyncedListData(initialData);

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      if (search === initialSearch) return;
      router.push(buildTripsListUrl({search, page: 1, filters: initialFilters, sort: initialSort}));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search, initialSearch, initialFilters, initialSort, router]);

  function handlePageChange(page: number) {
    router.push(buildTripsListUrl({search, page, filters: initialFilters, sort: initialSort}));
  }

  function openCreate() {
    setEditingTrip(null);
    setModalOpen(true);
  }

  function openEdit(trip: Trip) {
    setEditingTrip(trip);
    setModalOpen(true);
  }

  async function handleDelete(trip: Trip) {
    const confirmed = await confirm({
      title: MSG.deleteConfirmTitle,
      description: MSG.deleteConfirmDescription,
      confirmLabel: MSG.deleteConfirmLabel,
      variant: 'destructive',
    });
    if (!confirmed) return;

    setActionLoading(trip.id);
    setActionError(null);

    const result = await deleteTripAction(trip.id);
    if (!result.success) {
      toast.error(result.error ?? MSG.operationFailed);
    } else {
      toast.success(MSG.deletedFeminine('Viagem'));
      removeItem(trip.id);
    }
    setActionLoading(null);
    setOpenMenuId(null);
  }

  async function handleStart(trip: Trip) {
    setActionLoading(trip.id);
    setActionError(null);
    setOpenMenuId(null);

    const result = await startTripAction(trip.id);
    if (!result.success) {
      toast.error(result.error ?? MSG.operationFailed);
    } else {
      toast.success('Viagem iniciada com sucesso.');
      if (result.data) upsertItem(result.data);
      else patchItem(trip.id, {tripStatus: 'in_progress'});
    }
    setActionLoading(null);
  }

  function handleOpenComplete(trip: Trip) {
    setOpenMenuId(null);
    setCompletingTrip(trip);
  }

  function handleSaved() {
    router.refresh();
  }

  const columns = [
    {
      id: 'tripNumber',
      header: 'Número',
      cell: (row: Trip) => (
        <Link
          href={ROUTES.viagemDetail(row.id)}
          className="font-mono text-sm font-medium hover:underline"
        >
          {row.tripNumber}
        </Link>
      ),
    },
    {
      id: 'client',
      header: 'Cliente',
      cell: (row: Trip) => row.customerName ?? row.clientName ?? '—',
    },
    {
      id: 'vehicle',
      header: 'Veículo',
      cell: (row: Trip) => row.vehiclePlate ?? '—',
    },
    {
      id: 'driver',
      header: 'Motorista',
      cell: (row: Trip) => row.driverName ?? '—',
    },
    {
      id: 'routeName',
      header: 'Rota',
      cell: (row: Trip) => getTripRouteLabel(row),
    },
    {
      id: 'freight',
      header: 'Frete',
      cell: (row: Trip) => {
        const value = getTripFreightValue(row);
        return value > 0 ? formatMoney(value) : '—';
      },
    },
    {
      id: 'status',
      header: 'Status',
      cell: (row: Trip) => (
        <Badge variant={getTripStatusVariant(row.tripStatus)}>
          {TRIP_STATUS_INDICATORS[row.tripStatus]} {TRIP_STATUS_LABELS[row.tripStatus]}
        </Badge>
      ),
    },
    {
      id: 'actions',
      header: '',
      className: 'w-12',
      cell: (row: Trip) => (
        <RowActionsMenu
          open={openMenuId === row.id}
          onOpenChange={(open) => setOpenMenuId(open ? row.id : null)}
          disabled={actionLoading === row.id}
        >
          <Link
            href={ROUTES.viagemDetail(row.id)}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-accent"
            onClick={() => setOpenMenuId(null)}
          >
            <Eye className="size-4" /> Ver detalhes
          </Link>
          {canStartTrip(row.tripStatus) && (
            <RowActionsMenuItem onClick={() => handleStart(row)}>
              <Play className="size-4" /> Iniciar viagem
            </RowActionsMenuItem>
          )}
          {canCompleteTrip(row.tripStatus) && (
            <RowActionsMenuItem onClick={() => handleOpenComplete(row)}>
              <CheckCircle2 className="size-4" /> Concluir viagem
            </RowActionsMenuItem>
          )}
          <RowActionsMenuItem
            onClick={() => {
              openEdit(row);
              setOpenMenuId(null);
            }}
          >
            <Pencil className="size-4" /> Editar
          </RowActionsMenuItem>
          <RowActionsMenuItem destructive onClick={() => handleDelete(row)}>
            <Trash2 className="size-4" /> Excluir
          </RowActionsMenuItem>
        </RowActionsMenu>
      ),
    },
  ];

  return (
    <PageTemplate
      title="Viagens"
      description="Gerencie viagens operacionais da frota"
      actions={
        <div className="flex flex-wrap gap-2">
          <Link
            href={ROUTES.viagensPendenciasKm}
            className={buttonVariants({variant: 'outline', size: 'sm'})}
          >
            <Gauge className="size-4" />
            Pendências de KM
          </Link>
          <Button size="sm" onClick={openCreate}>
            <Plus className="size-4" />
            Nova viagem
          </Button>
        </div>
      }
      actionBar={{
        leading: (
          <div className="flex w-full flex-col gap-3">
            <SearchInput
              value={search}
              onValueChange={setSearch}
              placeholder="Buscar por número, cliente, rota, origem ou destino..."
              className="w-full max-w-md"
            />
            <FiltersDisclosure>
              <TripFilters
                branches={branches}
                drivers={drivers}
                vehicles={vehicles}
                routes={routes}
                routeFilterOptions={routeFilterOptions}
                initialFilters={initialFilters}
                initialSort={initialSort}
              />
            </FiltersDisclosure>
          </div>
        ),
      }}
    >
      {actionError && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      <TableContainer>
        <DataTable
          columns={columns}
          data={data.items}
          getRowKey={(row) => row.id}
          emptyTitle="Nenhuma viagem cadastrada"
          emptyDescription="Cadastre a primeira viagem operacional."
          emptyAction={{label: 'Nova viagem', onClick: openCreate}}
        />
      </TableContainer>

      <ListPagination
        page={data.page}
        pageSize={data.pageSize}
        total={data.total}
        totalPages={data.totalPages}
        itemLabel="viagem"
        onPageChange={handlePageChange}
      />

      <TripFormModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        trip={editingTrip}
        branches={branches}
        drivers={drivers}
        vehicles={vehicles}
        customers={customers}
        routes={routes}
        resourceAvailability={resourceAvailability}
        onSaved={handleSaved}
      />

      <TripCompleteModal
        trip={completingTrip}
        open={completingTrip !== null}
        onClose={() => setCompletingTrip(null)}
        onCompleted={handleSaved}
      />
    </PageTemplate>
  );
}

export {TripsList};
