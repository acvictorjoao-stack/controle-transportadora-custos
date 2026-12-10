'use client';

import {Gauge, Loader2, Wrench} from 'lucide-react';
import * as React from 'react';

import {FormField} from '@/components/master/shared/form-field';
import {Modal} from '@/components/master/shared/modal';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card, CardContent, CardHeader, CardTitle} from '@/components/ui/card';
import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {useToast} from '@/contexts/feedback/toast-context';

import {correctTripOdometerAction} from '../actions';
import type {TripOdometerCorrection} from '../queries/trip-odometer';
import type {Trip} from '../types';
import {resolveTripPlannedDistanceKm} from '../utils/trip-distance';
import {classifyTripOdometer, TRIP_ODOMETER_ISSUE_LABELS} from '../utils/trip-odometer-pendency';
import {formatDateTimeBr} from '../utils/trip-status';

export interface TripOdometerCardProps {
  trip: Trip;
  corrections: TripOdometerCorrection[];
  canCorrect: boolean;
  onChanged: () => void;
}

function km(value: number | null): string {
  return value === null ? '—' : `${value.toLocaleString('pt-BR', {maximumFractionDigits: 2})} km`;
}

function parseKm(value: string): number | null {
  if (!value.trim()) return null;
  const num = Number(value.replace(',', '.'));
  return Number.isFinite(num) ? num : null;
}

function CorrectOdometerForm({
  trip,
  onDone,
  onCancel,
}: {
  trip: Trip;
  onDone: () => void;
  onCancel: () => void;
}) {
  const toast = useToast();
  const [initial, setInitial] = React.useState(trip.initialOdometerKm?.toString() ?? '');
  const [final, setFinal] = React.useState(trip.finalOdometerKm?.toString() ?? '');
  const [reason, setReason] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});

  const start = parseKm(initial);
  const end = parseKm(final);
  const distance = start !== null && end !== null ? end - start : null;

  async function handleSubmit() {
    setError(null);
    setFieldErrors({});
    setLoading(true);
    const result = await correctTripOdometerAction(trip.id, {
      initialOdometerKm: initial,
      finalOdometerKm: final,
      reason,
    });
    setLoading(false);
    if (!result.success) {
      setError(result.error ?? 'Não foi possível corrigir o KM.');
      setFieldErrors((result.fieldErrors ?? {}) as Record<string, string>);
      return;
    }
    toast.success('KM da viagem corrigido e registrado na auditoria.');
    onDone();
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Correção excepcional: informe as leituras reais do odômetro. A alteração fica registrada com seu usuário, a data,
        os valores anteriores e os novos. Não use o KM planejado como leitura.
      </p>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="KM inicial"
          htmlFor="odometer-correction-initial"
          required
          error={fieldErrors.initialOdometerKm}
          hint={`Atual: ${km(trip.initialOdometerKm)}`}
        >
          <Input
            id="odometer-correction-initial"
            type="number"
            min={0}
            step="0.01"
            value={initial}
            onChange={(event) => setInitial(event.target.value)}
            disabled={loading}
          />
        </FormField>
        <FormField
          label="KM final"
          htmlFor="odometer-correction-final"
          required
          error={fieldErrors.finalOdometerKm}
          hint={`Atual: ${km(trip.finalOdometerKm)}`}
        >
          <Input
            id="odometer-correction-final"
            type="number"
            min={0}
            step="0.01"
            value={final}
            onChange={(event) => setFinal(event.target.value)}
            disabled={loading}
          />
        </FormField>
      </div>
      {distance !== null ? (
        <p className={distance > 0 ? 'text-sm' : 'text-sm text-destructive'} aria-live="polite">
          KM realizado: <strong>{distance > 0 ? km(distance) : 'inválido'}</strong>
        </p>
      ) : null}
      <FormField
        label="Motivo da correção"
        htmlFor="odometer-correction-reason"
        required
        error={fieldErrors.reason}
        hint="Ex.: leitura do painel digitada errada; conferido no tacógrafo."
      >
        <Textarea
          id="odometer-correction-reason"
          value={reason}
          maxLength={500}
          onChange={(event) => setReason(event.target.value)}
          disabled={loading}
        />
      </FormField>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={loading}>
          Voltar
        </Button>
        <Button type="button" size="sm" onClick={handleSubmit} disabled={loading}>
          {loading && <Loader2 className="size-4 animate-spin" />}
          Registrar correção
        </Button>
      </div>
    </div>
  );
}

/**
 * Quilometragem da viagem concluída (migration 119): KM real, situação,
 * correção excepcional (permissão trips:odometer_correct) e auditoria.
 */
function TripOdometerCard({trip, corrections, canCorrect, onChanged}: TripOdometerCardProps) {
  const [open, setOpen] = React.useState(false);
  if (trip.tripStatus !== 'completed') return null;

  const issue = classifyTripOdometer(trip);
  const planned = resolveTripPlannedDistanceKm(trip.plannedDistanceKm);
  const realKm =
    !issue && trip.initialOdometerKm !== null && trip.finalOdometerKm !== null
      ? trip.finalOdometerKm - trip.initialOdometerKm
      : null;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
        <CardTitle className="flex items-center gap-2 text-sm font-medium">
          <Gauge className="size-4" />
          Quilometragem
        </CardTitle>
        {canCorrect ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
            <Wrench className="size-4" />
            Corrigir KM
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <dl className="grid gap-3 sm:grid-cols-4">
          <div>
            <dt className="text-muted-foreground">KM inicial</dt>
            <dd className="font-medium">{km(trip.initialOdometerKm)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">KM final</dt>
            <dd className="font-medium">{km(trip.finalOdometerKm)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">KM real (odômetro)</dt>
            <dd className="font-medium">
              {realKm !== null ? km(realKm) : <Badge variant="warning">{TRIP_ODOMETER_ISSUE_LABELS[issue!]}</Badge>}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">KM planejado (referência)</dt>
            <dd className="font-medium">{km(planned)}</dd>
          </div>
        </dl>
        {issue ? (
          <Alert variant="warning">
            <AlertDescription>
              Viagem concluída sem KM real válido: fica fora do custo/KM e do rateio por KM. O KM planejado não é usado
              como realizado.{' '}
              {canCorrect
                ? 'Registre as leituras reais em "Corrigir KM".'
                : 'Peça a quem tem a permissão de correção de KM para registrar as leituras reais.'}
            </AlertDescription>
          </Alert>
        ) : null}
        {corrections.length > 0 ? (
          <div className="space-y-2">
            <p className="font-medium">Correções registradas</p>
            <ul className="space-y-2">
              {corrections.map((correction) => (
                <li key={correction.id} className="rounded-md border p-2 text-xs">
                  <p>
                    {formatDateTimeBr(correction.correctedAt)} · {correction.correctedByName ?? 'Usuário'}
                  </p>
                  <p>
                    {km(correction.previousInitialOdometerKm)} → {km(correction.previousFinalOdometerKm)} passou para{' '}
                    {km(correction.newInitialOdometerKm)} → {km(correction.newFinalOdometerKm)}
                  </p>
                  <p className="text-muted-foreground">Motivo: {correction.reason}</p>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Corrigir KM da viagem"
        description={`Viagem ${trip.tripNumber}`}
        size="md"
      >
        {open ? (
          <CorrectOdometerForm
            trip={trip}
            onCancel={() => setOpen(false)}
            onDone={() => {
              setOpen(false);
              onChanged();
            }}
          />
        ) : null}
      </Modal>
    </Card>
  );
}

export {TripOdometerCard};
