// Etapa 5: Fluxo de Caixa, aviso de duplicidade da Conciliação, exclusão de
// veículo fail-closed e contrato da migration 116.
import {readFileSync} from 'node:fs';

import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/features/financial/queries', () => ({
  listFinancialEntriesByIds: vi.fn(),
}));

import {CASH_FLOW_SOURCE_MODULES} from '@/features/cash-flow/constants';
import {getCashFlowSummary, listCashFlow} from '@/features/cash-flow/queries/cash-flow';
import {listFinancialEntriesByIds} from '@/features/financial/queries';
import type {FinancialEntry} from '@/features/financial/types';
import {mapDatabaseError} from '@/features/master/companies/utils/database-error';

import {
  FINANCING_CASH_FLOW_SOURCE_MODULE,
  financingCashFlowSource,
  parseFinancingCashFlowLineId,
} from '../model/cash-flow-source';
import {
  FINANCING_DUPLICATES_LIMIT,
  getFinancingDuplicateCandidates,
} from '../queries/financing-duplicate-queries';
import {
  getVehicleDeletionBlock,
  VEHICLE_DELETE_CHECK_FAILED,
  VEHICLE_DELETE_UNVERIFIABLE,
} from '../server/integration';

const listEntriesByIdsMock = vi.mocked(listFinancialEntriesByIds);

const COMPANY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FIN = '11111111-1111-4111-8111-111111111111';
const INST = '22222222-2222-4222-8222-222222222222';
const PAY = '33333333-3333-4333-8333-333333333333';

type Row = Record<string, unknown>;

/** Fake da view: aplica os filtros usados pelas consultas e registra as chamadas. */
function viewFake(allRows: Row[]) {
  const selects: string[] = [];
  const filters: Array<[string, string, unknown]> = [];
  function builder() {
    let rows = [...allRows];
    const api: Record<string, unknown> = {};
    api.select = vi.fn((columns: string) => {
      selects.push(columns);
      return api;
    });
    api.eq = vi.fn((col: string, value: unknown) => {
      filters.push(['eq', col, value]);
      if (col !== 'company_id') rows = rows.filter((r) => r[col] === value);
      return api;
    });
    api.is = vi.fn((col: string, value: unknown) => {
      rows = rows.filter((r) => (r[col] ?? null) === value);
      return api;
    });
    api.in = vi.fn((col: string, values: unknown[]) => {
      filters.push(['in', col, values]);
      rows = rows.filter((r) => values.includes(r[col]));
      return api;
    });
    api.gte = vi.fn(() => api);
    api.lte = vi.fn(() => api);
    api.or = vi.fn(() => api);
    api.order = vi.fn(() => api);
    api.range = vi.fn(async (from: number, to: number) => ({
      data: rows.slice(from, to + 1),
      error: null,
      count: rows.length,
    }));
    return api;
  }
  return {selects, filters, supabase: {from: vi.fn(() => builder())}};
}

const apOpen = {
  line_id: 'ap-1',
  financial_entry_id: 'ap-1',
  company_id: COMPANY,
  entry_type: 'expense',
  line_status: 'pending',
  source_module: 'accounts_payable',
  movement_date: '2026-03-15',
  line_amount: 400,
  deleted_at: null,
};
const arPaid = {
  line_id: 'ar-1',
  financial_entry_id: 'ar-1',
  company_id: COMPANY,
  entry_type: 'revenue',
  line_status: 'paid',
  source_module: 'accounts_receivable',
  movement_date: '2026-03-10',
  line_amount: 5000,
  deleted_at: null,
};
const vfPaid = {
  line_id: `vf:${FIN}:${INST}:payment:${PAY}`,
  financial_entry_id: null,
  company_id: COMPANY,
  entry_type: 'expense',
  line_status: 'paid',
  source_module: FINANCING_CASH_FLOW_SOURCE_MODULE,
  movement_date: '2026-03-12',
  line_amount: 1010,
  description: 'Contrato Volvo · parcela 1/36',
  supplier: 'Banco X',
  client: null,
  due_date: '2026-03-10',
  deleted_at: null,
};
const vfOpen = {
  ...vfPaid,
  line_id: `vf:${FIN}:${INST}:open`,
  line_status: 'overdue',
  line_amount: 1000,
  movement_date: '2026-03-10',
};

