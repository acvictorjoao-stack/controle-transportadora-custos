# Financiamentos — conferência de parcelas lançadas em Contas a Pagar e data de corte

Ponto **M2** da auditoria da etapa 5, decidido em 2026-12-03: criar um procedimento de conferência dos lançamentos manuais **antes** de habilitar o módulo em qualquer empresa.

**Regra adotada (decisão de 2026-12-03, opção 3):** cada contrato passa a ser controlado pelo módulo **a partir de uma data de corte**. O que aconteceu antes do corte fica onde já está, em Contas a Pagar.

1. Parcelas anteriores à data de corte **não** são cadastradas no módulo, nem retroativamente.
2. Contas a pagar antigas (anteriores ao corte), pagas ou não, **permanecem como estão**: nada é cancelado, estornado ou editado.
3. Pagamentos que já ocorreram **não** são registrados de novo no módulo.
4. Do corte em diante, o módulo é a **única** fonte daquele contrato.

## Por que existe

Com o módulo habilitado, as parcelas e os pagamentos de financiamento entram no Fluxo de Caixa e no Dashboard Financeiro pela view `financial_cash_flow_lines` (migration 116), sem criar lançamentos em `financial_entries`. No DRE, o módulo soma só **juros e encargos**, no mês de vencimento de cada parcela, paga ou não. A amortização nunca é despesa.

Se a mesma parcela existir nos dois lugares (Contas a Pagar e módulo), os números ficam errados. Por isso cada parcela precisa estar em **um** lugar só.

## Riscos que a data de corte evita

### Cadastrar parcelas anteriores ao corte (retroativo)

| Onde | O que acontece |
|---|---|
| **DRE histórico** | Os juros e encargos entram no mês de vencimento de cada parcela, pagos ou não. Esses meses já têm a conta manual com a **parcela inteira** como despesa. Resultado: os juros contados duas vezes e o Lucro após custos financeiros de meses já apresentados muda. |
| **Fluxo de Caixa** | Parcela passada sem pagamento no módulo aparece como **vencida e em aberto**: "A Pagar" sobe e o "Saldo Projetado" cai, embora a parcela já tenha sido paga em Contas a Pagar. |
| **Dashboards** | As mesmas parcelas entram em "Parcelas vencidas" e disparam o alerta crítico de financiamento vencido. |
| **Saldo devedor** | Fica errado, porque o módulo não sabe dos pagamentos feitos fora dele. |

### Registrar de novo no módulo um pagamento que já ocorreu

| Onde | O que acontece |
|---|---|
| **Fluxo de Caixa e Dashboard Financeiro** | A mesma saída aparece duas vezes: a conta paga em Contas a Pagar e o pagamento do módulo. "Pago no mês" e "Saldo Atual" ficam errados. |
| **DRE** | Os encargos de atraso do pagamento registrado entram de novo, além do que já está na conta manual. |

### Cancelar ou estornar contas antigas

Uma conta paga não pode ser cancelada pela tela (`cancelFinancialEntry` recusa contas pagas), e o estorno existente (`reverseFinancialEntryAction`) não tem botão. Cancelar ou estornar uma conta antiga, paga ou não, tira a despesa de um mês que já foi apresentado (o DRE soma toda despesa não cancelada). Por isso as contas antigas **ficam como estão**.

## Como escolher a data de corte

Para cada contrato, a data de corte é o vencimento da **primeira parcela** que cumpre as duas condições:

1. **nenhum pagamento** feito, por nenhum meio (nem em Contas a Pagar, nem direto ao credor);
2. vence num mês **ainda não fechado** contabilmente.

Consequências:

- toda parcela **paga** fica antes do corte, então nenhum pagamento já feito precisa ser registrado no módulo;
- uma parcela antiga vencida e **não paga**, num mês já fechado, também fica antes do corte: continua em Contas a Pagar e é paga por lá;
- se uma parcela posterior já foi paga antecipadamente, o corte vai para depois dela.

## Ferramentas

| Quando | Ferramenta | O que faz |
|---|---|---|
| Antes de habilitar | `database/queries/financiamentos-pre-habilitacao-readonly.sql` | Somente leitura. Lista contas a pagar manuais com palavras-chave de financiamento, recorrência (mesmo veículo e valor em 3+ meses) e parcelamentos longos, mais um resumo por situação. Serve para achar os contratos e as contas de cada um. |
| Depois de cadastrar os contratos (exige a migration 116) | Conciliação Financeira → "Possíveis parcelas de financiamento em Contas a Pagar" → **Planilha de conferência** | Lista os pares conta × parcela (mesmo veículo vinculado, mesmo valor, mesmo mês), com colunas para a decisão. Com a data de corte certa, só deve listar contas **a partir do corte**. |
| No dia a dia | Aviso no topo do Fluxo de Caixa | Aparece quando há pares no período filtrado, com link para a Conciliação. |
| Antes de habilitar, com contratos já cadastrados | Consulta 5 do mesmo SQL | Os mesmos pares da Conciliação, sem depender da 116. |

