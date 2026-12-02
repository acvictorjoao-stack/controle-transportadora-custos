// Etapa 6: contexto de leitura e trava de exclusão de veículo.
import {describe, expect, it} from 'vitest';

import {getFinancingReadContext, getVehicleDeletionBlock, VEHICLE_DELETE_UNVERIFIABLE} from '../server/integration';

const COMPANY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VEHICLE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

interface FakeOptions {
  enabled: boolean;
  canRead?: boolean;
  links?: {financing_id: string; end_date: string | null}[];
  contracts?: {id: string; title: string; status: string}[];
  rpcThrows?: boolean;
}

function fakeSupabase(o: FakeOptions) {
  const calls: string[] = [];
  const rpc = async (name: string) => {
    calls.push(`rpc:${name}`);
    if (o.rpcThrows) throw new Error('rede');
    if (name === 'company_module_enabled') return {data: o.enabled, error: null};
    if (name === 'vehicle_financing_allowed') return {data: Boolean(o.canRead), error: null};
    return {data: null, error: {message: 'x'}};
  };
  const from = (table: string) => {
    calls.push(`from:${table}`);
    const filters: [string, unknown][] = [];
    const builder: Record<string, unknown> = {};
    for (const op of ['select', 'eq', 'is', 'in']) {
      builder[op] = (...args: unknown[]) => {
        filters.push([op, args]);
        return builder;
      };
    }
    builder.then = (resolve: (v: unknown) => unknown) => {
      if (table === 'vehicle_financing_vehicles') return Promise.resolve({data: o.links ?? [], error: null}).then(resolve);
      const statusFilter = filters.find(([op, args]) => op === 'eq' && (args as unknown[])[0] === 'status');
      const status = statusFilter ? (statusFilter[1] as unknown[])[1] : null;
      const rows = (o.contracts ?? []).filter((c) => !status || c.status === status);
      return Promise.resolve({data: rows, error: null}).then(resolve);
    };
    return builder;
  };
  return {client: {rpc, from} as never, calls};
}

describe('contexto de leitura do módulo nas telas existentes', () => {
  it('desabilitado ou erro: nada é exibido; habilitado: depende de financiamentos:read', async () => {
    expect(await getFinancingReadContext(fakeSupabase({enabled: false}).client, COMPANY)).toEqual({enabled: false, canRead: false});
    expect(await getFinancingReadContext(fakeSupabase({enabled: true, rpcThrows: true}).client, COMPANY)).toEqual({enabled: false, canRead: false});
    expect(await getFinancingReadContext(fakeSupabase({enabled: true, canRead: false}).client, COMPANY)).toEqual({enabled: true, canRead: false});
    expect(await getFinancingReadContext(fakeSupabase({enabled: true, canRead: true}).client, COMPANY)).toEqual({enabled: true, canRead: true});
  });
});

describe('exclusão de veículo com contrato de financiamento', () => {
  it('empresa sem o módulo habilitado: nada muda (não consulta tabelas do módulo)', async () => {
    const fake = fakeSupabase({enabled: false});
    expect(await getVehicleDeletionBlock(fake.client, COMPANY, VEHICLE, '2026-12-02')).toBeNull();
    expect(fake.calls.some((c) => c.startsWith('from:'))).toBe(false);
  });

  it('habilitado mas sem acesso ao módulo: bloqueia com mensagem clara', async () => {
    expect(await getVehicleDeletionBlock(fakeSupabase({enabled: true, canRead: false}).client, COMPANY, VEHICLE, '2026-12-02')).toBe(
      VEHICLE_DELETE_UNVERIFIABLE,
    );
  });

  it('vínculo vigente com contrato ativo: bloqueia citando o contrato', async () => {
    const fake = fakeSupabase({
      enabled: true,
      canRead: true,
      links: [{financing_id: 'f1', end_date: null}],
      contracts: [{id: 'f1', title: 'Volvo FH', status: 'active'}],
    });
    expect(await getVehicleDeletionBlock(fake.client, COMPANY, VEHICLE, '2026-12-02')).toMatch(/"Volvo FH".*Troque o veículo do contrato ou encerre o contrato/);
  });

  it('vínculo encerrado ou contrato não ativo: libera', async () => {
    expect(
      await getVehicleDeletionBlock(
        fakeSupabase({enabled: true, canRead: true, links: [{financing_id: 'f1', end_date: '2026-11-30'}], contracts: [{id: 'f1', title: 'X', status: 'active'}]}).client,
        COMPANY,
        VEHICLE,
        '2026-12-02',
      ),
    ).toBeNull();
    expect(
      await getVehicleDeletionBlock(
        fakeSupabase({enabled: true, canRead: true, links: [{financing_id: 'f1', end_date: null}], contracts: [{id: 'f1', title: 'X', status: 'settled'}]}).client,
        COMPANY,
        VEHICLE,
        '2026-12-02',
      ),
    ).toBeNull();
    expect(await getVehicleDeletionBlock(fakeSupabase({enabled: true, canRead: true, links: []}).client, COMPANY, VEHICLE, '2026-12-02')).toBeNull();
  });
});
