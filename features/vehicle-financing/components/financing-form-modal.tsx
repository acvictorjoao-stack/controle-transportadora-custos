'use client';

import {Loader2, Save} from 'lucide-react';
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
import {ROUTES} from '@/constants/routes/paths';
import {SupplierSelect} from '@/features/suppliers/components';
import {useSupplierOptions} from '@/features/suppliers/hooks/use-supplier-options';
import type {SupplierSelectOption} from '@/features/suppliers/types';
import type {VehicleSelectOption} from '@/features/vehicles/types';
import {todayCivilDate} from '@/lib/formatting/date';

import {createFinancingAction, updateFinancingDetailsAction} from '../actions/financing-actions';
import {AMORTIZATION_SYSTEM_LABELS} from '../constants';
import {buildContractDraft, type ContractDraftInput, isComputedSystem} from '../model/contract-draft';
import {formatCents, parseBrlToCents, parseDecimalInput} from '../model/format';
import type {FinancingContract} from '../model/view-types';
import type {AmortizationSystem, PaymentAllocationRule} from '../types';
import {MoneyInput} from './money-input';
import {SchedulePreviewTable} from './schedule-preview-table';
import {newVehicleShareRow, toVehicleShares, type VehicleShareRow, VehicleSharesEditor} from './vehicle-shares-editor';

export interface FinancingFormModalProps {
  open: boolean;
  onClose: () => void;
  /** Sem contrato: cadastro. Com contrato: edição dos dados descritivos. */
  contract?: FinancingContract | null;
  vehicles: VehicleSelectOption[];
  suppliers: SupplierSelectOption[];
}

export function FinancingFormModal({open, onClose, contract, vehicles, suppliers}: FinancingFormModalProps) {
  const editing = Boolean(contract);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Editar contrato' : 'Novo contrato de financiamento'}
      description={
        editing
          ? 'Só os dados descritivos podem mudar. Valores, prazo, taxa e parcelas ficam como cadastrados.'
          : 'Os valores vêm do contrato ou do carnê. O cronograma é montado pelo motor de cálculo e conferido antes de salvar.'
      }
      size="xl"
    >
      {open && contract && <EditDetailsForm contract={contract} suppliers={suppliers} onClose={onClose} />}
      {open && !contract && <CreateForm vehicles={vehicles} suppliers={suppliers} onClose={onClose} />}
    </Modal>
  );
}

function Section({title, children}: {title: string; children: React.ReactNode}) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function newRequestId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

interface CreateState {
  title: string;
  creditorName: string;
  supplierId: string | null;
  contractNumber: string;
  contractDate: string;
  firstDueDate: string;
  financed: string;
  downPayment: string;
  installmentCount: string;
  installment: string;
  system: AmortizationSystem;
  ratePercent: string;
  charges: string;
  allowsPartialPayment: boolean;
  allocationRule: PaymentAllocationRule;
  clauseText: string;
  notes: string;
  vehicles: VehicleShareRow[];
}

function initialCreateState(): CreateState {
  const today = todayCivilDate();
  return {
    title: '',
    creditorName: '',
    supplierId: null,
    contractNumber: '',
    contractDate: today,
    firstDueDate: '',
    financed: '',
    downPayment: '',
    installmentCount: '',
    installment: '',
    system: 'price',
    ratePercent: '',
    charges: '',
    allowsPartialPayment: false,
    allocationRule: 'legal_default',
    clauseText: '',
    notes: '',
    vehicles: [newVehicleShareRow('', '100')],
  };
}

function toDraftInput(state: CreateState): ContractDraftInput {
  const computed = isComputedSystem(state.system);
  const count = Number(state.installmentCount);
  return {
    title: state.title,
    creditorName: state.creditorName,
    supplierId: state.supplierId,
    contractNumber: state.contractNumber || null,
    contractDate: state.contractDate,
    firstDueDate: state.firstDueDate,
    financedCents: parseBrlToCents(state.financed) ?? 0,
    downPaymentCents: parseBrlToCents(state.downPayment) ?? 0,
    installmentCount: Number.isInteger(count) ? count : Number.NaN,
    installmentCents: state.system === 'sac' ? null : parseBrlToCents(state.installment),
    amortizationSystem: state.system,
    monthlyRatePercent: computed ? parseDecimalInput(state.ratePercent) : null,
    chargesPerInstallmentCents: computed ? (parseBrlToCents(state.charges) ?? 0) : 0,
    allowsPartialPayment: state.allowsPartialPayment,
    paymentAllocationRule: state.allocationRule,
    allocationClauseText: state.clauseText || null,
    notes: state.notes || null,
    vehicles: toVehicleShares(state.vehicles),
  };
}

