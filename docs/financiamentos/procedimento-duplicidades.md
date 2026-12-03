# Financiamentos — conferência e limpeza de parcelas lançadas em Contas a Pagar

Ponto **M2** da auditoria da etapa 5, decidido em 2026-12-03: criar um procedimento de conferência e limpeza dos lançamentos manuais **antes** de habilitar o módulo em qualquer empresa.

## Por que existe

Quando o módulo está habilitado, as parcelas e os pagamentos de financiamento entram no Fluxo de Caixa e no Dashboard Financeiro pela view `financial_cash_flow_lines` (migration 116), sem criar lançamentos em `financial_entries`.

Se a empresa já lançava as parcelas à mão em Contas a Pagar, a mesma saída aparece **duas vezes**:

- no Fluxo de Caixa e no Dashboard Financeiro (a pagar, pago no mês e saldo projetado);
- no DRE, a conta manual é despesa. O financiamento só soma **juros e encargos**, nunca a parcela inteira. A conta manual da parcela inteira põe a amortização dentro da despesa, o que o módulo evita de propósito.

O sistema **não apaga nada sozinho**. Ele aponta candidatos; quem conhece os lançamentos decide.

## Ferramentas

| Quando | Ferramenta | O que faz |
|---|---|---|
| Antes de habilitar (sem contratos cadastrados) | `database/queries/financiamentos-pre-habilitacao-readonly.sql` | Somente leitura. Lista contas a pagar manuais com palavras-chave de financiamento, recorrência (mesmo veículo e valor em 3+ meses) e parcelamentos longos. Termina com um resumo por situação. |
| Depois de cadastrar os contratos | Conciliação Financeira → bloco "Possíveis parcelas de financiamento em Contas a Pagar" → **Planilha de conferência** | Lista os pares conta × parcela (mesmo veículo vinculado, mesmo valor, mesmo mês) e baixa uma planilha com colunas em branco para a decisão. |
| No dia a dia | Aviso no topo do Fluxo de Caixa | Aparece quando há candidatos no período filtrado, com link para a Conciliação no mesmo período. |
| Antes de habilitar (com contratos) | Consulta 5 do mesmo SQL | Os mesmos pares da Conciliação, sem depender da migration 116. |

A regra de pares é uma **heurística** (mesmo veículo, valor exato, mesmo mês). Pode haver falso positivo (outra despesa de mesmo valor) e falso negativo (conta lançada sem veículo, ou com valor arredondado). Por isso a decisão é manual.

## Passo a passo

### 1. Antes de habilitar — levantamento (somente leitura)

1. Rodar `financiamentos-pre-habilitacao-readonly.sql` com o id da empresa (o arquivo explica como). Ele roda em `begin transaction read only` e termina em `rollback`.
2. Guardar os resultados com a data.
3. Para cada conjunto suspeito (consultas 2, 3 e 4), anotar com o responsável financeiro:
   - é parcela de financiamento de veículo? de qual contrato?
   - a partir de que mês a empresa vai controlar esse contrato pelo módulo?

### 2. Decidir a data de corte por contrato

A data de corte é o mês a partir do qual o módulo passa a ser a fonte única daquele contrato. Sugestão: o primeiro mês **ainda não fechado** contabilmente.

- Parcelas **antes do corte**: ficam como estão em Contas a Pagar (histórico do DRE preservado). No módulo, essas parcelas devem ser cadastradas já pagas, ou o contrato começa no corte, conforme a decisão abaixo.
- Parcelas **a partir do corte**: só no módulo.

### 3. Cadastrar os contratos (empresa habilitada, só com autorização)

Cadastrar cada contrato com veículos, cronograma e composição informada pelo credor. Em seguida, abrir a Conciliação Financeira no período do contrato e baixar a **Planilha de conferência**.

### 4. Tratar cada par da planilha

Preencher a coluna "Decisão (mesma parcela? s/n)". Para cada **s**:

| Situação da conta manual | Ação recomendada |
|---|---|
| **Pendente ou vencida** | Cancelar a conta em Contas a Pagar (ação "Cancelar" existente). A parcela passa a ser paga pelo módulo. O DRE do mês da conta muda (ver "Efeito no DRE histórico"). |
| **Paga, antes da data de corte** | **Manter.** É histórico. No módulo, registrar o pagamento dessa parcela para o saldo devedor ficar certo, sabendo que o caixa daquele mês mostrará a saída duas vezes **até** a decisão abaixo. |
| **Paga, depois da data de corte** | **Decisão do responsável** (ver opções). |

Anotar na coluna "Ação feita / responsável / data" o que foi feito.

### 5. Contas pagas: opções (decisão em aberto)

Uma conta paga **não pode ser cancelada** pela tela (`cancelFinancialEntry` recusa contas pagas), e a ação de estorno existente (`reverseFinancialEntryAction`) **não tem botão** na interface hoje. As opções são:

1. **Manter a conta manual e não registrar o pagamento no módulo** para aquele mês. Caixa e DRE ficam como estavam. Contra: o saldo devedor do contrato fica maior que o real e a parcela aparece "em aberto" no módulo.
2. **Estornar a conta manual** (exige liberar o estorno na tela ou rodar a ação com autorização) e registrar o pagamento no módulo. Caixa fica certo; o **DRE do mês muda**: sai a parcela inteira da despesa e entram só os juros e encargos.
3. **Começar o contrato no módulo na data de corte**, cadastrando só as parcelas a partir dela. Nada do passado muda. Contra: o saldo devedor inicial precisa ser informado como valor financiado na data de corte, e o histórico de juros anterior não aparece no módulo.

**Recomendação:** opção 3 para contratos antigos com muitas parcelas pagas à mão, e opção 1 só como transição de um mês. A opção 2 altera o DRE já apresentado e só deve ser usada com o mês ainda aberto e concordância do responsável contábil.

### 6. Conferência final

1. Rodar de novo a Conciliação no período: nenhum par marcado "s" pode continuar listado, a não ser os mantidos de propósito (opção 1), anotados na planilha.
2. Conferir que o Fluxo de Caixa e o Dashboard Financeiro mostram o mesmo "A pagar" e o mesmo "Saldo projetado" (ponto M1, etapa 8).
3. Guardar a planilha preenchida junto da autorização de habilitação.

## Efeito no DRE histórico

- Cancelar conta **pendente**: o DRE soma toda despesa não cancelada, paga ou não. Então o mês em que a conta era contada muda: sai a parcela inteira e entram só os juros e encargos do módulo. Se esse mês já foi apresentado, tratar como a opção 2 (mês aberto e concordância do responsável contábil).
- Estornar conta **paga** (opção 2): muda o DRE do mês já apresentado. Só com o mês aberto e autorização.
- Manter conta paga (opções 1 e 3): não muda nada.
