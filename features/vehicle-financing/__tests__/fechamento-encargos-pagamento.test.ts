// Fechamento do módulo: encargos no formulário de pagamento (achado P7 da
// homologação). Parcela 1 do contrato de homologação: juros R$ 7.228,00,
// principal R$ 7.690,67, encargos R$ 25,00, total R$ 14.943,67.
import {describe, expect, it} from 'vitest';

import {chargesLeftUnapplied, openComposition, previewPayment, suggestCreditorAllocation} from '../model/payment-preview';
import type {FinancingInstallmentView} from '../model/view-types';

function inst(over: Partial<FinancingInstallmentView> = {}): FinancingInstallmentView {
  return {
    id: 'i1',
    financingId: 'F',
    number: 1,
    dueDate: '2026-06-20',
    principalCents: 769_067,
    interestCents: 722_800,
    chargesCents: 2_500,
    totalCents: 1_494_367,
    compositionSource: 'computed_price',
    status: 'pending',
    paidTotalCents: 0,
    appliedInterestCents: 0,
    appliedPrincipalCents: 0,
    appliedChargesCents: 0,
    notes: null,
    cancelledAt: null,
    openCents: 1_494_367,
    isOverdue: false,
    daysOverdue: 0,
    hasValidPayment: false,
    ...over,
  } as FinancingInstallmentView;
}

const LEGAL = {financingStatus: 'active' as const, allowsPartialPayment: false, paymentAllocationRule: 'legal_default' as const};
const PARTIAL = {...LEGAL, allowsPartialPayment: true};

describe('composição em aberto da parcela', () => {
  it('parcela sem pagamento: a composição do contrato inteira', () => {
    expect(openComposition(inst())).toEqual({interestCents: 722_800, principalCents: 769_067, chargesCents: 2_500});
  });

  it('parcela parcialmente paga: desconta o que já foi aplicado', () => {
    const partial = inst({status: 'partially_paid', appliedInterestCents: 722_800, appliedPrincipalCents: 100_000, openCents: 671_567});
    expect(openComposition(partial)).toEqual({interestCents: 0, principalCents: 669_067, chargesCents: 2_500});
  });

  it('composição desconhecida: null (nada a sugerir)', () => {
    expect(openComposition(inst({compositionSource: 'unknown', interestCents: null, principalCents: null}))).toBeNull();
  });
});

describe('sugestão para a discriminação do credor', () => {
  const open = {interestCents: 722_800, principalCents: 769_067, chargesCents: 2_500};

  it('valor integral: reproduz a composição (cenário da homologação)', () => {
    expect(suggestCreditorAllocation(open, 1_494_367)).toEqual(open);
  });

  it('valor menor: juros, depois principal, depois encargos, sem passar do líquido', () => {
    const s = suggestCreditorAllocation(open, 1_000_000);
    expect(s).toEqual({interestCents: 722_800, principalCents: 277_200, chargesCents: 0});
    expect(s.interestCents + s.principalCents + s.chargesCents).toBe(1_000_000);
  });

  it('líquido negativo ou zero: tudo zero', () => {
    expect(suggestCreditorAllocation(open, -10)).toEqual({interestCents: 0, principalCents: 0, chargesCents: 0});
  });

  it('a sugestão aplicada pela prévia não deixa nada sem aplicação', () => {
    const p = previewPayment({
      installment: inst(),
      contract: LEGAL,
      paymentDate: '2026-06-20',
      amountCents: 1_494_367,
      lateChargesCents: 0,
      creditorAllocation: suggestCreditorAllocation(open, 1_494_367),
    });
    expect(p.ok && p.allocation).toMatchObject({
      source: 'creditor_statement',
      appliedInterestCents: 722_800,
      appliedPrincipalCents: 769_067,
      appliedChargesCents: 2_500,
      unappliedCents: 0,
      remainingCents: 0,
    });
  });

  it('com multa/mora, a sugestão usa só o líquido (pago − atraso)', () => {
    const s = suggestCreditorAllocation(open, 1_504_367 - 10_000);
    expect(s).toEqual(open);
  });
});

describe('encargos que ficariam sem aplicação definida (regra legal)', () => {
  it('sem discriminação: os R$ 25,00 de encargos ficam sem aplicação e o aviso os identifica', () => {
    const p = previewPayment({installment: inst(), contract: LEGAL, paymentDate: '2026-06-20', amountCents: 1_494_367, lateChargesCents: 0, creditorAllocation: null});
    expect(p.ok && p.allocation.unappliedCents).toBe(2_500);
    expect(chargesLeftUnapplied(p, openComposition(inst()))).toBe(2_500);
  });

  it('com discriminação do credor: nada a avisar', () => {
    const p = previewPayment({
      installment: inst(),
      contract: LEGAL,
      paymentDate: '2026-06-20',
      amountCents: 1_494_367,
      lateChargesCents: 0,
      creditorAllocation: {interestCents: 722_800, principalCents: 769_067, chargesCents: 2_500},
    });
    expect(chargesLeftUnapplied(p, openComposition(inst()))).toBe(0);
  });

  it('pagamento parcial que nem cobre juros+principal: nenhum encargo em risco', () => {
    const p = previewPayment({installment: inst(), contract: PARTIAL, paymentDate: '2026-06-20', amountCents: 500_000, lateChargesCents: 0, creditorAllocation: null});
    expect(p.ok && p.allocation.unappliedCents).toBe(0);
    expect(chargesLeftUnapplied(p, openComposition(inst()))).toBe(0);
  });

  it('prévia recusada ou composição desconhecida: 0', () => {
    const refused = previewPayment({installment: inst(), contract: LEGAL, paymentDate: '2026-06-20', amountCents: 500_000, lateChargesCents: 0, creditorAllocation: null});
    expect(refused.ok).toBe(false);
    expect(chargesLeftUnapplied(refused, openComposition(inst()))).toBe(0);
    const ok = previewPayment({installment: inst(), contract: LEGAL, paymentDate: '2026-06-20', amountCents: 1_494_367, lateChargesCents: 0, creditorAllocation: null});
    expect(chargesLeftUnapplied(ok, null)).toBe(0);
  });
});
