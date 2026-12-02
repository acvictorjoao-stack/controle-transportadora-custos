'use client';

import Link from 'next/link';
import {usePathname} from 'next/navigation';

import {ROUTES} from '@/constants/routes/paths';
import {cn} from '@/lib/utils';

const ITEMS = [
  {href: ROUTES.financiamentos, label: 'Visão geral', exact: true},
  {href: ROUTES.financiamentosContratos, label: 'Contratos', exact: false},
  {href: ROUTES.financiamentosParcelas, label: 'Parcelas', exact: false},
  {href: ROUTES.financiamentosCustoPorVeiculo, label: 'Custo por veículo', exact: false},
] as const;

/** Navegação entre as telas do módulo; rola na horizontal em telas estreitas. */
export function FinancingSubnav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Financiamentos" className="mb-4 flex gap-1 overflow-x-auto border-b border-border [scrollbar-width:none]">
      {ITEMS.map((item) => {
        const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              '-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors',
              active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
