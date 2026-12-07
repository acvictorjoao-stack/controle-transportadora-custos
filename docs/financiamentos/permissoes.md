# Financiamentos — requisitos e permissões

## Dupla checagem

Tudo no módulo exige **as duas condições** ao mesmo tempo, conferidas no banco (RLS e RPCs) e de novo no servidor do app:

1. o módulo habilitado para a empresa (`company_enabled_modules`);
2. a permissão do usuário na empresa ativa (`financiamentos:<ação>`).

**Quando falta alguma das duas:**
- o menu não aparece;
- as páginas mostram "módulo não habilitado" ou "sem permissão";
- as RPCs recusam;
- as telas existentes (DRE, Fluxo de Caixa, Dashboards, Rentabilidade, Conciliação) ficam exatamente como sem o módulo.

A empresa é sempre a do servidor (sessão), nunca um valor vindo da tela. Usuários de uma empresa não leem, não pagam e não alteram contratos de outra, nem descobrem se a outra está habilitada.

## Permissões

| Permissão | Libera |
|---|---|
| `financiamentos:read` | Ver contratos, parcelas, pagamentos, histórico, custos e os números de financiamento no DRE, Fluxo de Caixa, Dashboards, Rentabilidade e Conciliação |
| `financiamentos:create` | Cadastrar contrato, **registrar pagamento** e **estornar pagamento** |
| `financiamentos:update` | Editar dados descritivos, informar a composição de parcela, cancelar parcela sem pagamento, trocar veículos |
| `financiamentos:delete` | Cancelar contrato sem pagamento válido |

**Outras permissões usadas pelo módulo:**

| Permissão | Para quê |
|---|---|
| `financeiro:read` | Ver os comprovantes anexados e as telas financeiras que recebem o financiamento (DRE, Fluxo de Caixa, Rentabilidade) |
| `financeiro:update` | Anexar comprovante ao registrar pagamento. Sem ela, o pagamento é registrado sem comprovante |

**O estorno usa `financiamentos:create`:** quem registra o pagamento também pode estorná-lo. O estorno não apaga nada: é um movimento novo, com motivo obrigatório, e fica no histórico.

## Papéis padrão

| Papel | read | create | update | delete |
|---|:-:|:-:|:-:|:-:|
| Super Admin | ✅ | ✅ | ✅ | ✅ |
| Administrador | ✅ | ✅ | ✅ | ✅ |
| Financeiro | ✅ | ✅ | ✅ | ❌ |
| Consulta | ✅ | — | — | — |
| Operacional, Cadastro | — | — | — | — |

**Notas:**
- **Empresas criadas depois da 118:** os papéis nascem como na tabela (função `seed_default_roles_for_company`).
- **Empresas existentes:** a 118 deixa o papel "Financeiro" com exatamente read, create e update do módulo.
  - Acrescenta o que faltava e **retira `financiamentos:delete`**, que a 115 tinha dado ao Financeiro das empresas existentes em 01/12/2026.
  - Nenhuma permissão de fora do módulo é tocada, e nenhum outro papel muda (inclusive papéis personalizados com outro nome).
  - A reversão da 118 não devolve o `delete`. Devolver o cancelamento ao Financeiro é decisão de negócio (comando comentado em `database/rollback/financiamentos-118.sql`).
- **Papéis personalizados:** não recebem nada automaticamente. Conceda as permissões ao papel, na empresa.
- **Matriz do Portal Master:** não use para isso. Ela regrava o papel de mesmo nome em todas as empresas, a partir de uma empresa de amostra.

## O que cada papel vê nas telas (com o módulo habilitado)

| Tela | Consulta | Financeiro | Administrador / Super Admin |
|---|---|---|---|
| Financiamentos (visão geral, contratos, parcelas, custo por veículo) | Leitura | Leitura + Novo contrato, Registrar pagamento, Estornar, Editar, Composição, Trocar veículos, Cancelar parcela | Tudo, inclusive Cancelar contrato |
| DRE, Dashboard Executivo, Fluxo de Caixa, Dashboard Financeiro, Rentabilidade | Com financiamento | Com financiamento | Com financiamento |
| Conciliação (duplicidades de financiamento) | Com `financeiro:read` | Sim | Sim |

**Usuário sem `financiamentos:read` na mesma empresa:** vê as telas financeiras **sem** os financiamentos. Isso é intencional, mas faz dois usuários verem números diferentes. Conceda `financiamentos:read` a todos que analisam resultado.
