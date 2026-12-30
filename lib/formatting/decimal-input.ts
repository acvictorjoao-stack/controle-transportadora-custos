/** Mantém só o que faz parte de um número digitado: dígitos, vírgula e ponto. */
export function sanitizeDecimalInput(raw: string): string {
  return raw.replace(/[^\d.,]/g, '');
}

/**
 * Lê um número digitado em pt-BR, com vírgula ou ponto decimal.
 *
 * - "3,89" e "3.89" = 3,89; "1.250,50" = 1250,50.
 * - Ponto seguido de 3 dígitos é milhar quando o campo não aceita 3 casas ("201.000" = 201000);
 *   quando aceita, é decimal ("5.899" = 5,899 por litro).
 *
 * Retorna `null` se estiver vazio, for ambíguo ou tiver mais casas do que o campo aceita.
 */
export function parseDecimalInput(raw: string, maxDecimals: number): number | null {
  const text = raw.trim();
  if (!/\d/.test(text) || /[^\d.,]/.test(text)) return null;

  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');

  let decimalAt = Math.max(lastComma, lastDot);
  if (lastComma < 0 && lastDot >= 0) {
    const isThousands = /^\d{1,3}(\.\d{3})+$/.test(text);
    if (isThousands && (maxDecimals < 3 || text.indexOf('.') !== lastDot)) decimalAt = -1;
  }

  const integerText = decimalAt < 0 ? text : text.slice(0, decimalAt);
  const decimals = decimalAt < 0 ? '' : text.slice(decimalAt + 1);
  const thousands = decimalAt === lastDot && lastDot >= 0 ? ',' : '.';

  if (decimals.length > maxDecimals) return null;
  const groups = integerText.split(thousands);
  const validGroups =
    groups.length === 1
      ? /^\d*$/.test(integerText)
      : /^\d{1,3}$/.test(groups[0]) && groups.slice(1).every((group) => /^\d{3}$/.test(group));
  if (!validGroups) return null;

  return Number(`${groups.join('') || '0'}.${decimals || '0'}`);
}

/** Número para o campo: vírgula decimal, sem separador de milhar. */
export function formatDecimalForInput(
  value: number | null | undefined,
  maxDecimals: number,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  return value.toLocaleString('pt-BR', {maximumFractionDigits: maxDecimals, useGrouping: false});
}
