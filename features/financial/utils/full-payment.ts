const brl = new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'BRL'});

function toCents(value: number): number {
  return Math.round(value * 100);
}

/**
 * Marcar como pago quita o lançamento inteiro: não existe saldo restante no
 * modelo. Um valor menor que o da conta sumiria com a diferença, então é
 * recusado. Valor maior é aceito (juros e multa).
 */
export function getPartialPaymentError(
  entryAmount: number,
  paidAmount: number | null | undefined,
): string | null {
  if (paidAmount === null || paidAmount === undefined) return null;
  if (toCents(paidAmount) >= toCents(entryAmount)) return null;
  return (
    `O valor pago não pode ser menor que o valor da conta (${brl.format(entryAmount)}). ` +
    'Pagamento parcial não é aceito. Se houve desconto, corrija antes o valor da conta ou do registro de origem.'
  );
}
