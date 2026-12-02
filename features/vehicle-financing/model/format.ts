/**
 * Formatação e leitura de valores digitados (pt-BR) para a interface.
 * Leitura em centavos inteiros, sem ponto flutuante.
 */

import type {Cents} from '../utils/cents';

const BRL = new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'BRL'});

export function formatCents(cents: Cents | null | undefined): string {
  if (cents === null || cents === undefined) return '—';
  return BRL.format(cents / 100);
}

/** "1.234,56" → 123456; vazio → null; texto inválido → NaN. */
export function parseBrlToCents(value: string): Cents | null {
  const trimmed = value.replace(/\s/g, '').replace(/R\$/gi, '');
  if (!trimmed) return null;
  const match = /^(\d{1,3}(?:\.\d{3})*|\d+)(?:,(\d{1,2}))?$/.exec(trimmed);
  if (!match) return Number.NaN;
  const units = match[1]!.replace(/\./g, '');
  const fraction = (match[2] ?? '').padEnd(2, '0');
  return Number(units) * 100 + Number(fraction);
}

/** Máscara de digitação: só dígitos, sempre 2 casas. */
export function maskBrlInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  if (!digits) return '';
  const cents = Number(digits.slice(-15));
  return (cents / 100).toLocaleString('pt-BR', {minimumFractionDigits: 2, maximumFractionDigits: 2});
}

export function centsToInput(cents: Cents | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  return (cents / 100).toLocaleString('pt-BR', {minimumFractionDigits: 2, maximumFractionDigits: 2});
}

/** "1,49" → 1.49; aceita ponto ou vírgula; vazio → null; inválido → NaN. */
export function parseDecimalInput(value: string): number | null {
  const trimmed = value.trim().replace(/%$/, '').trim();
  if (!trimmed) return null;
  if (!/^\d+([.,]\d+)?$/.test(trimmed)) return Number.NaN;
  return Number(trimmed.replace(',', '.'));
}

/** Taxa decimal gravada → "1,4900% a.m." */
export function formatMonthlyRate(rate: number | null): string {
  if (rate === null) return '—';
  return `${(rate * 100).toLocaleString('pt-BR', {minimumFractionDigits: 2, maximumFractionDigits: 4})}% a.m.`;
}

export function formatShare(percent: number): string {
  return `${percent.toLocaleString('pt-BR', {maximumFractionDigits: 4})}%`;
}

/** "2026-03-01" → "mar/2026" */
export function formatMonthLabel(month: string): string {
  const [year, m] = month.split('-');
  const names = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  return `${names[Number(m) - 1] ?? m}/${year}`;
}
