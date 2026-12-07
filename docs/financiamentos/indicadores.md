# Financiamentos — explicação dos indicadores

**Princípio:** o financiamento **não altera** o Lucro Operacional nem os custos operacionais existentes. Tudo o que vem do módulo aparece **ao lado** ou **abaixo** dos números atuais, e só para quem tem o módulo e `financiamentos:read`.

**Datas:** são datas civis de São Paulo.

## Custo e resultado

| Indicador | Cálculo | Mês em que entra |
|---|---|---|
| **Juros e encargos** | Juros + encargos fixos da parcela | Mês do **vencimento** da parcela, paga ou não (competência) |
| **Encargos de atraso** (multa e mora) | Discriminados no pagamento | Mês do **pagamento**. O estorno tira do mesmo mês |
| **Custo financeiro** | Juros e encargos + encargos de atraso | — |
| **Resultado após custos financeiros** | Lucro Operacional − custo financeiro | — |
| **Margem após custos financeiros** | Resultado após custos financeiros ÷ receita | — |

**Parcela sem composição** (juros e principal desconhecidos): não gera custo financeiro nem estimativa. Aparece como "parcelas sem composição", com o valor, até a composição ser informada.

## Amortização (não é custo)

| Indicador | O que é |
|---|---|
| **Amortização programada** | Principal das parcelas que **vencem** no período, pagas ou não |
| **Amortização paga** | Principal efetivamente quitado no período, **menos estornos**, no mês de cada pagamento. É o que reduziu o saldo devedor |
| **Pagamentos (caixa)** | Valor que saiu do caixa no período, menos estornos. Inclui encargos de atraso |

- **Amortização paga negativa num mês:** acontece quando um estorno cai num mês diferente do pagamento. É o efeito correto: o principal voltou ao saldo naquele mês.
- **Valor "sem aplicação definida"** (encargos pagos sem discriminação do credor): não reduz o saldo devedor nem vira juros.

## Posição do contrato

| Indicador | Cálculo |
|---|---|
| **Saldo devedor** | Valor financiado − principal amortizado (pago). Só quando todas as parcelas ativas têm composição; senão, aparece o **saldo nominal de parcelas a vencer** |
| **Principal amortizado** | Soma do principal aplicado pelos pagamentos válidos |
| **Juros do contrato** | Soma dos juros de todas as parcelas |
| **Parcelas vencidas** | Parcelas em aberto ou parcialmente pagas com vencimento anterior a hoje; valor = total − pago |
| **Próximos 30 dias** | Parcelas em aberto que vencem de hoje até 30 dias |
| **Parcelas mensais vigentes** | Soma do valor da parcela dos contratos ativos |

**Alerta de vencidas**, pela vencida mais antiga:
- até 30 dias de atraso: **Atenção**;
- acima de 30 dias: **Crítico**.

O card "Parcelas vencidas" do Dashboard Executivo usa a mesma cor do alerta.

## Por veículo

| Indicador | Cálculo |
|---|---|
| **Custo financeiro por veículo** | Custo do contrato × percentual do veículo vigente no último dia do mês |
| **Rateado às viagens** | Custo do veículo no mês, distribuído pelas viagens pelo km de cada uma no mês |
| **Não rateado** | Custo de meses em que o veículo não rodou, ou fora das viagens filtradas |
| **Custo total/km** | (Custos operacionais + custo financeiro) ÷ km |
| **Parcelas programadas/km (ref.)** | Parcela inteira ÷ km. **Só referência**: não é caixa nem custo |
| **R$/km do financiamento** (Dashboard) | Custo financeiro ÷ km do período |
| **% do custo da frota** (Dashboard) | Custo financeiro ÷ (custos da frota + custo financeiro) |

**Filtros:**

| Filtro | Efeito |
|---|---|
| **Centro de custo** | O financiamento não é exibido: não pertence a um centro de custo |
| **Cliente, rota ou motorista** | Entra só a parte rateada às viagens filtradas |
| **Período que corta um mês ao meio** | Do mês cortado entra só a parte rateada às viagens do período; o não rateado e a amortização entram só para meses inteiros |

## Onde cada indicador aparece

| Tela | O que mostra |
|---|---|
| **DRE** | Abaixo do Lucro Operacional: juros e encargos, encargos de atraso, resultado após custos financeiros, amortização paga e programada, pagamentos (caixa). Também na exportação Excel/PDF |
| **Rentabilidade por Veículo** | Painel "Financiamentos: custo financeiro por veículo" e as mesmas colunas na exportação Excel/PDF |
| **Rentabilidade por Viagem** | Nota com o custo financeiro rateado à viagem |
| **Custo por Veículo** (módulo) | Cards, mês a mês e por veículo |
| **Dashboard Executivo** | Card "Financiamentos" (posição atual e período) e alerta de vencidas. O KPI de Contas a Pagar passa a se chamar "(sem financiamentos)" |
| **Fluxo de Caixa e Dashboard Financeiro** | Pagamentos como saídas na data do pagamento; estornos devolvem a saída; parcelas em aberto previstas no vencimento. As vencidas entram em "A pagar" vencido |
| **Conciliação** | "Financiamentos: possível duplicidade": conta manual em Contas a Pagar com mesmo veículo, valor e mês de uma parcela do módulo |

## Duplicidade

O módulo **não grava** em Contas a Pagar (`financial_entries`). Se a mesma parcela também for lançada lá, a saída aparece em dobro no caixa.

A regra é a **data de corte** (`procedimento-duplicidades.md`): antes do corte, Contas a Pagar; do corte em diante, só o módulo.
