import {beforeEach, describe, expect, it, vi} from 'vitest';

/**
 * O Next.js troca a fase da requisição de `action` para `render` assim que a
 * Server Action devolve o resultado, e `revalidateTag` lança erro na fase
 * `render` ("used revalidateTag during render which is unsupported").
 * Este teste reproduz essa troca de fase e garante que a invalidação dos caches
 * de referência acontece ainda durante a action, nos cinco cadastros.
 */

const COMPANY_ID = '0a000000-0000-4000-8000-00000000000a';
const RECORD_ID = '1a000000-0000-4000-8000-00000000000a';

let phase: 'action' | 'render' = 'action';
const calls: Array<{fn: string; companyId: string; phase: 'action' | 'render'}> = [];

function recorder(fn: string) {
  return vi.fn((companyId: string) => {
    calls.push({fn, companyId, phase});
    if (phase === 'render') {
      throw new Error(`${fn} chamado durante render`);
    }
  });
}

vi.mock('next/cache', () => ({revalidatePath: vi.fn(), revalidateTag: vi.fn()}));
vi.mock('@/lib/cache/reference-data', () => ({
  revalidateBranchesSelect: recorder('revalidateBranchesSelect'),
  revalidateCustomersSelect: recorder('revalidateCustomersSelect'),
  revalidateSuppliersSelect: recorder('revalidateSuppliersSelect'),
  revalidateCostCentersSelect: recorder('revalidateCostCentersSelect'),
  revalidateCompanyProfile: recorder('revalidateCompanyProfile'),
}));
vi.mock('@/lib/auth/company', () => ({
  COMPANY_ACCESS_DENIED: 'Acesso negado.',
  getServerSupabaseClient: vi.fn(async () => ({})),
  getCurrentCompanyId: vi.fn(async () => COMPANY_ID),
  getUserCompanyMembership: vi.fn(async () => ({profileId: 'profile-a'})),
  requireCompanyMembership: vi.fn(async () => undefined),
  assertCompanyPermission: vi.fn(async () => true),
}));
vi.mock('@/features/customers/queries', () => ({softDeleteCustomer: vi.fn(async () => undefined)}));
vi.mock('@/features/suppliers/queries', () => ({softDeleteSupplier: vi.fn(async () => undefined)}));
vi.mock('@/features/organization/branches/queries', () => ({
  softDeleteBranch: vi.fn(async () => undefined),
}));
vi.mock('@/features/cost-centers/queries', () => ({
  softDeleteCostCenter: vi.fn(async () => undefined),
}));
vi.mock('@/features/organization/companies/queries', () => ({
  getCompanyRawSettings: vi.fn(async () => ({})),
  completeOnboarding: vi.fn(async () => ({id: COMPANY_ID})),
}));

const {deleteCustomerAction} = await import('@/features/customers/actions/customer-actions');
const {deleteSupplierAction} = await import('@/features/suppliers/actions/supplier-actions');
const {deleteBranchAction} = await import(
  '@/features/organization/branches/actions/branch-actions'
);
const {deleteCostCenterAction} = await import('@/features/cost-centers/actions/cost-center-actions');
const {completeOnboardingAction} = await import(
  '@/features/organization/companies/actions/company-actions'
);

/** Mesma sequência do Next: executa a action e, no `finally`, passa para `render`. */
async function runLikeNext<T>(action: () => Promise<T>): Promise<T> {
  phase = 'action';
  try {
    return await action();
  } finally {
    phase = 'render';
  }
}

async function settleBackgroundWork() {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('invalidação dos caches de referência nas Server Actions', () => {
  beforeEach(() => {
    calls.length = 0;
    phase = 'action';
  });

  const cases: Array<[string, () => Promise<{success: boolean}>, string]> = [
    ['clientes', () => deleteCustomerAction(RECORD_ID), 'revalidateCustomersSelect'],
    ['fornecedores', () => deleteSupplierAction(RECORD_ID), 'revalidateSuppliersSelect'],
    ['filiais', () => deleteBranchAction(RECORD_ID), 'revalidateBranchesSelect'],
    ['centros de custo', () => deleteCostCenterAction(RECORD_ID), 'revalidateCostCentersSelect'],
    ['empresa', () => completeOnboardingAction(), 'revalidateCompanyProfile'],
  ];

  it.each(cases)('%s: invalida o cache durante a action, nunca no render', async (_, action, fn) => {
    const result = await runLikeNext(action);
    await settleBackgroundWork();

    expect(result.success).toBe(true);
    expect(calls).toEqual([{fn, companyId: COMPANY_ID, phase: 'action'}]);
  });
});