/** A prévia só aparece quando os campos que montam o cronograma estão preenchidos. */
function readyForPreview(state: CreateState): boolean {
  const base = state.firstDueDate && state.financed && state.installmentCount;
  if (!base) return false;
  if (isComputedSystem(state.system) && !state.ratePercent) return false;
  if (state.system !== 'sac' && !state.installment) return false;
  return true;
}

function CreateForm({vehicles, suppliers, onClose}: {vehicles: VehicleSelectOption[]; suppliers: SupplierSelectOption[]; onClose: () => void}) {
  const router = useRouter();
  const toast = useToast();
  const [state, setState] = React.useState<CreateState>(initialCreateState);
  const [requestId] = React.useState(newRequestId);
  const [submitting, setSubmitting] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});
  const {options: supplierOptions, onOptionsChange} = useSupplierOptions(suppliers);

  const set = <K extends keyof CreateState>(key: K, value: CreateState[K]) => setState((prev) => ({...prev, [key]: value}));
  const computed = isComputedSystem(state.system);
  const input = React.useMemo(() => toDraftInput(state), [state]);
  const draft = React.useMemo(
    () => (readyForPreview(state) ? buildContractDraft(input, {scheduleOnly: true}) : null),
    [state, input],
  );

  const totals = React.useMemo(() => {
    if (!draft?.ok) return null;
    return draft.schedule.reduce(
      (acc, row) => ({
        total: acc.total + row.totalCents,
        interest: acc.interest + (row.interestCents ?? 0),
        charges: acc.charges + row.chargesCents,
      }),
      {total: 0, interest: 0, charges: 0},
    );
  }, [draft]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});
    const check = buildContractDraft(input);
    if (!check.ok) {
      setFormError(check.error);
      if (check.field) setFieldErrors({[check.field]: check.error});
      return;
    }
    setSubmitting(true);
    const result = await createFinancingAction({...input, creationRequestId: requestId});
    setSubmitting(false);
    if (!result.success) {
      setFormError(result.error);
      setFieldErrors(result.fieldErrors ?? {});
      return;
    }
    toast.success('Contrato cadastrado');
    onClose();
    router.push(ROUTES.financiamentosContratoDetail(result.data.id));
  }

  const installmentLabel = state.system === 'price' ? 'Valor da parcela (carnê)' : 'Valor da parcela';

  return (
    <form onSubmit={handleSubmit} className="space-y-6" noValidate>
      {formError && (
        <Alert variant="destructive">
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      )}

      <Section title="Contrato">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Título" htmlFor="vf-title" error={fieldErrors.title} required>
            <Input id="vf-title" value={state.title} onChange={(e) => set('title', e.target.value)} placeholder="Ex.: Caminhão Volvo FH 2024" required />
          </FormField>
          <FormField label="Credor" htmlFor="vf-creditor" error={fieldErrors.creditorName} required>
            <Input id="vf-creditor" value={state.creditorName} onChange={(e) => set('creditorName', e.target.value)} placeholder="Banco ou financeira" required />
          </FormField>
          <FormField label="Fornecedor (opcional)" htmlFor="vf-supplier" hint="Vincula o credor ao cadastro de fornecedores.">
            <SupplierSelect
              id="vf-supplier"
              value={state.supplierId}
              options={supplierOptions}
              onOptionsChange={onOptionsChange}
              onChange={(supplierId, option) => {
                set('supplierId', supplierId);
                if (option && !state.creditorName) set('creditorName', option.displayName);
              }}
            />
          </FormField>
          <FormField label="Número do contrato" htmlFor="vf-number" error={fieldErrors.contractNumber}>
            <Input id="vf-number" value={state.contractNumber} onChange={(e) => set('contractNumber', e.target.value)} />
          </FormField>
          <FormField label="Data do contrato" htmlFor="vf-date" error={fieldErrors.contractDate} required>
            <Input id="vf-date" type="date" value={state.contractDate} onChange={(e) => set('contractDate', e.target.value)} required />
          </FormField>
          <FormField label="Vencimento da 1ª parcela" htmlFor="vf-first-due" error={fieldErrors.firstDueDate} required>
            <Input id="vf-first-due" type="date" value={state.firstDueDate} onChange={(e) => set('firstDueDate', e.target.value)} required />
          </FormField>
        </div>
      </Section>

      <Section title="Valores e cálculo">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <FormField label="Valor financiado" htmlFor="vf-financed" error={fieldErrors.financedCents} required>
            <MoneyInput id="vf-financed" value={state.financed} onChange={(v) => set('financed', v)} required />
          </FormField>
          <FormField label="Entrada" htmlFor="vf-down" error={fieldErrors.downPaymentCents} hint="Informativo; não entra no cronograma.">
            <MoneyInput id="vf-down" value={state.downPayment} onChange={(v) => set('downPayment', v)} />
          </FormField>
          <FormField label="Quantidade de parcelas" htmlFor="vf-count" error={fieldErrors.installmentCount} required>
            <Input
              id="vf-count"
              inputMode="numeric"
              value={state.installmentCount}
              onChange={(e) => set('installmentCount', e.target.value.replace(/\D/g, '').slice(0, 3))}
              placeholder="1 a 360"
              required
            />
          </FormField>
          <FormField label="Sistema de amortização" htmlFor="vf-system" required>
            <select
              id="vf-system"
              className={nativeControlClassName}
              value={state.system}
              onChange={(e) => set('system', e.target.value as AmortizationSystem)}
            >
              {(['price', 'sac', 'other', 'unknown'] as const).map((system) => (
                <option key={system} value={system}>
                  {AMORTIZATION_SYSTEM_LABELS[system]}
                </option>
              ))}
            </select>
          </FormField>
          {computed && (
            <FormField
              label="Taxa de juros mensal (%)"
              htmlFor="vf-rate"
              error={fieldErrors.monthlyRatePercent}
              hint="Taxa MENSAL do contrato, em percentual (ex.: 1,49). Taxa anual não é convertida."
              required
            >
              <div className="relative">
                <Input
                  id="vf-rate"
                  inputMode="decimal"
                  className="pr-14 text-right tabular-nums"
                  value={state.ratePercent}
                  onChange={(e) => set('ratePercent', e.target.value.replace(/[^\d,.]/g, ''))}
                  placeholder="0,00"
                  required
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground">% a.m.</span>
              </div>
            </FormField>
          )}
          {state.system !== 'sac' && (
            <FormField
              label={installmentLabel}
              htmlFor="vf-installment"
              error={fieldErrors.installmentCents}
              hint={state.system === 'price' ? 'Valor do carnê, com encargos fixos. Prevalece sobre o cálculo (até R$ 0,01).' : undefined}
              required
            >
              <MoneyInput id="vf-installment" value={state.installment} onChange={(v) => set('installment', v)} required />
            </FormField>
          )}
          {computed && (
            <FormField
              label="Encargos fixos por parcela"
              htmlFor="vf-charges"
              error={fieldErrors.chargesPerInstallmentCents}
              hint="Seguro, tarifa etc. discriminados no contrato. Não são juros."
            >
              <MoneyInput id="vf-charges" value={state.charges} onChange={(v) => set('charges', v)} />
            </FormField>
          )}
        </div>
        {!computed && (
          <Alert>
            <AlertDescription>
              Sem taxa mensal e sistema Price/SAC, os juros não serão calculados. Cada parcela fica com &quot;composição não
              informada&quot; até que você informe juros e principal como discriminados pelo credor.
            </AlertDescription>
          </Alert>
        )}
      </Section>

      <Section title="Pagamentos">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Ordem de aplicação dos pagamentos" htmlFor="vf-rule" required>
            <select
              id="vf-rule"
              className={nativeControlClassName}
              value={state.allocationRule}
              onChange={(e) => set('allocationRule', e.target.value as PaymentAllocationRule)}
            >
              <option value="legal_default">Contrato omisso: juros antes do capital (art. 354 CC)</option>
              <option value="contract_clause">Definida em cláusula do contrato</option>
            </select>
          </FormField>
          <div className="flex items-end pb-2">
            <label className="flex cursor-pointer items-center gap-2 text-sm" htmlFor="vf-partial">
              <input
                id="vf-partial"
                type="checkbox"
                className="size-4 rounded border-input accent-primary"
                checked={state.allowsPartialPayment}
                onChange={(e) => set('allowsPartialPayment', e.target.checked)}
              />
              O contrato permite pagamento parcial
            </label>
          </div>
        </div>
        {state.allocationRule === 'contract_clause' && (
          <FormField label="Texto da cláusula" htmlFor="vf-clause" error={fieldErrors.allocationClauseText} required>
            <Textarea id="vf-clause" rows={3} value={state.clauseText} onChange={(e) => set('clauseText', e.target.value)} />
          </FormField>
        )}
      </Section>

      <Section title="Veículos">
        <VehicleSharesEditor idPrefix="vf" rows={state.vehicles} onChange={(rows) => set('vehicles', rows)} vehicles={vehicles} />
        {fieldErrors.vehicles && <p className="text-xs text-destructive">{fieldErrors.vehicles}</p>}
      </Section>

      <FormField label="Observações" htmlFor="vf-notes">
        <Textarea id="vf-notes" rows={2} value={state.notes} onChange={(e) => set('notes', e.target.value)} />
      </FormField>

      <Section title="Prévia do cronograma">
        {!draft && <p className="text-sm text-muted-foreground">Preencha valores, prazo e 1º vencimento para ver as parcelas.</p>}
        {draft && !draft.ok && (
          <Alert variant="destructive">
            <AlertDescription>{draft.error}</AlertDescription>
          </Alert>
        )}
        {draft?.ok && totals && (
          <>
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-xs text-muted-foreground">Total das parcelas</dt>
                <dd className="font-medium tabular-nums">{formatCents(totals.total)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Juros do contrato</dt>
                <dd className="font-medium tabular-nums">{draft.compositionUnknown ? 'Não calculados' : formatCents(totals.interest)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Encargos fixos</dt>
                <dd className="font-medium tabular-nums">{formatCents(totals.charges)}</dd>
              </div>
            </dl>
            <SchedulePreviewTable rows={draft.schedule} />
          </>
        )}
      </Section>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" disabled={submitting || !draft?.ok}>
          {submitting ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
          Salvar contrato
        </Button>
      </div>
    </form>
  );
}

function EditDetailsForm({contract, suppliers, onClose}: {contract: FinancingContract; suppliers: SupplierSelectOption[]; onClose: () => void}) {
  const router = useRouter();
  const toast = useToast();
  const [title, setTitle] = React.useState(contract.title);
  const [creditorName, setCreditorName] = React.useState(contract.creditorName);
  const [supplierId, setSupplierId] = React.useState<string | null>(contract.supplierId);
  const [contractNumber, setContractNumber] = React.useState(contract.contractNumber ?? '');
  const [notes, setNotes] = React.useState(contract.notes ?? '');
  const [clauseText, setClauseText] = React.useState(contract.allocationClauseText ?? '');
  const [submitting, setSubmitting] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});
  const {options: supplierOptions, onOptionsChange} = useSupplierOptions(suppliers);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setFormError(null);
    const result = await updateFinancingDetailsAction(contract.id, {
      title,
      creditorName,
      supplierId,
      contractNumber: contractNumber || null,
      notes: notes || null,
      allocationClauseText: contract.paymentAllocationRule === 'contract_clause' ? clauseText || null : contract.allocationClauseText,
    });
    setSubmitting(false);
    if (!result.success) {
      setFormError(result.error);
      setFieldErrors(result.fieldErrors ?? {});
      return;
    }
    toast.success('Contrato atualizado');
    onClose();
    router.refresh();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {formError && (
        <Alert variant="destructive">
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Título" htmlFor="vfe-title" error={fieldErrors.title} required>
          <Input id="vfe-title" value={title} onChange={(e) => setTitle(e.target.value)} required />
        </FormField>
        <FormField label="Credor" htmlFor="vfe-creditor" error={fieldErrors.creditorName} required>
          <Input id="vfe-creditor" value={creditorName} onChange={(e) => setCreditorName(e.target.value)} required />
        </FormField>
        <FormField label="Fornecedor (opcional)" htmlFor="vfe-supplier">
          <SupplierSelect
            id="vfe-supplier"
            value={supplierId}
            options={supplierOptions}
            onOptionsChange={onOptionsChange}
            onChange={(id) => setSupplierId(id)}
          />
        </FormField>
        <FormField label="Número do contrato" htmlFor="vfe-number" error={fieldErrors.contractNumber}>
          <Input id="vfe-number" value={contractNumber} onChange={(e) => setContractNumber(e.target.value)} />
        </FormField>
      </div>
      {contract.paymentAllocationRule === 'contract_clause' && (
        <FormField label="Texto da cláusula de aplicação" htmlFor="vfe-clause" error={fieldErrors.allocationClauseText} required>
          <Textarea id="vfe-clause" rows={3} value={clauseText} onChange={(e) => setClauseText(e.target.value)} />
        </FormField>
      )}
      <FormField label="Observações" htmlFor="vfe-notes" error={fieldErrors.notes}>
        <Textarea id="vfe-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </FormField>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" disabled={submitting}>
          {submitting ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
          Salvar
        </Button>
      </div>
    </form>
  );
}
