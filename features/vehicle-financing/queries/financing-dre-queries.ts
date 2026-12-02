/**
 * Leituras da etapa 7: linhas do financiamento no DRE e card do Dashboard.
 * Tudo passa pela RLS do usuário (módulo habilitado + financiamentos:read) e
 * pelo motor da etapa 3; nada é gravado. O DRE e o Dashboard atuais não são
 * recalculados aqui: só recebem as linhas e o card abaixo do que já existe.
 */

import type {SupabaseClient} from '@supabase/supabase-js';

import {
  buildDashboardFinancingPeriod,
  buildDashboardFinancingPosition,
  buildDreFinancing,
  type DashboardFinancingPeriod,
  type DashboardFinancingPosition,
  type DreFinancingFigures,
} from '../model/dre-financing';
import type {ProfitabilityFilters} from '../model/vehicle-cost';
import {computeContractBalance} from '../services/balance';
import {loadFinancingCostData} from './financing-cost-queries';

/** Filtros do DRE/Dashboard (datas opcionais, como no DRE). */
export interface FinancingReportFilters extends Omit<ProfitabilityFilters, 'dateFrom' | 'dateTo'> {
  dateFrom?: string;
  dateTo?: string;
}

export type DreFinancingResult =
  /** A empresa não tem contratos: o DRE fica exatamente como hoje. */
  | {kind: 'none'}
  /** Filtro de centro de custo: o financiamento não pertence a centro de custo. */
  | {kind: 'cost-center'}
  /** Sem período fechado (de e até): a competência mensal precisa de período. */
  | {kind: 'no-period'}
  | {kind: 'ok'; figures: DreFinancingFigures};

const CIVIL_DATE = /^\d{4}-\d{2}-\d{2}$/;

function periodOf(filters: FinancingReportFilters): ProfitabilityFilters | null {
  const {dateFrom, dateTo} = filters;
  if (!dateFrom || !dateTo || !CIVIL_DATE.test(dateFrom) || !CIVIL_DATE.test(dateTo) || dateFrom > dateTo) return null;
  return {...filters, dateFrom, dateTo};
}

export async function getDreFinancing(
  supabase: SupabaseClient,
  companyId: string,
  filters: FinancingReportFilters,
  today: string,
): Promise<DreFinancingResult> {
  const period = periodOf(filters);
  // Sem período ainda é preciso saber se há contratos: o aviso só aparece para quem tem.
  const data = await loadFinancingCostData(
    supabase,
    companyId,
    period?.dateFrom ?? today,
    period?.dateTo ?? today,
    today,
  );
  if (data.ledger.contracts.length === 0) return {kind: 'none'};
  if (filters.costCenterId) return {kind: 'cost-center'};
  if (!period) return {kind: 'no-period'};
  const branches = new Map([...data.vehicles.values()].map((v) => [v.id, v.branch_id]));
  return {
    kind: 'ok',
    figures: buildDreFinancing({
      filters: period,
      trips: data.trips,
      financial: data.financial,
      late: data.late,
      figures: data.figures,
      ledger: data.ledger,
      vehicleBranches: branches,
    }),
  };
}

export type DashboardFinancingResult =
  | {kind: 'none'}
  | {
      kind: 'ok';
      position: DashboardFinancingPosition;
      /** Null com filtro de centro de custo ou sem período. */
      period: DashboardFinancingPeriod | null;
      costCenterFilter: boolean;
    };

export async function getDashboardFinancing(
  supabase: SupabaseClient,
  companyId: string,
  filters: FinancingReportFilters,
  operational: {totalCosts: number; totalKm: number},
  today: string,
): Promise<DashboardFinancingResult> {
  const period = periodOf(filters);
  const data = await loadFinancingCostData(supabase, companyId, period?.dateFrom ?? today, period?.dateTo ?? today, today);
  if (data.ledger.contracts.length === 0) return {kind: 'none'};
  const branches = new Map([...data.vehicles.values()].map((v) => [v.id, v.branch_id]));

  const balances = new Map(
    data.ledger.contracts.map((c) => [
      c.id,
      computeContractBalance(
        c.financedCents,
        data.ledger.installments.filter((i) => i.financingId === c.id),
        today,
      ),
    ]),
  );
  const position = buildDashboardFinancingPosition({
    ledger: data.ledger,
    balances,
    filters,
    vehicleBranches: branches,
    today,
  });

  let periodFigures: DashboardFinancingPeriod | null = null;
  if (period && !filters.costCenterId) {
    const dre = buildDreFinancing({
      filters: period,
      trips: data.trips,
      financial: data.financial,
      late: data.late,
      figures: data.figures,
      ledger: data.ledger,
      vehicleBranches: branches,
    });
    periodFigures = buildDashboardFinancingPeriod(dre, operational);
  }
  return {kind: 'ok', position, period: periodFigures, costCenterFilter: Boolean(filters.costCenterId)};
}
