'use client';

import {AlertTriangle, Loader2, Paperclip, Save} from 'lucide-react';
import {useRouter} from 'next/navigation';
import * as React from 'react';

import {FormField} from '@/components/master/shared/form-field';
import {Modal} from '@/components/master/shared/modal';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Button} from '@/components/ui/button';
import {nativeControlClassName} from '@/components/ui/form-styles';
import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {useToast} from '@/contexts/feedback/toast-context';
import {formatDate, todayCivilDate} from '@/lib/formatting/date';
import {FINANCIAL_STORAGE_BUCKET} from '@/lib/storage/buckets';
import {createClient} from '@/supabase/client';

import {registerPaymentAction} from '../actions/financing-actions';
import {
  ALLOCATION_SOURCE_LABELS,
  type FinancingPaymentMethod,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  RECEIPT_ACCEPTED_TYPES,
  RECEIPT_MAX_BYTES,
} from '../constants';
import {centsToInput, formatCents, parseBrlToCents} from '../model/format';
import {paymentDateError} from '../model/movement-dates';
import {
  chargesLeftUnapplied,
  openComposition,
  previewPayment,
  suggestCreditorAllocation,
} from '../model/payment-preview';
import {buildReceiptPath} from '../model/receipt-path';
import type {FinancingInstallmentView, FinancingPaymentContext} from '../model/view-types';
import {MoneyInput} from './money-input';

export interface InstallmentPaymentDialogProps {
  open: boolean;
  onClose: () => void;
  companyId: string;
  installment: FinancingInstallmentView | null;
  contract: FinancingPaymentContext | null;
}

export function InstallmentPaymentDialog({open, onClose, companyId, installment, contract}: InstallmentPaymentDialogProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={installment ? `Registrar pagamento — parcela ${installment.number}` : 'Registrar pagamento'}
      description={contract ? `${contract.financingTitle} · ${contract.creditorName}` : undefined}
      size="lg"
    >
      {open && installment && contract && (
        <PaymentForm key={installment.id} companyId={companyId} installment={installment} contract={contract} onClose={onClose} />
      )}
    </Modal>
  );
}

