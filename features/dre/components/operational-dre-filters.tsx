'use client';

import {ListFilter} from 'lucide-react';
import {useRouter} from 'next/navigation';
import * as React from 'react';

import {MenuButton, MenuButtonItem} from '@/components/common/menu-button';
import {Button} from '@/components/ui/button';
import {ROUTES} from '@/constants/routes/paths';
import {VEHICLE_NATIVE_SELECT_CLASS} from '@/features/vehicles/utils/form-styles';
import {cn} from '@/lib/utils';
import {scheduleQueryUrlSync} from '@/lib/navigation/sync-query-url';

import type {OperationalDreFilterOptions, OperationalDreFilters} from '../types';
import {
  MAIN_ANALYTICS_PERIOD_PRESETS,
  NAMED_ANALYTICS_PERIOD_PRESETS,
  buildOperationalDreUrl,
  matchNamedPeriodPreset,
  resolveNamedPeriodRange,
} from '../utils/list-url';

export interface OperationalDreFiltersProps {
  options: OperationalDreFilterOptions;
  initialFilters: OperationalDreFilters;
  /** Base path for filter URL sync (default: DRE page). */
  basePath?: string;
  /** Presets nomeados (Dashboard Executivo). DRE/Rentabilidade permanecem só com de/ate. */
  showNamedPeriodPresets?: boolean;
  /**
   * `executive`: cabeçalho compacto (título, período e botões) e filtros rotulados abaixo.
   * `default`: grade simples (DRE / Rentabilidade).
   */
  variant?: 'default' | 'executive';
  /** Só no `executive`: título à esquerda dos períodos. */
  heading?: React.ReactNode;
  /** Só no `executive`: botões depois de "Filtros" (exportar, compartilhar). */
  actions?: React.ReactNode;
}

/** Texto curto para caber no cabeçalho; o nome completo vai no aria-label. */
const SHORT_PRESET_LABELS: Record<string, string> = {'30d': '30 dias', '90d': '90 dias'};

function periodSegmentClass(active: boolean): string {
  return cn(
    'inline-flex h-7 flex-auto cursor-pointer items-center justify-center gap-1 rounded-md px-2 text-xs whitespace-nowrap outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:flex-none sm:px-3',
    active
      ? 'bg-card font-semibold text-foreground shadow-sm ring-1 ring-border'
      : 'font-medium text-muted-foreground hover:text-foreground',
  );
}

function hasActiveDetailedFilters(filters: OperationalDreFilters): boolean {
  return Boolean(
    filters.branchId ||
      filters.customerId ||
      filters.routeId ||
      filters.vehicleId ||
      filters.driverId ||
      filters.costCenterId,
  );
}

function FilterField({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      {children}
    </label>
  );
}

