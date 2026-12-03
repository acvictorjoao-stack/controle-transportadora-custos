import {TriangleAlert} from 'lucide-react';
import Link from 'next/link';

import {Alert, AlertDescription} from '@/components/ui/alert';

/**
 * Etapa 8 (M2): aviso no Fluxo de Caixa quando há contas a pagar manuais que
 * parecem parcelas de financiamento. As duas entram no caixa; até a limpeza,
 * a mesma saída pode estar somada duas vezes. Só aparece com candidatos.
 */
export function CashFlowFinancingDuplicatesNotice({
  count,
  truncated,
  href,
}: {
  count: number;
  truncated: boolean;
  href: string;
}) {
  if (count <= 0) return null;
  const amount = truncated ? `${count} ou mais` : String(count);
  const plural = count === 1 && !truncated;
  return (
    <Alert className="mb-4">
      <TriangleAlert className="size-4 text-warning" aria-hidden />
      <AlertDescription>
        {amount} {plural ? 'conta a pagar manual parece' : 'contas a pagar manuais parecem'} parcela de
        financiamento já controlada no módulo. Até a conferência, a mesma saída pode estar somada duas vezes
        neste Fluxo de Caixa.{' '}
        <Link href={href} className="font-medium underline">
          Conferir na Conciliação
        </Link>
      </AlertDescription>
    </Alert>
  );
}
