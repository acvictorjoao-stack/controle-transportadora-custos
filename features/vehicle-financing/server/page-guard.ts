/**
 * Trava das rotas do módulo (decisão 8): sem sessão → login; empresa sem o
 * módulo habilitado → "módulo não disponível"; sem financiamentos:read →
 * dashboard. A RLS repete a mesma regra em toda leitura.
 */

import {redirect} from 'next/navigation';

import {ROUTES} from '@/constants/routes/paths';

import {type FinancingAccess, getFinancingAccess} from './access';

export type FinancingPageAccess = {kind: 'unavailable'} | {kind: 'ok'; access: FinancingAccess};

export async function requireFinancingPage(): Promise<FinancingPageAccess> {
  const access = await getFinancingAccess();
  if (!access) redirect(ROUTES.login);
  if (!access.moduleEnabled) return {kind: 'unavailable'};
  if (!access.can.read) redirect(ROUTES.dashboard);
  return {kind: 'ok', access};
}
