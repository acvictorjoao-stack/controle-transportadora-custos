import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

import {describe, expect, it} from 'vitest';

import {getPartialPaymentError} from '../../utils/full-payment';
import {markFinancialEntryPaid} from '../financial-entries';

function fakeSupabase(amount: number) {
  const updates: Record<string, unknown>[] = [];
  const row = {id: 'entry-1', company_id: 'company-1', amount, entry_type: 'expense'};
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'is']) chain[method] = () => chain;
  chain.update = (payload: Record<string, unknown>) => (updates.push(payload), chain);
  chain.maybeSingle = async () => ({data: row, error: null});
  chain.single = async () => ({data: {...row, ...updates.at(-1)}, error: null});
  return {client: {from: () => chain} as never, updates};
}

const pay = (client: never, paidAmount?: number) =>
  markFinancialEntryPaid(client, 'company-1', 'entry-1', 'profile-1', {
    paidAt: '2026-12-30T12:00:00.000Z',
    paidAmount,
  });

describe('marcar como pago exige o valor inteiro', () => {
  it('recusa valor menor que o da conta e não grava nada', async () => {
    const {client, updates} = fakeSupabase(1000);
    await expect(pay(client, 400)).rejects.toThrow('Pagamento parcial não é aceito');
    expect(updates).toHaveLength(0);
  });

  it.each([1000, 1025.37])('aceita %s para uma conta de 1000', async (paidAmount) => {
    const {client, updates} = fakeSupabase(1000);
    await pay(client, paidAmount);
    expect(updates[0]).toMatchObject({entry_status: 'paid', paid_amount: paidAmount});
  });

  it('compara em centavos, sem erro de ponto flutuante', () => {
    expect(getPartialPaymentError(0.3, 0.1 + 0.2)).toBeNull();
    expect(getPartialPaymentError(0.1 + 0.2, 0.3)).toBeNull();
    expect(getPartialPaymentError(100, 99.99)).toContain('R$');
    expect(getPartialPaymentError(100, undefined)).toBeNull();
  });

  it('a janela de pagamento avisa antes de enviar', () => {
    const source = readFileSync(
      resolve(
        process.cwd(),
        'features/accounts-payable/components/accounts-payable-pay-modal.tsx',
      ),
      'utf8',
    );
    const guard = source.indexOf('getPartialPaymentError(entry.amount, paidAmount)');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(source.indexOf('await markAccountsPayablePaidAction('));
  });
});
