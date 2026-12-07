# Financiamentos — ativar e desativar o módulo numa empresa

O módulo é ligado **por empresa**. Sem linha em `public.company_enabled_modules`, ele está desligado.

- **Quem pode gravar:** só o `service_role` (ou o dono do banco no SQL Editor do Supabase).
- **Não há tela para ativar:** a ativação é um procedimento operacional, feito com autorização por escrito.

## Pré-requisitos (uma vez, no ambiente)

| Item | Como conferir (somente leitura) |
|---|---|
| Migrations 115, 116, 117 e 118 aplicadas | `select version from supabase_migrations.schema_migrations where version like '11%' order by 1;` |
| Papel Financeiro das empresas com `financiamentos:read/create/update` e sem `delete` (118) | Consulta 3 abaixo |
| Versão do app com as correções da auditoria de prontidão (P4, exportação, alerta) | Commit publicado na Vercel |

> Sem a 118, o Financeiro de empresas criadas depois de 01/12/2026 não acessa o módulo. Nessas empresas, DRE, Fluxo de Caixa e Dashboards aparecem para ele **sem** os financiamentos.

## Antes de ativar (somente leitura)

1. **Identificar a empresa pelo `slug`** e anotar o `id`:
   ```sql
   select id, slug, legal_name from public.companies where slug = '<slug>';
   ```
2. **Confirmar que a empresa ainda não está habilitada:**
   ```sql
   select * from public.company_enabled_modules where company_id = '<id>';
   ```
3. **Conferir as permissões por papel:**
   ```sql
   select r.name, string_agg(p.code, ', ' order by p.code) as financiamentos
   from public.roles r
   left join public.role_permissions rp on rp.role_id = r.id
   left join public.permissions p on p.id = rp.permission_id and p.code like 'financiamentos:%'
   where r.company_id = '<id>' and r.deleted_at is null
   group by r.name order by r.name;
   ```
   **Esperado:**
   - Super Admin e Administrador: as 4;
   - Financeiro: read, create e update, **sem** delete (se aparecer delete, a 118 não foi aplicada ou alguém concedeu depois: pare e confira);
   - Consulta: read;
   - demais papéis: nenhuma.
4. **Rodar `database/queries/financiamentos-pre-habilitacao-readonly.sql`** com o id da empresa e guardar o resultado. Ele aponta contas a pagar com cara de financiamento.
5. **Definir com o cliente a data de corte de cada contrato** (`procedimento-duplicidades.md`).

## Ativar

Rodar no SQL Editor do projeto de produção, com autorização escrita para **esta** empresa:

```sql
begin;
insert into public.company_enabled_modules (company_id, module_code, notes)
values ('<id>', 'vehicle_financing', 'Ativado em <data> por <responsável> — chamado <nº>');
select company_id, module_code, enabled_at, notes from public.company_enabled_modules where company_id = '<id>';
commit;
```

- **Conferir antes do `commit`:** se o `select` mostrar outra empresa ou mais de uma linha, rode `rollback` em vez de `commit`.
- **Registrar quem e por quê:** a coluna `enabled_by` fica vazia quando a gravação é feita pelo SQL Editor. Por isso o campo `notes` deve dizer quem ativou e por quê.

## Depois de ativar (conferência pelas telas, com um usuário da empresa)

1. **Menu:** "Financeiro → Financiamentos" aparece para quem tem `financiamentos:read`.
2. **Telas de financiamento vazias:** Visão geral, Contratos, Parcelas e Custo por veículo abrem sem contratos.
3. **Números das outras telas inalterados:** DRE, Fluxo de Caixa, Dashboard Financeiro e Dashboard Executivo mostram os mesmos números de antes. Sem contrato, nada muda.
4. **Conciliação:** o bloco "Financiamentos: possível duplicidade" aparece vazio.
5. **Papéis:** o usuário Consulta vê o módulo sem botões de gravação. O Financeiro vê "Novo contrato" e "Registrar pagamento", sem "Cancelar contrato".

## Desativar

A desativação **esconde** o módulo e os números de financiamento de todas as telas, sem apagar nada. Ao reativar, tudo volta como estava.

```sql
begin;
delete from public.company_enabled_modules
where company_id = '<id>' and module_code = 'vehicle_financing'
returning *;
commit;
```

**O que muda ao desativar:**
- **Telas do módulo:** mostram "módulo não habilitado". As RPCs recusam qualquer gravação.
- **Outras telas:** DRE, Fluxo de Caixa, Dashboards, Rentabilidade e Conciliação voltam a ficar como sem o módulo, e as exportações também.
- **Contratos, parcelas, pagamentos e histórico:** continuam no banco, intactos.
- **Exclusão de veículo:** veículos com contrato ativo continuam protegidos pelo gatilho da 116.
- **Registro da desativação:** não fica nenhum registro na tabela (a linha é apagada). Registre a desativação no chamado.

**Atenção:** se a empresa voltou a lançar as parcelas em Contas a Pagar enquanto o módulo estava desligado, refaça a conferência de duplicidades **antes** de reativar.

## O que não fazer

- Não ativar sem a data de corte definida (risco de saída em dobro no caixa).
- Não usar a matriz de papéis do Portal Master para dar `financiamentos:*` ao Financeiro. Ela regrava o papel de mesmo nome em **todas** as empresas a partir de uma empresa de amostra. Use a 118.
- Não apagar contratos ou pagamentos por SQL. Use cancelamento e estorno pelo app.