function fakeEntry(id: string, sourceModule: string, entryType: 'expense' | 'revenue'): FinancialEntry {
  return {
    id,
    companyId: COMPANY,
    sourceModule,
    entryType,
    entryStatus: 'pending',
    description: id,
    supplier: null,
    client: null,
    customerName: null,
    currency: 'BRL',
    metadata: {},
  } as unknown as FinancialEntry;
}

describe('Fluxo de Caixa sem a origem do financiamento (empresas atuais)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('a lista de origens padrão não inclui o financiamento (Dashboard e conciliação não mudam)', () => {
    expect(CASH_FLOW_SOURCE_MODULES as readonly string[]).not.toContain(FINANCING_CASH_FLOW_SOURCE_MODULE);
  });

  it('consulta, filtro e totais idênticos aos de antes: linhas do financiamento ficam fora', async () => {
    const fake = viewFake([apOpen, arPaid, vfPaid, vfOpen]);
    const summary = await getCashFlowSummary(fake.supabase as never, COMPANY);
    expect(summary).toEqual({
      entradasRecebidas: 5000,
      saidasPagas: 0,
      saldoAtual: 5000,
      aReceber: 0,
      aPagar: 400,
      saldoProjetado: 4600,
    });
    expect(fake.selects).toEqual([
      'line_id, financial_entry_id, entry_type, line_status, source_module, movement_date, line_amount',
    ]);
    expect(fake.filters).toContainEqual(['in', 'source_module', [...CASH_FLOW_SOURCE_MODULES]]);
  });

  it('filtro "Pagamento" continua só Contas a Pagar (eq), sem origem externa', async () => {
    listEntriesByIdsMock.mockResolvedValue([fakeEntry('ap-1', 'accounts_payable', 'expense')]);
    const fake = viewFake([apOpen, arPaid, vfPaid, vfOpen]);
    const result = await listCashFlow(fake.supabase as never, {
      companyId: COMPANY,
      filters: {cashFlowType: 'pagamento'},
    });
    expect(fake.filters).toContainEqual(['eq', 'source_module', 'accounts_payable']);
    expect(result.items.map((i) => i.lineId)).toEqual(['ap-1']);
  });
});

