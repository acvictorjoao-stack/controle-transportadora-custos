import {describe, expect, it} from 'vitest';

import {buildBreadcrumbs} from '../breadcrumb';

describe('caminho da página no cabeçalho', () => {
  it('a raiz do Dashboard aparece como Dashboard › Visão Geral', () => {
    expect(buildBreadcrumbs('/dashboard').slice(1)).toEqual([
      {label: 'Dashboard', href: '/dashboard'},
      {label: 'Visão Geral'},
    ]);
  });

  it('as demais telas não mudam', () => {
    expect(buildBreadcrumbs('/dashboard/dre').slice(1)).toEqual([
      {label: 'Dashboard', href: '/dashboard'},
      {label: 'DRE', href: undefined},
    ]);
    expect(buildBreadcrumbs('/viagens').slice(1)).toEqual([{label: 'Viagens', href: undefined}]);
  });
});
