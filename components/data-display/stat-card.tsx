import * as React from 'react';

import {cn} from '@/lib/utils';

/**
 * Grade responsiva para conjuntos de StatCard: quantas colunas couberem, cada
 * card com pelo menos 13.5rem (o suficiente para "-R$ 1.234.567,89" a 20px,
 * sem quebra). As colunas acompanham o espaço real do conteúdo — sidebar
 * e painel "Relacionados" incluídos —, e não a largura da janela.
 */
const STAT_CARD_GRID_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(min(100%,13.5rem),1fr))] gap-3';

export interface StatCardProps extends React.HTMLAttributes<HTMLDivElement> {
  title: string;
  value: React.ReactNode;
  subtitle?: React.ReactNode;
  footer?: React.ReactNode;
  /** Ícone opcional no canto superior direito. */
  icon?: React.ReactNode;
}

function StatCard({
  title,
  value,
  subtitle,
  footer,
  icon,
  className,
  children,
  ...props
}: StatCardProps) {
  return (
    <div
      data-slot="stat-card"
      className={cn(
        // @container: o tamanho do valor acompanha a largura do próprio card.
        '@container min-w-0 rounded-xl border border-border bg-card p-5 shadow-card',
        className,
      )}
      {...props}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 break-words text-sm font-medium text-muted-foreground">
          {title}
        </p>
        {icon && (
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground [&_svg]:size-4">
            {icon}
          </div>
        )}
      </div>
      {/*
        Valor sempre inteiro: a fonte reduz moderadamente em cards estreitos
        (24px → 22 → 20 → 18px), sem reticências nem corte. Cada limite é a
        largura de "-R$ 1.234.567,89" naquele tamanho. `break-words` só age se
        um valor extremo ainda não couber: quebra a linha em vez de esconder
        dígitos.
      */}
      <p
        className="mt-2 break-words font-financial text-lg font-semibold tracking-tight @[10.75rem]:text-xl @[11.75rem]:text-[1.375rem] @[12.75rem]:text-2xl"
        data-financial="true"
      >
        {value}
      </p>
      {subtitle && (
        <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>
      )}
      {children}
      {footer && (
        <div className="mt-4 border-t border-border pt-4">{footer}</div>
      )}
    </div>
  );
}

export {STAT_CARD_GRID_CLASS, StatCard};