describe('Fluxo de Caixa com a origem do financiamento (módulo habilitado + financiamentos:read)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('saídas pagas e a pagar incluem pagamentos e parcelas em aberto do financiamento', async () => {
    const fake = viewFake([apOpen, arPaid, vfPaid, vfOpen]);
    const summary = await getCashFlowSummary(fake.supabase as never, COMPANY, {
      externalSources: [financingCashFlowSource],
    });
    expect(summary).toEqual({
      entradasRecebidas: 5000,
      saidasPagas: 1010,
      saldoAtual: 3990,
      aReceber: 0,
      aPagar: 1400,
      saldoProjetado: 2590,
    });
    expect(fake.filters).toContainEqual([
      'in',
      'source_module',
      [...CASH_FLOW_SOURCE_MODULES, FINANCING_CASH_FLOW_SOURCE_MODULE],
    ]);
  });

  it('estorno (valor negativo) devolve a saída', async () => {
    const reversal = {...vfPaid, line_id: `vf:${FIN}:${INST}:payment:${INST}`, line_amount: -1010};
    const fake = viewFake([vfPaid, reversal]);
    const summary = await getCashFlowSummary(fake.supabase as never, COMPANY, {
      externalSources: [financingCashFlowSource],
    });
    expect(summary.saidasPagas).toBe(0);
  });

  it('lista: linha do financiamento sem lançamento, origem "Financiamento", link do contrato e saldo contínuo', async () => {
    listEntriesByIdsMock.mockResolvedValue([
      fakeEntry('ap-1', 'accounts_payable', 'expense'),
      fakeEntry('ar-1', 'accounts_receivable', 'revenue'),
    ]);
    const fake = viewFake([apOpen, vfPaid, arPaid, vfOpen]);
    const result = await listCashFlow(fake.supabase as never, {
      companyId: COMPANY,
      externalSources: [financingCashFlowSource],
    });

    expect(listEntriesByIdsMock.mock.calls[0]?.[2]).toEqual(['ap-1', 'ar-1']);
    expect(result.total).toBe(4);
    expect(result.items).toHaveLength(4);
    const vf = result.items.find((i) => i.lineId === vfPaid.line_id)!;
    expect(vf.externalOrigin).toEqual({
      label: 'Financiamento',
      href: `/financeiro/financiamentos/contratos/${FIN}`,
    });
    expect(vf.cashFlowType).toBe('pagamento');
    expect(vf.saida).toBe(1010);
    expect(vf.entrada).toBeNull();
    expect(vf.personName).toBe('Banco X');
    expect(vf.description).toBe('Contrato Volvo · parcela 1/36');
    expect(vf.entryStatus).toBe('paid');

    // Saldo corrido: cada linha parte do saldo da anterior menos o próprio valor.
    for (let k = 1; k < result.items.length; k++) {
      const prev = result.items[k - 1]!;
      expect(result.items[k]!.runningBalance).toBeCloseTo(prev.runningBalance - prev.signedAmount, 6);
    }
    expect(result.items[0]!.runningBalance).toBeCloseTo(5000 - 400 - 1010 - 1000, 6);
    expect(fake.selects[0]).toContain('description, supplier, client, due_date');
  });

  it('filtro "Pagamento" inclui o financiamento; "Recebimento" não', async () => {
    listEntriesByIdsMock.mockResolvedValue([fakeEntry('ap-1', 'accounts_payable', 'expense')]);
    let fake = viewFake([apOpen, arPaid, vfPaid, vfOpen]);
    const pay = await listCashFlow(fake.supabase as never, {
      companyId: COMPANY,
      filters: {cashFlowType: 'pagamento'},
      externalSources: [financingCashFlowSource],
    });
    expect(fake.filters).toContainEqual(['in', 'source_module', ['accounts_payable', FINANCING_CASH_FLOW_SOURCE_MODULE]]);
    expect(pay.items.map((i) => i.lineId).sort()).toEqual(['ap-1', vfOpen.line_id, vfPaid.line_id].sort());

    listEntriesByIdsMock.mockResolvedValue([fakeEntry('ar-1', 'accounts_receivable', 'revenue')]);
    fake = viewFake([apOpen, arPaid, vfPaid, vfOpen]);
    const rec = await listCashFlow(fake.supabase as never, {
      companyId: COMPANY,
      filters: {cashFlowType: 'recebimento'},
      externalSources: [financingCashFlowSource],
    });
    expect(fake.filters).toContainEqual(['eq', 'source_module', 'accounts_receivable']);
    expect(rec.items.map((i) => i.lineId)).toEqual(['ar-1']);
  });

  it('line_id do financiamento: contrato e parcela; formato inválido não vira link', () => {
    expect(parseFinancingCashFlowLineId(`vf:${FIN}:${INST}:open`)).toEqual({financingId: FIN, installmentId: INST});
    expect(parseFinancingCashFlowLineId(`vf:${FIN}:${INST}:payment:${PAY}`)).toEqual({
      financingId: FIN,
      installmentId: INST,
    });
    expect(parseFinancingCashFlowLineId('ap-1')).toBeNull();
    expect(parseFinancingCashFlowLineId(`vf:${FIN}:${INST}:open:extra`)).toBeNull();
    expect(financingCashFlowSource.hrefForLine('vf:x:y:open')).toBeNull();
  });
});

