'use client';

import {Loader2, Save} from 'lucide-react';
import {useRouter} from 'next/navigation';
import * as React from 'react';

import {FormField} from '@/components/master/shared/form-field';
import {Modal} from '@/components/master/shared/modal';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {useToast} from '@/contexts/feedback/toast-context';
import type {ActionResult} from '@/features/organization/shared/action-result';
import type {VehicleSelectOption} from '@/features/vehicles/types';
import {todayCivilDate} from '@/lib/formatting/date';

import {
  replaceFinancingVehiclesAction,
  reversePaymentAction,
  setInstallmentCompositionAction,
} from '../actions/financing-actions';
import {centsToInput, formatCents, parseBrlToCents} from '../model/format';
import {reversalDateError} from '../model/movement-dates';
import type {FinancingInstallmentView, FinancingPaymentView, FinancingVehicleLinkView} from '../model/view-types';
import {MoneyInput} from './money-input';
import {newVehicleShareRow, sharesTotal, toVehicleShares, type VehicleShareRow, VehicleSharesEditor} from './vehicle-shares-editor';

function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function Actions({submitting, label, onClose, disabled}: {submitting: boolean; label: string; onClose: () => void; disabled?: boolean}) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button type="button" variant="outline" onClick={onClose}>
        Voltar
      </Button>
      <Button type="submit" disabled={submitting || disabled}>
        {submitting ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
        {label}
      </Button>
    </div>
  );
}

function useSubmit(onClose: () => void, successMessage: string) {
  const router = useRouter();
  const toast = useToast();
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  async function run(action: () => Promise<ActionResult<unknown>>) {
    setSubmitting(true);
    setError(null);
    const result = await action();
    setSubmitting(false);
    if (!result.success) {
      setError(result.error);
      return;
    }
    toast.success(successMessage);
    onClose();
    router.refresh();
  }
  return {submitting, error, setError, run};
}

/** Motivo obrigatório: cancelar contrato ou parcela. */
export function ReasonDialog({
  open,
  onClose,
  title,
  description,
  confirmLabel,
  successMessage,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  confirmLabel: string;
  successMessage: string;
  onConfirm: (reason: string) => Promise<ActionResult<unknown>>;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} description={description} size="md">
      {open && <ReasonForm onClose={onClose} confirmLabel={confirmLabel} successMessage={successMessage} onConfirm={onConfirm} />}
    </Modal>
  );
}

function ReasonForm({
  onClose,
  confirmLabel,
  successMessage,
  onConfirm,
}: {
  onClose: () => void;
  confirmLabel: string;
  successMessage: string;
  onConfirm: (reason: string) => Promise<ActionResult<unknown>>;
}) {
  const [reason, setReason] = React.useState('');
  const {submitting, error, run} = useSubmit(onClose, successMessage);
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void run(() => onConfirm(reason));
      }}
    >
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <FormField label="Motivo" htmlFor="vf-reason" required>
        <Textarea id="vf-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required />
      </FormField>
      <Actions submitting={submitting} label={confirmLabel} onClose={onClose} disabled={!reason.trim()} />
    </form>
  );
}

export function PaymentReversalDialog({
  open,
  onClose,
  payment,
  financingId,
}: {
  open: boolean;
  onClose: () => void;
  payment: FinancingPaymentView | null;
  financingId: string;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Estornar pagamento"
      description="O estorno é um movimento novo; o pagamento original continua no histórico."
      size="md"
    >
      {open && payment && <ReversalForm payment={payment} financingId={financingId} onClose={onClose} />}
    </Modal>
  );
}

function ReversalForm({payment, financingId, onClose}: {payment: FinancingPaymentView; financingId: string; onClose: () => void}) {
  const [key] = React.useState(newKey);
  const [reason, setReason] = React.useState('');
  const [today] = React.useState(todayCivilDate);
  const [date, setDate] = React.useState(today);
  const dateError = date ? reversalDateError(date, payment.paymentDate, today) : null;
  const {submitting, error, run} = useSubmit(onClose, 'Pagamento estornado');
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (dateError) return;
        void run(() => reversePaymentAction(payment.id, financingId, {idempotencyKey: key, reason, reversalDate: date}));
      }}
    >
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <p className="text-sm text-muted-foreground">
        Pagamento de {formatCents(payment.amountCents)}
        {payment.installmentNumber !== null && ` da parcela ${payment.installmentNumber}`}. A parcela volta a ficar em aberto pelo
        mesmo valor.
      </p>
      <FormField label="Data do estorno" htmlFor="vf-rev-date" error={dateError ?? undefined} required>
        <Input
          id="vf-rev-date"
          type="date"
          value={date}
          min={payment.paymentDate}
          max={today}
          onChange={(e) => setDate(e.target.value)}
          aria-invalid={dateError ? true : undefined}
          required
        />
      </FormField>
      <FormField label="Motivo" htmlFor="vf-rev-reason" required>
        <Textarea id="vf-rev-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required />
      </FormField>
      <Actions submitting={submitting} label="Estornar" onClose={onClose} disabled={!reason.trim() || Boolean(dateError)} />
    </form>
  );
}

