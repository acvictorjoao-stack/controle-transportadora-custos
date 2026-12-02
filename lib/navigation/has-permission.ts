import type {Permission} from '@/types/global/navigation';

/**
 * Permissões de navegação agrupadas por alias para módulos ainda sem código dedicado.
 */
export const PERMISSION_ALIASES: Record<string, string[]> = {
  'dashboard:read': [
    'companies:read',
    'branches:read',
    'vehicles:read',
    'drivers:read',
    'routes:read',
    'trips:read',
    'fuel:read',
    'maintenance:read',
    'tires:read',
    // Financeiro sees Dashboard group for DRE / rentabilidade items
    'financeiro:read',
  ],
  'cadastros:read': [
    'companies:read',
    'branches:read',
    'members:read',
    'roles:read',
    'profiles:read',
    'customers:read',
    'suppliers:read',
    'routes:read',
  ],
  'operacoes:read': [
    'vehicles:read',
    'drivers:read',
    'routes:read',
    'trips:read',
    'fuel:read',
    'maintenance:read',
    'tires:read',
  ],
  'analise:read': [
    'dashboard:read',
    'bi:read',
    'relatorios:read',
    'companies:read',
    'vehicles:read',
    'drivers:read',
    'routes:read',
    'trips:read',
  ],
};

/**
 * Permissões de módulos com habilitação por empresa: além da permissão, a
 * lista do usuário precisa trazer o marcador do módulo, incluído pelo layout
 * só quando a empresa tem o módulo habilitado. Vale também para o curinga '*'
 * (Portal Master). É só apresentação do menu: rotas, RPCs e RLS conferem a
 * habilitação de novo no servidor.
 */
export const MODULE_GATED_PERMISSION_PREFIXES: Readonly<Record<string, string>> = {
  'financiamentos:': 'module:vehicle_financing',
};

function moduleMarkerFor(required: Permission): string | null {
  for (const [prefix, marker] of Object.entries(MODULE_GATED_PERMISSION_PREFIXES)) {
    if (required.startsWith(prefix)) return marker;
  }
  return null;
}

export function hasPermission(
  required: Permission | undefined,
  userPermissions: Permission[],
): boolean {
  if (!required) return true;
  const marker = moduleMarkerFor(required);
  if (marker && !userPermissions.includes(marker)) return false;
  if (userPermissions.includes('*')) return true;
  if (userPermissions.includes(required)) return true;

  const aliases = PERMISSION_ALIASES[required];
  if (aliases) {
    return aliases.some((alias) => userPermissions.includes(alias));
  }

  return false;
}
