'use client';

import {Badge} from '@/components/ui/badge';

import {COMPOSITION_SOURCE_LABELS, FINANCING_STATUS_LABELS, INSTALLMENT_STATUS_LABELS} from '../constants';
import type {CompositionSource, FinancingStatus, InstallmentStatus} from '../types';

export function FinancingStatusBadge({status}: {status: FinancingStatus}) {
  const variant = status === 'active' ? 'info' : status === 'settled' ? 'success' : status === 'cancelled' ? 'outline' : 'secondary';
  return <Badge variant={variant}>{FINANCING_STATUS_LABELS[status] ?? status}</Badge>;
}

export function InstallmentStatusBadge({status, isOverdue}: {status: InstallmentStatus; isOverdue?: boolean}) {
  if (isOverdue) return <Badge variant="destructive">Vencida</Badge>;
  const variant =
    status === 'paid' ? 'success' : status === 'partially_paid' ? 'warning' : status === 'cancelled' ? 'outline' : 'secondary';
  return <Badge variant={variant}>{INSTALLMENT_STATUS_LABELS[status] ?? status}</Badge>;
}

export function CompositionBadge({source}: {source: CompositionSource}) {
  return (
    <Badge variant={source === 'unknown' ? 'warning' : 'outline'} className="whitespace-nowrap">
      {COMPOSITION_SOURCE_LABELS[source] ?? source}
    </Badge>
  );
}
