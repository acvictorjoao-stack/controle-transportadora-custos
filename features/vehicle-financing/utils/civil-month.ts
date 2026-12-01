/**
 * Datas civis (YYYY-MM-DD) e meses de competência (YYYY-MM-01) sem depender do
 * fuso de quem executa. Instantes (timestamptz) viram data civil pelo fuso de
 * negócio em lib/formatting/date.ts (toCivilDate), a mesma regra do DRE.
 */

import {toCivilDate} from '@/lib/formatting/date';

const CIVIL_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export class FinancingDateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FinancingDateError';
  }
}

function parse(civilDate: string): {year: number; month: number; day: number} {
  const match = CIVIL_DATE_PATTERN.exec(civilDate);
  if (!match) throw new FinancingDateError(`Data civil inválida (esperado YYYY-MM-DD): ${civilDate}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new FinancingDateError(`Data civil inexistente: ${civilDate}`);
  }
  return {year, month, day};
}

function format(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function assertCivilDate(civilDate: string): void {
  parse(civilDate);
}

/** Mês de competência (1º dia) de uma data civil. */
export function competenceMonth(civilDate: string): string {
  const {year, month} = parse(civilDate);
  return format(year, month, 1);
}

/** Último dia do mês de uma data civil. */
export function lastDayOfMonth(civilDate: string): string {
  const {year, month} = parse(civilDate);
  return format(year, month, daysInMonth(year, month));
}

/**
 * Soma meses mantendo o dia de referência; se o mês de destino não tiver esse
 * dia (29, 30, 31), usa o último dia do mês. O dia de referência é sempre o da
 * data original — 31/01 + 1 = 28/02 e + 2 = 31/03.
 */
export function addMonthsClamped(civilDate: string, months: number): string {
  if (!Number.isInteger(months)) throw new FinancingDateError(`Meses precisam ser inteiros: ${months}`);
  const {year, month, day} = parse(civilDate);
  const index = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(index / 12);
  const targetMonth = (index % 12) + 1;
  return format(targetYear, targetMonth, Math.min(day, daysInMonth(targetYear, targetMonth)));
}

/** Diferença em dias entre duas datas civis (b − a). */
export function daysBetween(a: string, b: string): number {
  const pa = parse(a);
  const pb = parse(b);
  return Math.round(
    (Date.UTC(pb.year, pb.month - 1, pb.day) - Date.UTC(pa.year, pa.month - 1, pa.day)) / 86_400_000,
  );
}

/**
 * Mês de competência de um instante do banco (ex.: trips.completed_at), no fuso
 * de negócio. Data civil pura também é aceita.
 */
export function competenceMonthOfInstant(value: string | null | undefined): string | null {
  const civil = toCivilDate(value);
  return civil ? competenceMonth(civil) : null;
}
