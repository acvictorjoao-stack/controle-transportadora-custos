import {describe, expect, it} from 'vitest';

import type {FinancialEntry} from '@/features/financial/types';

import type {CashFlowExternalSource, CashFlowLine} from '../../types';
import {
  getCashFlowAmount,
  getCashFlowLineColumns,
  getCashFlowSignedLineAmount,
  isReceiptReversalLine,
  mapCashFlowLine,
  mapExternalCashFlowLine,
} from '../cash-flow-mappers';

const entry = {
  id: 'title-1',
  sourceModule: 'accounts_receivable',
  entryType: 'revenue',
  entryStatus: 'pending',
  amount: 8500,
  adjustmentTotal: 0,
  paidAmount: 5000,
  client: 'Cliente',
} as FinancialEntry;

describe('mapCashFlowLine', () => {
  it('recebimento entra pelo valor da linha, não pelo valor do título', () => {
    const line = mapCashFlowLine(
      entry,
      {lineId: 'm1', status: 'paid', movementDate: '2026-11-05', amount: 5000},
      5000,
    );

    expect(line.entrada).toBe(5000);
    expect(line.saida).toBeNull();
    expect(line.movementDate).toBe('2026-11-05');
    expect(line.entryStatus).toBe('paid');
    expect(line.id).toBe('title-1');
    expect(line.lineId).toBe('m1');
  });

  it('estorno de recebimento reduz o caixa e fica na coluna Entrada, negativo', () => {
    const line = mapCashFlowLine(
      entry,
      {lineId: 'm2', status: 'paid', movementDate: '2026-11-06', amount: -5000},
      0,
    );

    expect(line.entrada).toBe(-5000);
    expect(line.saida).toBeNull();
    expect(line.signedAmount).toBe(-5000);
    expect(line.isReceiptReversal).toBe(true);
    expect(line.cashFlowType).toBe('recebimento');
  });

  it('pagamento sai do caixa', () => {
    const line = mapCashFlowLine(
      {...entry, sourceModule: 'accounts_payable', entryType: 'expense'},
      {lineId: 'p1', status: 'paid', movementDate: '2026-11-06', amount: 300},
      -300,
    );

    expect(line.saida).toBe(300);
    expect(line.entrada).toBeNull();
    expect(line.signedAmount).toBe(-300);
    expect(line.isReceiptReversal).toBe(false);
  });
});

/**
 * Reproduz o laço de `listCashFlowLines`: linhas da mais recente para a mais
 * antiga, saldo inicial = soma de tudo, e cada linha desconta o próprio valor.
 */
function mapSequence(
  lines: Array<{lineId: string; status: 'paid' | 'pending'; movementDate: string; amount: number}>,
): CashFlowLine[] {
  const newestFirst = [...lines].reverse();
  let runningBalance = newestFirst.reduce(
    (sum, line) => sum + getCashFlowSignedLineAmount('recebimento', line.amount),
    0,
  );
  return newestFirst.map((line) => {
    const mapped = mapCashFlowLine(entry, line, runningBalance);
    runningBalance -= mapped.signedAmount;
    return mapped;
  });
}

function totals(lines: CashFlowLine[]) {
  return {
    entradas: lines.reduce((sum, line) => sum + (line.entrada ?? 0), 0),
    saidas: lines.reduce((sum, line) => sum + (line.saida ?? 0), 0),
    liquido: lines.reduce((sum, line) => sum + line.signedAmount, 0),
  };
}

