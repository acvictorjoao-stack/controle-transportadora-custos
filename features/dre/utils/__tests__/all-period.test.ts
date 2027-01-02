import {describe, expect, it} from 'vitest';

import {buildOperationalDreUrl, isAllPeriod, parseOperationalDreFilters} from '../list-url';

describe('"Todo o período" da DRE', () => {
  it('é a ausência das duas datas; uma só data é período personalizado', () => {
    expect(isAllPeriod({})).toBe(true);
    expect(isAllPeriod({dateFrom: '2026-01-01'})).toBe(false);
    expect(isAllPeriod({dateTo: '2026-12-31'})).toBe(false);
  });

  it('abre a DRE sem datas e volta ao endereço limpo, sem perder os outros filtros', () => {
    expect(isAllPeriod(parseOperationalDreFilters({}))).toBe(true);
    expect(buildOperationalDreUrl({dateFrom: undefined, dateTo: undefined}, '/dashboard/dre')).toBe(
      '/dashboard/dre',
    );
    expect(buildOperationalDreUrl({routeId: 'r1'}, '/dashboard/dre')).toBe('/dashboard/dre?rota=r1');
  });
});
