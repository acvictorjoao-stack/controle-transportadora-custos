import {describe, expect, it} from 'vitest';

import {MAIN_ANALYTICS_PERIOD_PRESETS, NAMED_ANALYTICS_PERIOD_PRESETS} from '../list-url';

describe('períodos do cabeçalho do Dashboard Executivo', () => {
  it('visíveis: Hoje, Este mês, 90 dias e Este ano; nenhum período some, os demais vão para "Outro"', () => {
    const all = NAMED_ANALYTICS_PERIOD_PRESETS.map((preset) => preset.id as string);
    expect(all.filter((id) => MAIN_ANALYTICS_PERIOD_PRESETS.includes(id))).toEqual([
      'hoje',
      'este-mes',
      '90d',
      'este-ano',
    ]);
    expect(all.filter((id) => !MAIN_ANALYTICS_PERIOD_PRESETS.includes(id))).toEqual([
      'ontem',
      'esta-semana',
      'mes-anterior',
      '30d',
    ]);
  });
});