function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function PaymentForm({
  companyId,
  installment,
  contract,
  onClose,
}: {
  companyId: string;
  installment: FinancingInstallmentView;
  contract: FinancingPaymentContext;
  onClose: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [idempotencyKey] = React.useState(newKey);
  const [today] = React.useState(todayCivilDate);
  const [paymentDate, setPaymentDate] = React.useState(today);
  const dateError = paymentDate ? paymentDateError(paymentDate, today) : null;
  const [amount, setAmount] = React.useState(centsToInput(installment.openCents));
  const [lateCharges, setLateCharges] = React.useState('');
  const [method, setMethod] = React.useState<FinancingPaymentMethod | ''>('');
  const [notes, setNotes] = React.useState('');
  const clauseRequired = contract.paymentAllocationRule === 'contract_clause' && installment.compositionSource !== 'unknown';
  const [discriminate, setDiscriminate] = React.useState(clauseRequired);
  const [interest, setInterest] = React.useState('');
  const [principal, setPrincipal] = React.useState('');
  const [charges, setCharges] = React.useState('');
  const [file, setFile] = React.useState<File | null>(null);
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  const amountCents = parseBrlToCents(amount);
  const lateCents = parseBrlToCents(lateCharges) ?? 0;
  const allocation =
    discriminate && installment.compositionSource !== 'unknown'
      ? {
          interestCents: parseBrlToCents(interest) ?? 0,
          principalCents: parseBrlToCents(principal) ?? 0,
          chargesCents: parseBrlToCents(charges) ?? 0,
        }
      : null;
  const preview =
    amountCents !== null && !Number.isNaN(amountCents) && !Number.isNaN(lateCents)
      ? previewPayment({installment, contract, paymentDate, amountCents, lateChargesCents: lateCents, creditorAllocation: allocation})
      : null;
  const open = openComposition(installment);
  const chargesAtRisk = preview ? chargesLeftUnapplied(preview, open) : 0;

  /** Preenche a discriminação com a composição em aberto da parcela (limitada ao líquido pago). */
  function fillFromComposition() {
    if (!open) return;
    const net = (amountCents !== null && !Number.isNaN(amountCents) ? amountCents : installment.openCents) - lateCents;
    const suggestion = suggestCreditorAllocation(open, net);
    setDiscriminate(true);
    setInterest(centsToInput(suggestion.interestCents));
    setPrincipal(centsToInput(suggestion.principalCents));
    setCharges(centsToInput(suggestion.chargesCents));
  }

  function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const next = event.target.files?.[0] ?? null;
    setFileError(null);
    if (!next) {
      setFile(null);
      return;
    }
    if (!(RECEIPT_ACCEPTED_TYPES as readonly string[]).includes(next.type)) {
      setFileError('Use PDF, JPG, PNG ou WEBP.');
      setFile(null);
      return;
    }
    if (next.size > RECEIPT_MAX_BYTES) {
      setFileError('Arquivo muito grande. Máximo 10 MB.');
      setFile(null);
      return;
    }
    setFile(next);
  }

  async function uploadReceipt(): Promise<string | null> {
    if (!file) return null;
    const path = buildReceiptPath(companyId, installment.id, file.name);
    const {error} = await createClient()
      .storage.from(FINANCIAL_STORAGE_BUCKET)
      .upload(path, file, {upsert: false, contentType: file.type});
    if (error) {
      throw new Error(
        'Não foi possível anexar o comprovante (o envio de arquivos financeiros exige a permissão de editar o Financeiro). Remova o arquivo para registrar sem comprovante.',
      );
    }
    return path;
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    if (dateError) {
      setFormError(dateError);
      return;
    }
    if (!preview?.ok) {
      setFormError(preview && !preview.ok ? preview.message : 'Informe o valor pago.');
      return;
    }
    setSubmitting(true);
    try {
      const receiptPath = await uploadReceipt();
      const result = await registerPaymentAction(installment.id, contract.financingId, {
        idempotencyKey,
        paymentDate,
        amountCents: amountCents!,
        lateChargesCents: lateCents,
        creditorAllocation: allocation,
        paymentMethod: method || null,
        receiptPath,
        notes: notes || null,
      });
      if (!result.success) {
        setFormError(result.error);
        return;
      }
      toast.success('Pagamento registrado');
      onClose();
      router.refresh();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Erro ao registrar o pagamento.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {formError && (
        <Alert variant="destructive">
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      )}

      <dl className="grid gap-3 rounded-lg border border-border bg-muted/30 p-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">Vencimento</dt>
          <dd className="font-medium">{formatDate(installment.dueDate)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Total da parcela</dt>
          <dd className="font-medium tabular-nums">{formatCents(installment.totalCents)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Em aberto</dt>
          <dd className="font-medium tabular-nums">{formatCents(installment.openCents)}</dd>
        </div>
        {open && (
          <div className="sm:col-span-3 border-t border-border pt-2">
            <dt className="text-xs text-muted-foreground">Composição em aberto (contrato)</dt>
            <dd className="tabular-nums">
              Juros {formatCents(open.interestCents)} · Principal {formatCents(open.principalCents)} · Encargos{' '}
              {formatCents(open.chargesCents)}
            </dd>
          </div>
        )}
      </dl>
      {!contract.allowsPartialPayment && (
        <p className="text-xs text-muted-foreground">O contrato não permite pagamento parcial: o valor precisa quitar a parcela.</p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Data do pagamento" htmlFor="vfp-date" error={dateError ?? undefined} required>
          <Input
            id="vfp-date"
            type="date"
            value={paymentDate}
            max={today}
            onChange={(e) => setPaymentDate(e.target.value)}
            aria-invalid={dateError ? true : undefined}
            required
          />
        </FormField>
        <FormField label="Valor pago" htmlFor="vfp-amount" hint="Inclui multa e juros de atraso, se houver." required>
          <MoneyInput id="vfp-amount" value={amount} onChange={setAmount} required />
        </FormField>
        <FormField label="Multa e juros de atraso" htmlFor="vfp-late" hint="Só quando cobrados e discriminados pelo credor.">
          <MoneyInput id="vfp-late" value={lateCharges} onChange={setLateCharges} />
        </FormField>
        <FormField label="Forma de pagamento" htmlFor="vfp-method">
          <select
            id="vfp-method"
            className={nativeControlClassName}
            value={method}
            onChange={(e) => setMethod(e.target.value as FinancingPaymentMethod | '')}
          >
            <option value="">Não informada</option>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {PAYMENT_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
        </FormField>
      </div>

      {installment.compositionSource !== 'unknown' && (
        <div className="space-y-3 rounded-lg border border-border p-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium" htmlFor="vfp-discriminate">
            <input
              id="vfp-discriminate"
              type="checkbox"
              className="size-4 rounded border-input accent-primary"
              checked={discriminate}
              disabled={clauseRequired}
              onChange={(e) => setDiscriminate(e.target.checked)}
            />
            Aplicação discriminada pelo credor (recibo, boleto ou extrato)
          </label>
          <p className="text-xs text-muted-foreground">
            Sem a discriminação, vale a regra legal: juros antes do principal. Encargos (tarifas, seguro, IOF) não têm prioridade
            presumida e ficam sem aplicação definida, salvo cláusula do contrato.
          </p>
          {clauseRequired && (
            <p className="text-xs text-muted-foreground">O contrato define a ordem em cláusula: informe a aplicação conforme ela.</p>
          )}
          {discriminate && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <FormField label="Juros" htmlFor="vfp-int">
                  <MoneyInput id="vfp-int" value={interest} onChange={setInterest} />
                </FormField>
                <FormField label="Principal" htmlFor="vfp-pri">
                  <MoneyInput id="vfp-pri" value={principal} onChange={setPrincipal} />
                </FormField>
                <FormField label="Encargos discriminados" htmlFor="vfp-chg" hint="Tarifas, seguro, IOF etc. do recibo.">
                  <MoneyInput id="vfp-chg" value={charges} onChange={setCharges} />
                </FormField>
              </div>
              {open && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={fillFromComposition}>
                    Preencher com a composição da parcela
                  </Button>
                  <span className="text-xs text-muted-foreground">Confira com o recibo do credor antes de confirmar.</span>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <FormField label="Comprovante (opcional)" htmlFor="vfp-receipt" error={fileError ?? undefined} hint="PDF ou imagem, até 10 MB.">
        <div className="flex items-center gap-2">
          <Paperclip className="size-4 shrink-0 text-muted-foreground" />
          <input
            id="vfp-receipt"
            type="file"
            accept={RECEIPT_ACCEPTED_TYPES.join(',')}
            onChange={handleFile}
            className="w-full text-sm file:mr-3 file:rounded-md file:border file:border-input file:bg-card file:px-3 file:py-1.5 file:text-sm"
          />
        </div>
      </FormField>

      <FormField label="Observações" htmlFor="vfp-notes">
        <Textarea id="vfp-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </FormField>

      <div className="rounded-lg border border-border p-3" aria-live="polite">
        <p className="mb-2 text-sm font-medium">Como o valor será aplicado</p>
        {!preview && <p className="text-sm text-muted-foreground">Informe o valor pago.</p>}
        {preview && !preview.ok && <p className="text-sm text-destructive">{preview.message}</p>}
        {preview?.ok && (
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div className="sm:col-span-2 text-xs text-muted-foreground">{ALLOCATION_SOURCE_LABELS[preview.allocation.source]}</div>
            <Row label="Juros" value={preview.allocation.appliedInterestCents} />
            <Row label="Principal (amortização)" value={preview.allocation.appliedPrincipalCents} />
            <Row
              label={
                preview.allocation.source === 'creditor_statement'
                  ? 'Encargos discriminados pelo credor'
                  : preview.allocation.source === 'contract_clause'
                    ? 'Encargos (cláusula do contrato)'
                    : 'Encargos aplicados'
              }
              value={preview.allocation.appliedChargesCents}
            />
            <Row label="Multa e juros de atraso" value={preview.allocation.lateChargesCents} />
            <Row
              label="Sem aplicação definida"
              hint="conta como pago; não abate juros, principal nem encargos"
              value={preview.allocation.unappliedCents}
            />
            <Row label="Fica em aberto na parcela" value={preview.allocation.remainingCents} />
          </dl>
        )}
        {preview?.ok && preview.allocation.unappliedCents > 0 && (
          <Alert variant="warning" className="mt-3">
            <AlertTriangle />
            <AlertDescription>
              <strong>{formatCents(preview.allocation.unappliedCents)} ficarão sem aplicação definida</strong>: o valor conta
              como pago na parcela, mas não abate juros, principal nem encargos, e o saldo devedor não diminui por ele.
              {preview.allocation.source === 'legal_default' && chargesAtRisk > 0 && (
                <>
                  {' '}
                  Desse valor, {formatCents(chargesAtRisk)} são encargos da parcela: pela regra legal eles não têm prioridade
                  presumida. Se o recibo do credor os discrimina, informe a discriminação.{' '}
                  <button type="button" className="font-medium underline underline-offset-2" onClick={fillFromComposition}>
                    Usar a composição da parcela
                  </button>
                </>
              )}
              {preview.allocation.source === 'legal_default' &&
                chargesAtRisk === 0 &&
                ' Para aplicar esse valor, informe a discriminação do credor.'}
              {preview.allocation.source === 'creditor_statement' &&
                ' Confira se a discriminação do credor soma o valor líquido pago.'}
            </AlertDescription>
          </Alert>
        )}
      </div>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" disabled={submitting || !preview?.ok || Boolean(dateError)}>
          {submitting ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
          Confirmar pagamento
        </Button>
      </div>
    </form>
  );
}

function Row({label, value, hint}: {label: string; value: number; hint?: string}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-muted-foreground">
        {label}
        {hint && <span className="block text-xs">{hint}</span>}
      </dt>
      <dd className="tabular-nums">{formatCents(value)}</dd>
    </div>
  );
}