function OperationalDreFiltersBar({
  options,
  initialFilters,
  basePath = ROUTES.dashboardDre,
  showNamedPeriodPresets = false,
  variant = 'default',
  heading,
  actions,
}: OperationalDreFiltersProps) {
  const router = useRouter();
  const dateFromRef = React.useRef<HTMLInputElement>(null);
  const [filters, setFilters] = React.useState(initialFilters);
  const namedPreset = matchNamedPeriodPreset(filters);
  const isExecutive = variant === 'executive';
  const [detailsOpen, setDetailsOpen] = React.useState(
    () =>
      hasActiveDetailedFilters(initialFilters) ||
      matchNamedPeriodPreset(initialFilters) === 'personalizado',
  );

  React.useEffect(() => {
    return scheduleQueryUrlSync(router, () =>
      buildOperationalDreUrl(filters, basePath),
    );
  }, [basePath, filters, router]);

  const applyNamedPreset = (value: string) => {
    if (value === 'personalizado') {
      setDetailsOpen(true);
      // Leva direto às datas, que ficam no fim dos filtros.
      requestAnimationFrame(() => dateFromRef.current?.focus());
      return;
    }
    const range = resolveNamedPeriodRange(value);
    if (!range) return;
    setFilters((prev) => ({
      ...prev,
      dateFrom: range.dateFrom,
      dateTo: range.dateTo,
    }));
  };

  const otherPresets = NAMED_ANALYTICS_PERIOD_PRESETS.filter(
    (preset) => !MAIN_ANALYTICS_PERIOD_PRESETS.includes(preset.id),
  );
  const activeOther = otherPresets.find((preset) => preset.id === namedPreset);
  const isCustom = namedPreset === 'personalizado';
  const otherLabel = isCustom
    ? 'Personalizado'
    : activeOther
      ? (SHORT_PRESET_LABELS[activeOther.id] ?? activeOther.label)
      : 'Outro';

  const periodSelect = showNamedPeriodPresets ? (
    isExecutive ? (
      <div
        role="group"
        aria-label="Período"
        className="flex w-full items-center gap-0.5 rounded-lg bg-secondary p-0.5 sm:w-auto"
      >
        {NAMED_ANALYTICS_PERIOD_PRESETS.filter((preset) =>
          MAIN_ANALYTICS_PERIOD_PRESETS.includes(preset.id),
        ).map((preset) => {
          const active = namedPreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyNamedPreset(preset.id)}
              className={periodSegmentClass(active)}
              aria-pressed={active}
              aria-label={preset.label}
            >
              {SHORT_PRESET_LABELS[preset.id] ?? preset.label}
            </button>
          );
        })}
        <MenuButton
          label={otherLabel}
          ariaLabel={otherLabel === 'Outro' ? 'Outro período' : `Outro período: ${otherLabel}`}
          className={periodSegmentClass(isCustom || Boolean(activeOther))}
        >
          {otherPresets.map((preset) => (
            <MenuButtonItem
              key={preset.id}
              selected={namedPreset === preset.id}
              onClick={() => applyNamedPreset(preset.id)}
            >
              {preset.label}
            </MenuButtonItem>
          ))}
          <MenuButtonItem selected={isCustom} onClick={() => applyNamedPreset('personalizado')}>
            Personalizado
          </MenuButtonItem>
        </MenuButton>
      </div>
    ) : (
      <select
        value={namedPreset}
        onChange={(e) => applyNamedPreset(e.target.value)}
        className={VEHICLE_NATIVE_SELECT_CLASS}
        aria-label="Período"
      >
        {NAMED_ANALYTICS_PERIOD_PRESETS.map((preset) => (
          <option key={preset.id} value={preset.id}>
            {preset.label}
          </option>
        ))}
        <option value="personalizado">Personalizado</option>
      </select>
    )
  ) : null;

  const branchSelect = (
    <select
      value={filters.branchId ?? ''}
      onChange={(e) =>
        setFilters((prev) => ({...prev, branchId: e.target.value || undefined}))
      }
      className={VEHICLE_NATIVE_SELECT_CLASS}
      aria-label="Filial"
    >
      <option value="">Todas as filiais</option>
      {options.branches.map((branch) => (
        <option key={branch.id} value={branch.id}>
          {branch.name}
        </option>
      ))}
    </select>
  );

  const customerSelect = (
    <select
      value={filters.customerId ?? ''}
      onChange={(e) =>
        setFilters((prev) => ({
          ...prev,
          customerId: e.target.value || undefined,
        }))
      }
      className={VEHICLE_NATIVE_SELECT_CLASS}
      aria-label="Cliente"
    >
      <option value="">Todos os clientes</option>
      {options.customers.map((customer) => (
        <option key={customer.id} value={customer.id}>
          {customer.name}
        </option>
      ))}
    </select>
  );

  const routeSelect = (
    <select
      value={filters.routeId ?? ''}
      onChange={(e) =>
        setFilters((prev) => ({...prev, routeId: e.target.value || undefined}))
      }
      className={VEHICLE_NATIVE_SELECT_CLASS}
      aria-label="Rota"
    >
      <option value="">Todas as rotas</option>
      {options.routes.map((route) => (
        <option key={route.id} value={route.id}>
          {route.code ? `${route.code} — ${route.name}` : route.name}
        </option>
      ))}
    </select>
  );

  const vehicleSelect = (
    <select
      value={filters.vehicleId ?? ''}
      onChange={(e) =>
        setFilters((prev) => ({
          ...prev,
          vehicleId: e.target.value || undefined,
        }))
      }
      className={VEHICLE_NATIVE_SELECT_CLASS}
      aria-label="Veículo"
    >
      <option value="">Todos os veículos</option>
      {(options.vehicles ?? []).map((vehicle) => (
        <option key={vehicle.id} value={vehicle.id}>
          {vehicle.label}
        </option>
      ))}
    </select>
  );

  const driverSelect = (
    <select
      value={filters.driverId ?? ''}
      onChange={(e) =>
        setFilters((prev) => ({
          ...prev,
          driverId: e.target.value || undefined,
        }))
      }
      className={VEHICLE_NATIVE_SELECT_CLASS}
      aria-label="Motorista"
    >
      <option value="">Todos os motoristas</option>
      {(options.drivers ?? []).map((driver) => (
        <option key={driver.id} value={driver.id}>
          {driver.name}
        </option>
      ))}
    </select>
  );

  const costCenterSelect = (
    <select
      value={filters.costCenterId ?? ''}
      onChange={(e) =>
        setFilters((prev) => ({
          ...prev,
          costCenterId: e.target.value || undefined,
        }))
      }
      className={VEHICLE_NATIVE_SELECT_CLASS}
      aria-label="Centro de Custo"
    >
      <option value="">Todos os centros</option>
      {options.costCenters.map((center) => (
        <option key={center.id} value={center.id}>
          {center.code} — {center.name}
        </option>
      ))}
    </select>
  );

  const dateFromInput = (
    <input
      ref={dateFromRef}
      type="date"
      value={filters.dateFrom ?? ''}
      onChange={(e) =>
        setFilters((prev) => ({
          ...prev,
          dateFrom: e.target.value || undefined,
        }))
      }
      className={VEHICLE_NATIVE_SELECT_CLASS}
      aria-label="Período inicial"
    />
  );

  const dateToInput = (
    <input
      type="date"
      value={filters.dateTo ?? ''}
      onChange={(e) =>
        setFilters((prev) => ({
          ...prev,
          dateTo: e.target.value || undefined,
        }))
      }
      className={VEHICLE_NATIVE_SELECT_CLASS}
      aria-label="Período final"
    />
  );

  if (isExecutive) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          {heading}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {periodSelect}
            <Button
              type="button"
              variant={detailsOpen ? 'secondary' : 'outline'}
              size="sm"
              aria-label="Filtros detalhados"
              aria-expanded={detailsOpen}
              aria-controls="executive-detailed-filters"
              onClick={() => setDetailsOpen((open) => !open)}
            >
              <ListFilter className="size-4" aria-hidden />
              Filtros
            </Button>
            {actions}
          </div>
        </div>

        {detailsOpen ? (
          <div
            id="executive-detailed-filters"
            className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-card p-4 shadow-card sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          >
            <FilterField label="Filial">{branchSelect}</FilterField>
            <FilterField label="Cliente">{customerSelect}</FilterField>
            <FilterField label="Rota">{routeSelect}</FilterField>
            <FilterField label="Veículo">{vehicleSelect}</FilterField>
            <FilterField label="Motorista">{driverSelect}</FilterField>
            <FilterField label="Centro de Custo">{costCenterSelect}</FilterField>
            <FilterField label="Período inicial">{dateFromInput}</FilterField>
            <FilterField label="Período final">{dateToInput}</FilterField>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {periodSelect}
      {branchSelect}
      {customerSelect}
      {routeSelect}
      {vehicleSelect}
      {driverSelect}
      {costCenterSelect}
      <div className="grid grid-cols-2 gap-2 sm:col-span-2">
        {dateFromInput}
        {dateToInput}
      </div>
    </div>
  );
}

export {OperationalDreFiltersBar};
