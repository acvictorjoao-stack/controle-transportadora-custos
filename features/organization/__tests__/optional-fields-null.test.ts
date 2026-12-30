import {describe, expect, it} from 'vitest';

import {createCostCenterSchema} from '@/features/cost-centers/validation/schemas';

import {createBranchSchema, updateBranchSchema} from '../branches/validation/schemas';
import {updateCompanyProfileSchema} from '../companies/validation/schemas';

/** Os formulários enviam `null` nos opcionais vazios, não `undefined`. */
describe('campos opcionais vazios nos cadastros da empresa', () => {
  const company = {
    legalName: 'Transportes Exemplo Ltda',
    taxId: '11.222.333/0001-81',
    email: 'contato@exemplo.test',
  };
  const companyOptionals = [
    'tradeName',
    'phone',
    'whatsapp',
    'website',
    'stateRegistration',
    'municipalRegistration',
    'addressStreet',
    'addressNumber',
    'addressComplement',
    'addressNeighborhood',
    'addressCity',
    'addressState',
    'addressZip',
  ] as const;

  it('Dados da empresa: aceita null em todos os opcionais', () => {
    const input = Object.fromEntries(companyOptionals.map((field) => [field, null]));
    const result = updateCompanyProfileSchema.safeParse({
      ...company,
      ...input,
      addressCountry: null,
    });

    expect(result.error?.issues ?? []).toEqual([]);
    expect(result.data).toMatchObject({...input, addressCountry: 'BRASIL'});
  });

  it('Dados da empresa: valor preenchido continua validado e normalizado', () => {
    const ok = updateCompanyProfileSchema.parse({
      ...company,
      phone: '(98) 98888-7777',
      addressZip: '65000-000',
      addressState: 'ma',
    });
    expect(ok).toMatchObject({phone: '98988887777', addressZip: '65000000', addressState: 'MA'});

    const bad = updateCompanyProfileSchema.safeParse({...company, phone: '123', addressZip: '1'});
    expect(bad.error?.issues.map((issue) => issue.path[0])).toEqual(['phone', 'addressZip']);
  });

  it('Filial: aceita null em todos os opcionais, na criação e na edição', () => {
    const input = {
      code: 'sp01',
      name: 'Filial SP',
      taxId: null,
      addressStreet: null,
      phone: null,
      responsibleName: null,
      isHeadquarters: false,
    };
    for (const schema of [createBranchSchema, updateBranchSchema]) {
      expect(schema.parse(input)).toMatchObject({
        code: 'SP01',
        taxId: null,
        addressStreet: null,
        phone: null,
        responsibleName: null,
      });
    }
    expect(createBranchSchema.safeParse({...input, taxId: '123'}).success).toBe(false);
  });

  it('Centro de custo: aceita descrição null', () => {
    expect(
      createCostCenterSchema.parse({code: 'frota', name: 'Frota', description: null}),
    ).toEqual({code: 'FROTA', name: 'FROTA', description: null});
  });
});
