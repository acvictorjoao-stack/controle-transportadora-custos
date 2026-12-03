'use client';

import {FileSpreadsheet} from 'lucide-react';

import {Button} from '@/components/ui/button';
import type {AnalyticsExportPayload} from '@/features/analytics-nav/types';
import {exportAnalyticsExcel} from '@/features/analytics-nav/utils/export-analytics';
import {useToast} from '@/contexts/feedback/toast-context';

/** Planilha de conferência das possíveis duplicidades (etapa 8, M2). */
export function FinancingDuplicatesExportButton({
  payload,
  filenameBase,
}: {
  payload: AnalyticsExportPayload;
  filenameBase: string;
}) {
  const toast = useToast();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => {
        exportAnalyticsExcel(payload, filenameBase).catch(() => {
          toast.error('Não foi possível gerar a planilha de conferência');
        });
      }}
    >
      <FileSpreadsheet className="size-4" />
      Planilha de conferência
    </Button>
  );
}
