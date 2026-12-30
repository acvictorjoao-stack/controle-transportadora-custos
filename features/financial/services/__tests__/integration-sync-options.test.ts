import {afterEach, describe, expect, it, vi} from 'vitest';

const hooks = vi.hoisted(() => ({
  onFuelRecordUpdated: vi.fn(),
  onTireCostUpdated: vi.fn(),
  onMaintenanceRecordCreated: vi.fn(),
}));
vi.mock('../integration-events', () => hooks);
vi.mock('@/lib/logging/error-logger', () => ({logError: vi.fn()}));

const {updateTire} = await import('@/features/tires/queries/tires');
const {updateMaintenancePart} = await import('@/features/maintenance/queries/maintenance-records');

/** Banco de mentira: toda consulta devolve a mesma linha. */
function sessionClient() {
  const row = {id: 'row-1', company_id: 'company-1', maintenance_record_id: 'm-1', metadata: {}};
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'is', 'update', 'insert', 'order', 'limit']) {
    chain[method] = () => chain;
  }
  chain.single = async () => ({data: row, error: null});
  chain.maybeSingle = async () => ({data: row, error: null});
  return {from: () => chain} as never;
}

const server = {name: 'server'} as never;

afterEach(() => {
  vi.restoreAllMocks();
  for (const hook of Object.values(hooks)) hook.mockReset();
});

describe('cliente e aviso da sincronização', () => {
  it('pneu: usa o cliente do servidor e avisa a falha sem desfazer o cadastro', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    hooks.onTireCostUpdated.mockRejectedValue(new Error('sem permissão'));
    const onFailure = vi.fn();

    const tire = await updateTire(sessionClient(), 'company-1', 'row-1', {} as never, 'profile-1', {
      client: server,
      onFailure,
    });

    expect(tire.id).toBe('row-1');
    expect(hooks.onTireCostUpdated.mock.calls[0][0]).toBe(server);
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('sem opções, continua no cliente da sessão', async () => {
    const session = sessionClient();
    await updateTire(session, 'company-1', 'row-1', {} as never, 'profile-1');
    expect(hooks.onTireCostUpdated.mock.calls[0][0]).toBe(session);
  });

  it('peça da manutenção: o custo recalculado também usa o cliente do servidor', async () => {
    await updateMaintenancePart(
      sessionClient(),
      'company-1',
      'row-1',
      {quantity: 1, unitPrice: 10} as never,
      'profile-1',
      {client: server},
    );
    expect(hooks.onMaintenanceRecordCreated.mock.calls[0][0]).toBe(server);
  });
});
