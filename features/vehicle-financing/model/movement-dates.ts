/**
 * Datas de pagamento e estorno (P4). A mesma regra vale na tela, na server
 * action e no banco (migration 118): datas civis YYYY-MM-DD, com "hoje" na
 * data de São Paulo (`todayCivilDate`).
 */

import {formatDate} from '@/lib/formatting/date';

export const FUTURE_PAYMENT_DATE = 'A data do pagamento não pode ser futura.';
export const FUTURE_REVERSAL_DATE = 'A data do estorno não pode ser futura.';

/** Mensagem de erro da data do pagamento, ou null quando é válida. */
export function paymentDateError(paymentDate: string, today: string): string | null {
  return paymentDate > today ? FUTURE_PAYMENT_DATE : null;
}

/** Mensagem de erro da data do estorno, ou null quando é válida. */
export function reversalDateError(reversalDate: string, paymentDate: string, today: string): string | null {
  if (reversalDate > today) return FUTURE_REVERSAL_DATE;
  if (reversalDate < paymentDate) {
    return `A data do estorno não pode ser anterior à do pagamento (${formatDate(paymentDate)}).`;
  }
  return null;
}
