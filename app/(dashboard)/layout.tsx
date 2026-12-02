import {DashboardLayout} from '@/components/layout/dashboard-layout';
import {NavPermissionsProvider} from '@/contexts/auth/nav-permissions-context';
import {ShellProvider} from '@/contexts/shell/shell-context';
import {getCurrentCompanyProfile} from '@/features/organization/companies/queries';
import {getPlanCatalog} from '@/features/master/plans';
import {VEHICLE_FINANCING_NAV_MODULE_MARKER} from '@/features/vehicle-financing/constants';
import {isFinancingModuleEnabled} from '@/features/vehicle-financing/server/access';
import {
  getServerSupabaseClient,
} from '@/lib/auth/company';
import {getMasterActingCompany} from '@/lib/auth/master-company-context';
import {getCompanyMemberPermissions} from '@/lib/auth/queries/permissions';
import {requireTenantAccess} from '@/lib/auth/tenant-access';
import {mapCompanyToShellTenant} from '@/lib/shell/map-company-tenant';

export default async function DashboardGroupLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await getServerSupabaseClient();
  const membership = await requireTenantAccess(supabase);
  const companyId = membership.companyId;
  const permissions = await getCompanyMemberPermissions(supabase, companyId);
  const masterActing = membership.isMasterActing
    ? await getMasterActingCompany(supabase)
    : null;

  const [company, plans, financingEnabled] = await Promise.all([
    getCurrentCompanyProfile(supabase, companyId),
    getPlanCatalog(supabase),
    isFinancingModuleEnabled(supabase, companyId),
  ]);

  const shellTenant = company ? mapCompanyToShellTenant(company, plans) : null;
  // Marcador de módulo habilitado: sem ele o menu esconde os itens do módulo.
  const navPermissions = financingEnabled
    ? [...permissions, VEHICLE_FINANCING_NAV_MODULE_MARKER]
    : permissions;

  return (
    <NavPermissionsProvider permissions={navPermissions}>
      <ShellProvider tenant={shellTenant}>
        <DashboardLayout masterCompanyName={masterActing?.companyName ?? null}>
          {children}
        </DashboardLayout>
      </ShellProvider>
    </NavPermissionsProvider>
  );
}
