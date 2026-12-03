import type {CashFlowSummary, CashFlowType} from '@/features/cash-flow/types';
import type {FinancialEntryStatus} from '@/features/financial/types';

export interface FinancialDashboardOpenBucket {
  total: number;
  quantidade: number;
}

export interface FinancialDashboardPeriodTotals {
  mes: number;
  hoje: number;
}

export interface FinancialDashboardOverdue {
  aReceber: number;
  aPagar: number;
}

export interface FinancialDashboardResumo {
  totalRecebido: number;
  totalPago: number;
  resultado: number;
}

export interface FinancialDashboardUpcomingRow {
  id: string;
  dueDate: string | null;
  cashFlowType: CashFlowType;
  personName: string | null;
  amount: number;
  currency: string;
  entryStatus: FinancialEntryStatus;
  /** Linha de origem externa (sem lançamento): destino do link e rótulo da origem. */
  href?: string | null;
  originLabel?: string;
}

/**
 * Parte de cada origem externa nos números do painel (mesma regra do Fluxo de
 * Caixa): já somada nos cards; aqui só para o painel dizer quanto é de cada uma.
 */
export interface FinancialDashboardExternalBreakdown {
  originLabel: string;
  aPagar: number;
  quantidadeAPagar: number;
  vencidasAPagar: number;
  pagoMes: number;
}

export interface FinancialDashboardData {
  summary: CashFlowSummary;
  contasAReceber: FinancialDashboardOpenBucket;
  contasAPagar: FinancialDashboardOpenBucket;
  recebimentos: FinancialDashboardPeriodTotals;
  pagamentos: FinancialDashboardPeriodTotals;
  inadimplencia: FinancialDashboardOverdue;
  proximosVencimentos: FinancialDashboardUpcomingRow[];
  resumo: FinancialDashboardResumo;
  /** Só com origens externas incluídas (ex.: módulo habilitado e permissão). */
  externalBreakdown?: FinancialDashboardExternalBreakdown[];
}
