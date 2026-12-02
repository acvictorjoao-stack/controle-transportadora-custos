import {Landmark} from 'lucide-react';

import {Alert, AlertDescription} from '@/components/ui/alert';

/** Nota da rentabilidade por viagem quando as colunas de financiamento aparecem. */
export function TripFinancingNote({failed = false}: {failed?: boolean}) {
  if (failed) {
    return (
      <Alert variant="warning" className="mb-6">
        <Landmark />
        <AlertDescription>
          Não foi possível carregar o custo dos financiamentos. Os valores das demais colunas não foram afetados.
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert className="mb-6">
      <Landmark />
      <AlertDescription>
        Financiamentos: as duas últimas colunas são novas e ficam ao lado das atuais. O custo financeiro (juros e encargos) de
        cada mês é rateado às viagens concluídas naquele mês, pelo km. O não rateado (veículo sem km no mês) fica no veículo e
        não aparece em nenhuma viagem. Os demais valores desta tela não mudam.
      </AlertDescription>
    </Alert>
  );
}