A regra de pares é uma **heurística** (mesmo veículo, valor exato, mesmo mês):

- **falso positivo:** outra despesa com o mesmo valor;
- **falso negativo:** conta lançada sem veículo ou com valor arredondado.

A conferência é sempre manual.

## Passo a passo

### 1. Levantamento (somente leitura, antes de habilitar)

1. Rodar `financiamentos-pre-habilitacao-readonly.sql` com o id da empresa. O arquivo explica como; ele roda em `begin transaction read only` e termina em `rollback`.
2. Guardar os resultados com a data.
3. Com o responsável financeiro, separar por contrato as contas que são parcelas de financiamento.

### 2. Definir a data de corte de cada contrato

Aplicar a regra da seção "Como escolher a data de corte" e registrar, por contrato:

- a data de corte;
- o número da primeira parcela controlada pelo módulo (ex.: 13 de 48);
- o **saldo devedor na data de corte**, pelo extrato ou carnê do credor;
- as contas a pagar manuais com vencimento **a partir** do corte (devem ser todas pendentes; se houver alguma paga, a data de corte está errada).

### 3. Cadastrar o contrato a partir da data de corte (empresa habilitada, só com autorização)

| Campo | Valor |
|---|---|
| Data do contrato | a data de corte, com a data original anotada nas observações |
| Valor financiado | o saldo devedor na data de corte |
| Quantidade de parcelas | só as que faltam, a partir do corte |
| 1º vencimento | o vencimento da primeira parcela do corte |
| Valor da parcela e composição | como no carnê ou extrato do credor |
| Veículos | vínculo começando na data de corte |
| Observações | contrato original, data original, número original da primeira parcela (ex.: "parcela 1 do módulo = parcela 13/48 do contrato") |

**Não** cadastrar parcelas anteriores ao corte e **não** registrar pagamentos anteriores ao corte.

### 4. Contas a pagar a partir do corte

Para cada conta manual com vencimento **a partir** da data de corte que seja uma parcela do contrato:

- **Pendente ou vencida:** cancelar em Contas a Pagar (ação "Cancelar"). Daqui em diante, a parcela é paga pelo módulo. O mês afetado é igual ou posterior ao corte, portanto ainda aberto.
- **Paga:** não deveria existir. Se existir, a data de corte foi escolhida errado: voltar ao passo 2 e mover o corte para depois dessa parcela. Nunca registrar esse pagamento no módulo.

Contas com vencimento **antes** do corte: nenhuma ação.

### 5. Conferência na Conciliação (exige a 116)

1. Abrir a Conciliação Financeira no período do contrato e baixar a **Planilha de conferência**.
2. Para cada par, preencher "Decisão (mesma parcela? s/n)" e "Ação feita / responsável / data".
3. Esperado: nenhum par com vencimento **antes** do corte (essas parcelas não existem no módulo) e nenhum par **pendente** depois do corte (foram cancelados no passo 4).
4. Um par que continue listado é falso positivo, anotado na planilha, ou erro de cadastro a corrigir antes de seguir.

### 6. Conferência final

1. **DRE:** os meses anteriores ao corte mostram o mesmo Lucro Operacional e as mesmas despesas de antes do cadastro, e nenhum custo financeiro antes do corte.
2. **Fluxo de Caixa:** nenhuma parcela do módulo antes do corte, nenhuma parcela vencida que já foi paga em Contas a Pagar, e o mesmo "A Pagar" e "Saldo Projetado" do Dashboard Financeiro.
3. **Dashboard Executivo:** "Parcelas vencidas" do card Financiamentos sem parcelas anteriores ao corte.
4. **Contrato:** o saldo devedor no módulo igual ao do extrato do credor na data de corte.
5. Guardar a planilha preenchida e os números conferidos junto da autorização de habilitação.

## Efeito no DRE

| Período | O que muda |
|---|---|
| Antes do corte | **Nada.** As contas a pagar manuais continuam como despesa, e o módulo não tem parcelas nesses meses. |
| Do corte em diante | A parcela deixa de ser despesa inteira (a conta manual foi cancelada) e entram só os juros e encargos do módulo. A amortização fica fora do resultado. Esses meses ainda estão abertos. |

Uma consequência aceita: antes do corte, o DRE continua tratando a parcela inteira como despesa (o critério que a empresa já usava). Do corte em diante, vale o critério do módulo. O histórico de juros anterior ao corte não aparece no módulo.
