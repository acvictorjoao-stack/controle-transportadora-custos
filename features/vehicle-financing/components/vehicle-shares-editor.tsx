'use client';

import {Plus, Trash2} from 'lucide-react';

import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {nativeControlClassName} from '@/components/ui/form-styles';
import type {VehicleSelectOption} from '@/features/vehicles/types';

import {parseDecimalInput} from '../model/format';

export interface VehicleShareRow {
  key: string;
  vehicleId: string;
  share: string;
}

export interface VehicleSharesEditorProps {
  idPrefix: string;
  rows: VehicleShareRow[];
  onChange: (rows: VehicleShareRow[]) => void;
  vehicles: VehicleSelectOption[];
  disabled?: boolean;
}

let counter = 0;
export function newVehicleShareRow(vehicleId = '', share = ''): VehicleShareRow {
  counter += 1;
  return {key: `v${counter}-${Date.now()}`, vehicleId, share};
}

/** Soma dos percentuais digitados (4 casas), ou null se algum for inválido. */
export function sharesTotal(rows: readonly VehicleShareRow[]): number | null {
  let total = 0;
  for (const row of rows) {
    const value = parseDecimalInput(row.share);
    if (value === null || Number.isNaN(value)) return null;
    total += Math.round(value * 10_000);
  }
  return total / 10_000;
}

/** Veículos do contrato com percentual; um veículo só = 100%. */
export function VehicleSharesEditor({idPrefix, rows, onChange, vehicles, disabled}: VehicleSharesEditorProps) {
  const total = sharesTotal(rows);
  const single = rows.length === 1;

  function update(key: string, patch: Partial<VehicleShareRow>) {
    onChange(rows.map((row) => (row.key === key ? {...row, ...patch} : row)));
  }

  return (
    <div className="space-y-2">
      {rows.map((row, index) => (
        <div key={row.key} className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <label className="sr-only" htmlFor={`${idPrefix}-vehicle-${index}`}>
            Veículo {index + 1}
          </label>
          <select
            id={`${idPrefix}-vehicle-${index}`}
            className={nativeControlClassName}
            value={row.vehicleId}
            disabled={disabled}
            onChange={(event) => update(row.key, {vehicleId: event.target.value})}
          >
            <option value="">Selecione o veículo</option>
            {vehicles.map((vehicle) => (
              <option key={vehicle.id} value={vehicle.id}>
                {[vehicle.plate, vehicle.model].filter(Boolean).join(' — ')}
              </option>
            ))}
          </select>
          <div className="flex items-center gap-2">
            <label className="sr-only" htmlFor={`${idPrefix}-share-${index}`}>
              Percentual do veículo {index + 1}
            </label>
            <div className="relative w-full sm:w-32">
              <Input
                id={`${idPrefix}-share-${index}`}
                inputMode="decimal"
                className="pr-7 text-right tabular-nums"
                value={single ? '100' : row.share}
                disabled={disabled || single}
                onChange={(event) => update(row.key, {share: event.target.value})}
                placeholder="0"
              />
              <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground">%</span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remover veículo ${index + 1}`}
              disabled={disabled || rows.length === 1}
              onClick={() => onChange(rows.filter((r) => r.key !== row.key))}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || rows.length >= 20}
          onClick={() => onChange([...rows.map((r) => (single ? {...r, share: '100'} : r)), newVehicleShareRow()])}
        >
          <Plus className="size-4" />
          Adicionar veículo
        </Button>
        {!single && (
          <span className={total === 100 ? 'text-xs text-muted-foreground' : 'text-xs font-medium text-destructive'}>
            Soma dos percentuais: {total === null ? '—' : `${total.toLocaleString('pt-BR', {maximumFractionDigits: 4})}%`}
            {total !== 100 && ' (precisa ser 100%)'}
          </span>
        )}
      </div>
    </div>
  );
}

/** Linhas do editor → veículos para a action (um veículo = 100%). */
export function toVehicleShares(rows: readonly VehicleShareRow[]): {vehicleId: string; sharePercent: number}[] {
  if (rows.length === 1) return [{vehicleId: rows[0]!.vehicleId, sharePercent: 100}];
  return rows.map((row) => ({vehicleId: row.vehicleId, sharePercent: parseDecimalInput(row.share) ?? Number.NaN}));
}