export function InstallmentCompositionDialog({
  open,
  onClose,
  installment,
}: {
  open: boolean;
  onClose: () => void;
  installment: FinancingInstallmentView | null;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={installment ? `Composição da parcela ${installment.number}` : 'Composição da parcela'}
      description="Informe juros, principal e encargos exatamente como discriminados pelo credor (carnê, contrato ou extrato). Prevalece sobre o cálculo."
      size="md"
    >
      {open && installment && <CompositionForm installment={installment} onClose={onClose} />}
    </Modal>
  );
}

function CompositionForm({installment, onClose}: {installment: FinancingInstallmentView; onClose: () => void}) {
  const [principal, setPrincipal] = React.useState(centsToInput(installment.principalCents));
  const [interest, setInterest] = React.useState(centsToInput(installment.interestCents));
  const [charges, setCharges] = React.useState(centsToInput(installment.chargesCents || null));
  const {submitting, error, run} = useSubmit(onClose, 'Composição informada');
  const p = parseBrlToCents(principal) ?? 0;
  const i = parseBrlToCents(interest) ?? 0;
  const c = parseBrlToCents(charges) ?? 0;
  const sum = p + i + c;
  const matches = sum === installment.totalCents;
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void run(() =>
          setInstallmentCompositionAction(installment.id, installment.financingId, installment.totalCents, {
            principalCents: p,
            interestCents: i,
            chargesCents: c,
          }),
        );
      }}
    >
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <FormField label="Principal" htmlFor="vf-comp-p" required>
          <MoneyInput id="vf-comp-p" value={principal} onChange={setPrincipal} required />
        </FormField>
        <FormField label="Juros" htmlFor="vf-comp-i" required>
          <MoneyInput id="vf-comp-i" value={interest} onChange={setInterest} required />
        </FormField>
        <FormField label="Encargos" htmlFor="vf-comp-c">
          <MoneyInput id="vf-comp-c" value={charges} onChange={setCharges} />
        </FormField>
      </div>
      <p className={matches ? 'text-sm text-muted-foreground' : 'text-sm font-medium text-destructive'}>
        Soma {formatCents(sum)} · total da parcela {formatCents(installment.totalCents)}
        {!matches && ' — precisam ser iguais'}
      </p>
      <Actions submitting={submitting} label="Salvar composição" onClose={onClose} disabled={!matches} />
    </form>
  );
}

export function VehicleLinksDialog({
  open,
  onClose,
  financingId,
  currentLinks,
  vehicles,
}: {
  open: boolean;
  onClose: () => void;
  financingId: string;
  currentLinks: FinancingVehicleLinkView[];
  vehicles: VehicleSelectOption[];
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Trocar veículos do contrato"
      description="Os vínculos atuais terminam no dia anterior à data da troca; os novos valem a partir dela. O histórico é preservado."
      size="lg"
    >
      {open && <LinksForm financingId={financingId} currentLinks={currentLinks} vehicles={vehicles} onClose={onClose} />}
    </Modal>
  );
}

function LinksForm({
  financingId,
  currentLinks,
  vehicles,
  onClose,
}: {
  financingId: string;
  currentLinks: FinancingVehicleLinkView[];
  vehicles: VehicleSelectOption[];
  onClose: () => void;
}) {
  const [date, setDate] = React.useState(todayCivilDate());
  const [rows, setRows] = React.useState<VehicleShareRow[]>(() =>
    currentLinks.length > 0
      ? currentLinks.map((l) => newVehicleShareRow(l.vehicleId, String(l.sharePercent).replace('.', ',')))
      : [newVehicleShareRow('', '100')],
  );
  const {submitting, error, run} = useSubmit(onClose, 'Veículos atualizados');
  const total = sharesTotal(rows);
  const valid = rows.every((r) => r.vehicleId) && (rows.length === 1 || total === 100);
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void run(() => replaceFinancingVehiclesAction(financingId, {effectiveDate: date, vehicles: toVehicleShares(rows)}));
      }}
    >
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <FormField label="Vale a partir de" htmlFor="vf-links-date" required>
        <Input id="vf-links-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
      </FormField>
      <VehicleSharesEditor idPrefix="vf-links" rows={rows} onChange={setRows} vehicles={vehicles} />
      <Actions submitting={submitting} label="Salvar veículos" onClose={onClose} disabled={!valid} />
    </form>
  );
}
