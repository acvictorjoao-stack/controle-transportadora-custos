import {Lock} from 'lucide-react';

import {PageTemplate} from '@/components/layout/page-template';
import {Card, CardContent} from '@/components/ui/card';

/** Resposta das rotas do módulo em empresa não habilitada (decisão 8). */
export function FinancingModuleUnavailable() {
  return (
    <PageTemplate title="Financiamentos" description="Financiamento de veículos">
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
          <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Lock className="size-5" />
          </div>
          <h2 className="text-base font-semibold">Módulo não disponível</h2>
          <p className="max-w-md text-sm text-muted-foreground">
            O módulo de financiamentos não está habilitado para esta empresa. A habilitação é feita pela
            administração da plataforma.
          </p>
        </CardContent>
      </Card>
    </PageTemplate>
  );
}