describe('Conciliação: possíveis parcelas lançadas em Contas a Pagar', () => {
  function rpcFake(result: {data?: unknown; error?: {message: string; code?: string} | null}) {
    const calls: Array<[string, unknown]> = [];
    return {
      calls,
      client: {
        rpc: async (name: string, args: unknown) => {
          calls.push([name, args]);
          return {data: result.data ?? null, error: result.error ?? null};
        },
      } as never,
    };
  }

  it('chama a função da 116 com empresa, período e limite; mapeia os valores', async () => {
    const fake = rpcFake({
      data: [
        {
          financial_entry_id: 'e1',
          entry_description: 'Parcela manual',
          entry_amount: '1000.00',
          entry_due_date: '2026-03-15',
          entry_status: 'pending',
          vehicle_id: 'v1',
          vehicle_plate: 'ABC1D23',
          financing_id: FIN,
          financing_title: 'Contrato Volvo',
          installment_id: INST,
          installment_number: 3,
          installment_count: 36,
          installment_due_date: '2026-03-10',
          installment_total: '1000.00',
        },
      ],
    });
    const result = await getFinancingDuplicateCandidates(fake.client, COMPANY, {dateFrom: '2026-03-01'});
    expect(fake.calls).toEqual([
      [
        'vehicle_financing_duplicate_candidates',
        {p_company_id: COMPANY, p_from: '2026-03-01', p_to: null, p_limit: FINANCING_DUPLICATES_LIMIT},
      ],
    ]);
    expect(result.truncated).toBe(false);
    expect(result.candidates[0]).toMatchObject({
      financialEntryId: 'e1',
      entryAmount: 1000,
      installmentTotal: 1000,
      installmentNumber: 3,
      installmentCount: 36,
      vehiclePlate: 'ABC1D23',
    });
  });

  it('erro da função vira mensagem genérica (sem detalhes do banco)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fake = rpcFake({error: {message: 'permission denied', code: '42501'}});
    await expect(getFinancingDuplicateCandidates(fake.client, COMPANY, {})).rejects.toThrow(
      'Não foi possível conferir as possíveis duplicidades de financiamento.',
    );
    spy.mockRestore();
  });
});

describe('exclusão de veículo: fail-closed', () => {
  function fake(o: {
    enabled?: unknown;
    enabledError?: boolean;
    enabledThrows?: boolean;
    canRead?: unknown;
    canReadError?: boolean;
    linksError?: boolean;
    links?: {financing_id: string; end_date: string | null}[];
  }) {
    const calls: string[] = [];
    const client = {
      rpc: async (name: string) => {
        calls.push(`rpc:${name}`);
        if (name === 'company_module_enabled') {
          if (o.enabledThrows) throw new Error('rede');
          return o.enabledError ? {data: null, error: {message: 'timeout'}} : {data: o.enabled, error: null};
        }
        if (name === 'vehicle_financing_allowed') {
          return o.canReadError ? {data: null, error: {message: 'x'}} : {data: o.canRead, error: null};
        }
        return {data: null, error: {message: 'x'}};
      },
      from: (table: string) => {
        calls.push(`from:${table}`);
        const builder: Record<string, unknown> = {};
        for (const op of ['select', 'eq', 'is', 'in']) builder[op] = () => builder;
        builder.then = (resolve: (v: unknown) => unknown) =>
          Promise.resolve(
            o.linksError ? {data: null, error: {message: 'x'}} : {data: o.links ?? [], error: null},
          ).then(resolve);
        return builder;
      },
    };
    return {client: client as never, calls};
  }

  it('falha na consulta "módulo habilitado?" (erro ou exceção): bloqueia', async () => {
    expect(await getVehicleDeletionBlock(fake({enabledError: true}).client, COMPANY, 'v', '2026-12-02')).toBe(
      VEHICLE_DELETE_CHECK_FAILED,
    );
    expect(await getVehicleDeletionBlock(fake({enabledThrows: true}).client, COMPANY, 'v', '2026-12-02')).toBe(
      VEHICLE_DELETE_CHECK_FAILED,
    );
  });

  it('módulo desligado (resposta válida): libera sem ler tabelas do módulo', async () => {
    const f = fake({enabled: false});
    expect(await getVehicleDeletionBlock(f.client, COMPANY, 'v', '2026-12-02')).toBeNull();
    expect(f.calls).toEqual(['rpc:company_module_enabled']);
  });

  it('resposta inesperada (não booleana) não habilita: libera; o banco ainda barra', async () => {
    expect(await getVehicleDeletionBlock(fake({enabled: null}).client, COMPANY, 'v', '2026-12-02')).toBeNull();
  });

  it('habilitado: falha na permissão ou na leitura dos vínculos bloqueia; sem permissão bloqueia', async () => {
    expect(
      await getVehicleDeletionBlock(fake({enabled: true, canReadError: true}).client, COMPANY, 'v', '2026-12-02'),
    ).toBe(VEHICLE_DELETE_CHECK_FAILED);
    expect(await getVehicleDeletionBlock(fake({enabled: true, canRead: false}).client, COMPANY, 'v', '2026-12-02')).toBe(
      VEHICLE_DELETE_UNVERIFIABLE,
    );
    expect(
      await getVehicleDeletionBlock(
        fake({enabled: true, canRead: true, linksError: true}).client,
        COMPANY,
        'v',
        '2026-12-02',
      ),
    ).toBe(VEHICLE_DELETE_CHECK_FAILED);
    expect(
      await getVehicleDeletionBlock(fake({enabled: true, canRead: true, links: []}).client, COMPANY, 'v', '2026-12-02'),
    ).toBeNull();
  });

  it('a mensagem do banco (migration 116) chega ao usuário', () => {
    const message =
      'Este veículo está vinculado a contrato de financiamento ativo. Troque o veículo do contrato ou encerre o contrato antes de excluir.';
    expect(mapDatabaseError({code: '23503', message})).toBe(message);
    expect(mapDatabaseError({code: '23503', message: 'outra FK'})).toBe('Não foi possível concluir a operação.');
  });
});