describe('Fluxo de Caixa — recebimento e estorno de recebimento', () => {
  it('recebimento normal: Entrada positiva, rótulo Recebimento, saldo igual ao valor', () => {
    const [receipt] = mapSequence([
      {lineId: 'r1', status: 'paid', movementDate: '2026-11-05', amount: 5000},
    ]);

    expect(receipt).toMatchObject({
      cashFlowType: 'recebimento',
      isReceiptReversal: false,
      entrada: 5000,
      saida: null,
      signedAmount: 5000,
      runningBalance: 5000,
    });
  });

  it('estorno parcial: estorno em Entrada (-2.000), saldo final 3.000', () => {
    const [reversal, receipt] = mapSequence([
      {lineId: 'r1', status: 'paid', movementDate: '2026-11-05', amount: 5000},
      {lineId: 'e1', status: 'paid', movementDate: '2026-11-06', amount: -2000},
    ]);

    expect(receipt).toMatchObject({isReceiptReversal: false, entrada: 5000, saida: null, runningBalance: 5000});
    expect(reversal).toMatchObject({
      cashFlowType: 'recebimento',
      isReceiptReversal: true,
      entrada: -2000,
      saida: null,
      signedAmount: -2000,
      runningBalance: 3000,
    });
    expect(totals([reversal!, receipt!])).toEqual({entradas: 3000, saidas: 0, liquido: 3000});
  });

  it('estorno total: estorno em Entrada (-5.000), saldo final zero, nada em Saída', () => {
    const [reversal, receipt] = mapSequence([
      {lineId: 'r1', status: 'paid', movementDate: '2026-11-05', amount: 5000},
      {lineId: 'e1', status: 'paid', movementDate: '2026-11-06', amount: -5000},
    ]);

    expect(receipt).toMatchObject({isReceiptReversal: false, entrada: 5000, runningBalance: 5000});
    expect(reversal).toMatchObject({
      isReceiptReversal: true,
      entrada: -5000,
      saida: null,
      signedAmount: -5000,
      runningBalance: 0,
    });
    expect(totals([reversal!, receipt!])).toEqual({entradas: 0, saidas: 0, liquido: 0});
  });

  it('o valor com sinal (que alimenta saldo e resumo) é o mesmo de antes da correção', () => {
    for (const amount of [5000, -2000, -5000]) {
      const columns = getCashFlowLineColumns('recebimento', 'paid', amount);
      expect(columns.signedAmount).toBe(getCashFlowSignedLineAmount('recebimento', amount));
    }
  });
});

describe('getCashFlowLineColumns / isReceiptReversalLine', () => {
  it('só recebimento baixado com valor negativo é estorno', () => {
    expect(isReceiptReversalLine('recebimento', 'paid', -1)).toBe(true);
    expect(isReceiptReversalLine('recebimento', 'paid', 1)).toBe(false);
    expect(isReceiptReversalLine('recebimento', 'pending', -1)).toBe(false);
    expect(isReceiptReversalLine('pagamento', 'paid', -1)).toBe(false);
    expect(isReceiptReversalLine(null, 'paid', -1)).toBe(false);
  });

  it('pagamento negativo (estorno de pagamento) continua como antes: devolve a saída', () => {
    expect(getCashFlowLineColumns('pagamento', 'paid', -1010)).toEqual({
      entrada: 1010,
      saida: null,
      signedAmount: 1010,
      isReceiptReversal: false,
    });
    expect(getCashFlowLineColumns('pagamento', 'paid', 300)).toEqual({
      entrada: null,
      saida: 300,
      signedAmount: -300,
      isReceiptReversal: false,
    });
  });

  it('recebimento em aberto continua em Entrada, sem rótulo de estorno', () => {
    expect(getCashFlowLineColumns('recebimento', 'pending', 3500)).toEqual({
      entrada: 3500,
      saida: null,
      signedAmount: 3500,
      isReceiptReversal: false,
    });
  });
});

describe('mapExternalCashFlowLine', () => {
  const source: CashFlowExternalSource = {
    sourceModule: 'vehicle_financing',
    cashFlowType: 'pagamento',
    originLabel: 'Financiamento',
    hrefForLine: (lineId) => `/x/${lineId}`,
  };
  const row = {
    lineId: 'vf:1',
    companyId: 'c1',
    status: 'paid' as const,
    movementDate: '2026-11-06',
    amount: 1010,
    description: 'Parcela',
    supplier: 'Banco',
    client: null,
    dueDate: null,
  };

  it('pagamento externo e seu estorno não são marcados como estorno de recebimento', () => {
    const payment = mapExternalCashFlowLine(row, source, 0);
    const reversal = mapExternalCashFlowLine({...row, amount: -1010}, source, 0);

    expect(payment).toMatchObject({saida: 1010, entrada: null, isReceiptReversal: false});
    expect(reversal).toMatchObject({entrada: 1010, saida: null, isReceiptReversal: false});
  });
});

describe('getCashFlowAmount', () => {
  it('título aberto mostra o saldo', () => {
    expect(getCashFlowAmount(entry)).toBe(3500);
  });

  it('título quitado mostra o recebido', () => {
    expect(getCashFlowAmount({...entry, entryStatus: 'paid', paidAmount: 8500})).toBe(8500);
  });
});
