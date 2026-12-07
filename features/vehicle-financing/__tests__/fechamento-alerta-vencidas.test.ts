// Fechamento do módulo: alerta de parcelas vencidas no Dashboard Executivo.
// Cenário da homologação em 07/12/2026: parcela 1 paga, parcelas 2–6 vencidas
// (R$ 74.718,35), a mais antiga em 20/07/2026 (140 dias).
import {describe, expect, it} from 'vitest';

import {
  buildDashboardFinancingPosition,
  buildOverdueFinancingAlert,
  type FinancingLedgerInput,
  OVERDUE_FINANCING_CRITICAL_AFTER_DAYS,
} from '../model/dre-financing';
import type {FinancingInstallmentView} from '../model/view-types';
import {buildPriceSchedule} from '../services/schedule';

const money = (c: number) => `R$ ${(c / 100).toFixed(2)}`;
const HREF = '/financeiro/financiamentos/parcelas?aba=vencidas';

function ledger(over: {paid?: number[]; partial?: Record<number, number>; contractStatus?: 'active' | 'cancelled'; cancelled?: number[]} = {}): FinancingLedgerInput {
  const schedule = buildPriceSchedule({
    financedCents: 52_000_000,
    rate: 0.0139,
    ratePeriod: 'monthly',
    installmentCount: 48,
    firstDueDate: '2026-06-20',
    chargesPerInstallmentCents: 2_500,
    contractedPaymentCents: 1_491_867,
  });
  const installments = schedule.map((r) => {
    const paid = over.paid?.includes(r.number) ? r.totalCents : (over.partial?.[r.number] ?? 0);
    return {
      id: `i${r.number}`,
      financingId: 'F',
      number: r.number,
      dueDate: r.dueDate,
      principalCents: r.principalCents,
      interestCents: r.interestCents,
      chargesCents: r.chargesCents,
      totalCents: r.totalCents,
      compositionSource: r.compositionSource,
      status: over.cancelled?.includes(r.number) ? 'cancelled' : paid >= r.totalCents ? 'paid' : paid > 0 ? 'partially_paid' : 'pending',
      paidTotalCents: paid,
      appliedInterestCents: 0,
      appliedPrincipalCents: 0,
      appliedChargesCents: 0,
      notes: null,
      cancelledAt: null,
      openCents: r.totalCents - paid,
      isOverdue: false,
      daysOverdue: 0,
      hasValidPayment: paid > 0,
    } as FinancingInstallmentView;
  });
  return {
    contracts: [{id: 'F', status: over.contractStatus ?? 'active', financedCents: 52_000_000, installmentCents: 1_494_367}],
    installments,
    payments: [],
    links: [{financingId: 'F', vehicleId: 'v1', sharePercent: 100, startDate: '2026-05-20', endDate: null}],
  };
}

const position = (l: FinancingLedgerInput, today: string) =>
  buildDashboardFinancingPosition({ledger: l, balances: new Map(), filters: {}, vehicleBranches: new Map(), today});

describe('parcelas vencidas: classificação', () => {
  it('cenário da homologação (07/12/2026): 5 vencidas, R$ 74.718,35, a mais antiga em 20/07/2026', () => {
    expect(position(ledger({paid: [1]}), '2026-12-07').overdue).toEqual({count: 5, cents: 7_471_835, oldestDueDate: '2026-07-20'});
  });

  it('vence hoje não é vencida; vence ontem é', () => {
    expect(position(ledger({paid: [1]}), '2026-07-20').overdue.count).toBe(0);
    expect(position(ledger({paid: [1]}), '2026-07-21').overdue).toMatchObject({count: 1, oldestDueDate: '2026-07-20'});
  });

  it('parcialmente paga: conta pelo valor em aberto', () => {
    const p = position(ledger({paid: [1], partial: {2: 494_367}}), '2026-08-01').overdue;
    expect(p).toEqual({count: 1, cents: 1_000_000, oldestDueDate: '2026-07-20'});
  });

  it('parcela cancelada e contrato cancelado ficam fora', () => {
    expect(position(ledger({paid: [1], cancelled: [2]}), '2026-08-25').overdue).toEqual({count: 1, cents: 1_494_367, oldestDueDate: '2026-08-20'});
    expect(position(ledger({contractStatus: 'cancelled'}), '2026-12-07').overdue).toEqual({count: 0, cents: 0, oldestDueDate: null});
  });
});

describe('alerta do Dashboard Executivo: severidade pelo atraso da mais antiga', () => {
  it('homologação: 140 dias de atraso → Crítico, com a data e os dias na descrição', () => {
    const overdue = position(ledger({paid: [1]}), '2026-12-07').overdue;
    const alert = buildOverdueFinancingAlert(overdue, money, HREF, '2026-12-07')!;
    expect(alert).toMatchObject({variant: 'destructive', title: '5 parcelas de financiamento vencidas'});
    expect(alert.description).toContain('R$ 74718.35');
    expect(alert.description).toContain('20/07/2026 (140 dias de atraso)');
  });

  it(`até ${OVERDUE_FINANCING_CRITICAL_AFTER_DAYS} dias → Atenção; a partir de ${OVERDUE_FINANCING_CRITICAL_AFTER_DAYS + 1} → Crítico`, () => {
    const alertAt = (today: string) =>
      buildOverdueFinancingAlert(position(ledger({paid: [1]}), today).overdue, money, HREF, today)!;
    expect(alertAt('2026-07-21')).toMatchObject({variant: 'warning', title: '1 parcela de financiamento vencida'});
    expect(alertAt('2026-07-21').description).toContain('(1 dia de atraso)');
    // 20/07 + 30 dias = 19/08; em 20/08 a parcela 3 também vence (no dia, ainda não vencida).
    expect(alertAt('2026-08-19').variant).toBe('warning');
    expect(alertAt('2026-08-20').variant).toBe('destructive');
  });

  it('a mais antiga manda: uma recente não rebaixa o alerta', () => {
    const alert = buildOverdueFinancingAlert({count: 2, cents: 1, oldestDueDate: '2026-01-01'}, money, HREF, '2026-03-01')!;
    expect(alert.variant).toBe('destructive');
  });

  it('sem vencidas: sem alerta', () => {
    expect(buildOverdueFinancingAlert(position(ledger(), '2026-06-01').overdue, money, HREF, '2026-06-01')).toBeNull();
  });

  it('sem data de referência: conservador (Crítico)', () => {
    expect(buildOverdueFinancingAlert({count: 1, cents: 1}, money, HREF)!.variant).toBe('destructive');
  });
});
