import * as React from 'react';

import {cn} from '@/lib/utils';

export interface ScrollableAreaProps extends React.HTMLAttributes<HTMLDivElement> {}

/**
 * Área de rolagem única do conteúdo das telas.
 *
 * `relative` faz desta área o bloco de contenção dos elementos com
 * `position: absolute` sem ancestral posicionado (ex.: textos `sr-only`).
 * Sem isso eles se posicionam em relação ao documento, escapam do
 * `overflow` e esticam a página, criando uma segunda barra de rolagem.
 */
function ScrollableArea({className, children, ...props}: ScrollableAreaProps) {
  return (
    <div
      data-slot="scrollable-area"
      className={cn('relative flex-1 overflow-y-auto overflow-x-hidden', className)}
      {...props}
    >
      {children}
    </div>
  );
}

export {ScrollableArea};