describe('migration 116: contrato', () => {
  const lf = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  const m116 = lf('supabase/migrations/116_vehicle_financing_cash_flow_protections.sql');
  const m104 = lf('supabase/migrations/104_hml_destructive_rpc_hardening.sql');
  const m108 = lf('supabase/migrations/108_cash_flow_movements.sql');
  const rollback = lf('database/rollback/financiamentos-116.sql');

  function resetFunction(sql: string): string {
    const start = sql.indexOf('create or replace function public.hml_reset_company_business_data(');
    const end = sql.indexOf('-- Sem GRANT EXECUTE.', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    return sql.slice(start, end);
  }

  it('reset: o corpo da 104 está inteiro, na ordem; só entram blocos "financiamentos (116)"', () => {
    const before = resetFunction(m104).split('\n');
    const after = resetFunction(m116).split('\n');
    const inserted: string[][] = [];
    let k = 0;
    let current: string[] = [];
    for (const line of after) {
      if (k < before.length && line === before[k]) {
        if (current.some((l) => l.trim() !== '')) inserted.push(current);
        current = [];
        k++;
      } else {
        current.push(line);
      }
    }
    if (current.some((l) => l.trim() !== '')) inserted.push(current);
    expect(k).toBe(before.length);
    expect(inserted).toHaveLength(5);
    for (const block of inserted) {
      expect(block.find((l) => l.trim() !== '')).toMatch(/-- .*financiamentos \(116\)/);
      for (const line of block) {
        expect(line).not.toMatch(/\b(drop|truncate|alter|grant|disable)\b/i);
      }
    }
  });

  it('reset: apaga as cinco tabelas do módulo e confere resíduos; habilitação preservada', () => {
    const body = resetFunction(m116);
    for (const table of [
      'vehicle_financing_history',
      'vehicle_financing_payments',
      'vehicle_financing_installments',
      'vehicle_financing_vehicles',
      'vehicle_financings',
    ]) {
      expect(body).toMatch(new RegExp(`delete from public\\.${table}\\b`));
      expect(body).toMatch(new RegExp(`from public\\.${table} where company_id = c_expected_company;\\n\\s+if v_count > 0`));
    }
    expect(body).not.toMatch(/delete from public\.company_enabled_modules/);
    // DELETE do módulo antes de vehicles e suppliers.
    expect(body.indexOf('delete from public.vehicle_financings')).toBeLessThan(
      body.indexOf('delete from public.vehicles'),
    );
    expect(body.indexOf('delete from public.vehicle_financings')).toBeLessThan(
      body.indexOf('delete from public.suppliers'),
    );
  });

  it('view: os três braços da 108 sem mudança, mais os do financiamento; grants iguais', () => {
    const arms108 = m108.slice(m108.indexOf('with moved as ('), m108.indexOf('comment on view')).trim();
    const withoutLastSemicolon = arms108.replace(/;\s*$/, '');
    expect(m116).toContain(withoutLastSemicolon);
    expect(m116).toContain("'vehicle_financing'::text");
    expect(m116).toContain('revoke all on table public.financial_cash_flow_lines\n  from public, anon, authenticated, service_role;');
    expect(m116).toContain('grant select on public.financial_cash_flow_lines to authenticated;');
    expect(rollback).toContain(arms108);
  });

  it('pagamentos: DELETE só com as GUCs do reset e só na empresa HML; UPDATE nunca', () => {
    const fn = m116.slice(
      m116.indexOf('create or replace function public.vehicle_financing_payments_append_only()'),
      m116.indexOf('-- 4. Fluxo de Caixa'),
    );
    expect(fn).toContain("tg_op = 'DELETE'");
    expect(fn).toContain('public.request_is_hml_company_reset()');
    expect(fn).toContain("old.company_id = '451a7940-a56b-425f-ae5f-e493d536591f'::uuid");
  });

  it('exclusão lógica: gatilho SECURITY DEFINER só em deleted_at nulo → preenchido; vínculo trava o veículo', () => {
    expect(m116).toMatch(
      /create trigger vehicles_guard_financing_soft_delete\n\s+before update of deleted_at on public\.vehicles\n\s+for each row\n\s+when \(old\.deleted_at is null and new\.deleted_at is not null\)/,
    );
    const guard = m116.slice(
      m116.indexOf('create or replace function public.vehicle_financing_guard_vehicle_soft_delete()'),
      m116.indexOf('create trigger vehicles_guard_financing_soft_delete'),
    );
    expect(guard).toContain('security definer');
    const check = m116.slice(
      m116.indexOf('create or replace function public.vehicle_financing_check_parent_company()'),
      m116.indexOf('-- 3. Pagamentos'),
    );
    expect(check).toMatch(/and v\.deleted_at is null\n\s+for share;/);
  });

  it('reversão volta a 104 do reset e remove os objetos novos', () => {
    expect(rollback).toContain(resetFunction(m104));
    expect(rollback).toContain('drop trigger vehicles_guard_financing_soft_delete on public.vehicles;');
    expect(rollback).toContain('drop function public.vehicle_financing_duplicate_candidates(uuid, date, date, integer);');
  });
});

describe('encaixes opcionais nas telas existentes', () => {
  const lf = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

  it('Conciliação: supplement opcional (padrão null), fora do resumo e do CSV', () => {
    const page = lf('features/financial-reconciliation/components/reconciliation-page.tsx');
    expect(page).toContain('supplement = null');
    expect(page).toContain('{supplement}');
    expect(page).toMatch(/downloadCsv\(data\.findings\)/);
  });

  it('Fluxo de Caixa: origem externa só por parâmetro; sem ela, colunas e filtros de sempre', () => {
    const queries = lf('features/cash-flow/queries/cash-flow.ts');
    expect(queries).toContain('externalSources.length ? EXTERNAL_LINE_COLUMNS : LINE_COLUMNS');
    expect(queries).toContain('financialFilters.sourceModule = extra.length ? undefined : base;');
  });

  it('páginas montam o financiamento só com financiamentos:read (Dashboard financeiro desde a etapa 8, M1)', () => {
    const cashFlowPage = lf('app/(dashboard)/financeiro/fluxo-de-caixa/page.tsx');
    expect(cashFlowPage).toMatch(/financing\.canRead\s*\?\s*\[financingCashFlowSource\]\s*:\s*\[\]/);
    const reconciliationPage = lf('app/(dashboard)/financeiro/conciliacao/page.tsx');
    expect(reconciliationPage).toMatch(/if \(!context\.canRead\) return null;/);
    // Etapa 8 (M1): o Dashboard financeiro recebe a mesma origem, na mesma condição.
    const dashboardPage = lf('app/(dashboard)/financeiro/dashboard/page.tsx');
    expect(dashboardPage).toMatch(/financing\.canRead\s*\?\s*\{externalSources: \[financingCashFlowSource\]\}/);
  });
});
