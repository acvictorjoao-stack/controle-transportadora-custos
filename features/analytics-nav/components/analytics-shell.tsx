'use client';

import type {ReactNode} from 'react';

import {cn} from '@/lib/utils';

import type {
  AnalyticsExportPayload,
  AnalyticsRelatedInsight,
  SharedAnalyticsFilters,
} from '../types';
import {AnalyticsExportToolbar} from './analytics-export-toolbar';
import {AnalyticsRelatedInsights} from './analytics-related-insights';

export interface AnalyticsShellProps {
  filters: SharedAnalyticsFilters;
  basePath: string;
  filenameBase: string;
  exportPayload: AnalyticsExportPayload;
  insights?: AnalyticsRelatedInsight[];
  crossLinks?: Array<{label: string; href: string}>;
  children: ReactNode;
  className?: string;
}

/**
 * Layout padrão das análises: toolbar (export/share/cross-nav) +
 * conteúdo em toda a largura disponível + comparativos.
 *
 * O painel lateral "Relacionados" foi removido: o conteúdo ocupa a largura
 * inteira e a navegação entre análises continua pelo menu lateral e pelos
 * atalhos da toolbar.
 */
function AnalyticsShell({
  filters,
  basePath,
  filenameBase,
  exportPayload,
  insights = [],
  crossLinks = [],
  children,
  className,
}: AnalyticsShellProps) {
  return (
    <div className={cn('flex flex-col gap-6', className)}>
      <AnalyticsExportToolbar
        filters={filters}
        basePath={basePath}
        filenameBase={filenameBase}
        payload={exportPayload}
        crossLinks={crossLinks}
      />

      <div className="flex min-w-0 flex-col gap-6">{children}</div>

      <AnalyticsRelatedInsights insights={insights} />
    </div>
  );
}

export {AnalyticsShell};
