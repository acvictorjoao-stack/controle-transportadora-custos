# Financiamentos — checklist de implantação em nova empresa

Copie este checklist para o chamado da empresa e marque cada item com data e responsável.

**Preencher no início:**
- **Empresa:**
- **slug:**
- **id:**
- **Responsável no cliente:**
- **Responsável interno:**

## A. Ambiente (uma vez; conferir antes de cada implantação)

- [ ] Migrations 115, 116, 117 e **118** aplicadas em produção (`ativacao-e-desativacao.md`, pré-requisitos).
- [ ] App publicado com as correções da auditoria de prontidão:
  - data futura recusada;
  - exportação da Rentabilidade com financiamento;
  - alerta e card com a mesma severidade.

## B. Contrato comercial e escopo

- [ ] Cliente ciente do que o módulo **não faz**: quitação antecipada, renegociação e edição de pagamento (`manual-contratos.md`).
- [ ] Cliente ciente de que o financiamento **não altera** o Lucro Operacional: aparece abaixo dele (`indicadores.md`).
- [ ] Autorização por escrito para habilitar o módulo **nesta** empresa.

## C. Permissões (somente leitura, antes de habilitar)

- [ ] Consulta de papéis executada (`ativacao-e-desativacao.md`, consulta 3). Resultado esperado:
  - Super Admin e Administrador com as 4 permissões;
  - Financeiro com read, create e update, **sem** delete;
  - Consulta com read.
- [ ] Usuários que analisam resultado têm `financiamentos:read`. Sem ela, veem DRE e Dashboards **sem** os financiamentos.
- [ ] Papéis personalizados da empresa revisados: não recebem nada automaticamente.
- [ ] Quem vai anexar comprovante tem `financeiro:update`.

## D. Duplicidade e data de corte

- [ ] `database/queries/financiamentos-pre-habilitacao-readonly.sql` executado para a empresa e resultado guardado.
- [ ] Cada contrato do cliente tem **data de corte** definida e registrada (`procedimento-duplicidades.md`).
- [ ] Contas a pagar recorrentes de parcela (do corte em diante) identificadas.
  - **Combinado com o cliente:** não lançar mais parcelas desses contratos em Contas a Pagar.
  - **Contas anteriores ao corte:** ficam como estão; não cancelar nem estornar.
- [ ] Contas a pagar **futuras** (do corte em diante) já lançadas: tratamento decidido com o cliente, como no procedimento.

## E. Habilitação

- [ ] Empresa conferida pelo `slug` e pelo `id`.
- [ ] `insert` em `company_enabled_modules` dentro de `begin … commit`, com `notes` preenchido (quem, quando, chamado).
- [ ] Conferência pós-ativação pelas telas: menu, telas vazias, números de DRE, Fluxo e Dashboards **iguais aos de antes**.

## F. Cadastro inicial (com o cliente)

- [ ] Contratos cadastrados a partir da data de corte (`manual-contratos.md`).
- [ ] Prévia do cronograma conferida com o carnê: valor da parcela, juros e principal da 1ª parcela.
- [ ] Veículos e percentuais conferidos.
- [ ] Composição informada nas parcelas de contratos "Outro" ou "Não informado".
- [ ] Nenhum pagamento anterior ao corte registrado no módulo.

## G. Conferência final (até 1 semana depois)

- [ ] Conciliação → "Financiamentos: possível duplicidade" vazia, ou cada item explicado.
- [ ] Fluxo de Caixa do mês: cada parcela aparece **uma vez**.
- [ ] Dashboard Executivo:
  - saldo devedor e parcelas vencidas conferidos com o extrato do credor;
  - alerta com a severidade esperada.
- [ ] DRE do mês: juros e encargos conferem com o carnê; o Lucro Operacional não mudou.
- [ ] Exportações (DRE, Dashboard e Rentabilidade por Veículo) trazem os financiamentos.
- [ ] Treinamento feito: registrar pagamento com a **data real**, estorno com motivo e data entre o pagamento e hoje (`manual-pagamentos-e-estornos.md`).

## H. Desativação (se necessário)

- [ ] Motivo registrado no chamado.
- [ ] `delete` em `company_enabled_modules` dentro de `begin … commit` (`ativacao-e-desativacao.md`).
- [ ] Cliente orientado:
  - os dados ficam guardados;
  - se voltar a lançar parcelas em Contas a Pagar, refazer a seção D antes de reativar.
