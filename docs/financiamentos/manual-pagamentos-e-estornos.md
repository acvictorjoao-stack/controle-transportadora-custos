# Financiamentos — manual de pagamentos e estornos

**Permissão:** `financiamentos:create`, para registrar e para estornar.

**Onde fica:** Financiamentos → Parcelas, ou o detalhe do contrato (aba Parcelas) → **Registrar pagamento**.

## Registrar pagamento

| Campo | Regra |
|---|---|
| Data do pagamento | Data em que o dinheiro saiu. **Não pode ser futura** ("hoje" é a data de São Paulo). Pagamento agendado só se registra no dia em que for feito |
| Valor pago | Inclui multa e juros de atraso, se houver. Não pode passar do saldo da parcela (sem os encargos de atraso). Sem pagamento parcial no contrato, precisa quitar a parcela |
| Multa e juros de atraso | Só quando cobrados e discriminados pelo credor. Não podem passar do valor pago |
| Forma de pagamento | Opcional |
| Comprovante | PDF, JPG, PNG ou WEBP, até 10 MB. Exige `financeiro:update` |
| Discriminação do credor | Juros, principal e encargos como o credor discriminou (extrato ou recibo). Prevalece sobre a regra do contrato |

**O formulário mostra antes de salvar:**
- a **composição em aberto** da parcela;
- a **prévia** da aplicação: quanto vai para juros, principal e encargos, e quanto fica **sem aplicação definida**.

**Como o valor é aplicado:**
1. **Com discriminação do credor:** exatamente como informado.
2. **Contrato com cláusula de aplicação:** a discriminação é obrigatória.
3. **Contrato omisso (art. 354 CC):** juros primeiro, depois o principal. Encargos sem discriminação ficam **sem aplicação definida**.
   - O formulário avisa.
   - O botão **"Usar a composição da parcela"** preenche juros → principal → encargos, limitado ao valor pago.
4. **Parcela sem composição:** nada é aplicado a juros ou principal até a composição ser informada.

Só o principal aplicado reduz o saldo devedor. Valor sem aplicação definida não reduz o saldo.

**Repetir o envio não duplica:** a mesma operação tem chave própria (idempotência). Se a tela travar, atualize a página e confira o histórico antes de registrar de novo.

## Estornar pagamento

**Onde fica:** detalhe do contrato → aba Pagamentos → **Estornar**.

| Campo | Regra |
|---|---|
| Data do estorno | Entre a data do pagamento estornado e hoje (São Paulo). **Não pode ser futura nem anterior ao pagamento** |
| Motivo | Obrigatório |

**O que o estorno faz:**
- é um **movimento novo**: o pagamento original continua no histórico, marcado como estornado;
- a parcela volta a ficar em aberto pelo mesmo valor;
- o principal aplicado é devolvido ao saldo devedor;
- cada pagamento só pode ser estornado uma vez;
- não existe "estorno do estorno": se o pagamento estava certo, registre-o de novo;
- **datas dos efeitos:**
  - Fluxo de Caixa: o estorno devolve a saída, na data do estorno;
  - amortização paga: sai no mês do estorno;
  - multa e mora estornadas: saem do custo financeiro no mês do **pagamento estornado**, onde tinham entrado.

**Quando usar:**
- pagamento lançado na parcela errada;
- valor errado;
- pagamento em duplicidade;
- pagamento que voltou (cheque devolvido, débito estornado pelo banco).

**Erro só em observação, forma de pagamento ou comprovante:** não há edição de pagamento. Estorne e registre de novo, ou registre o detalhe no histórico do contrato.

## Parcelas vencidas

**Quando uma parcela é vencida:** está em aberto ou paga parcialmente, e o vencimento é anterior a hoje (data de São Paulo).

**Severidade do alerta e do card do Dashboard Executivo**, pela vencida mais antiga:

| Atraso da mais antiga | Severidade |
|---|---|
| Até 30 dias | **Atenção** (amarelo): pode ter sido paga e ainda não registrada |
| Acima de 30 dias | **Crítico** (vermelho) |

**Antes de registrar uma vencida:** confira com o credor e use a data real do pagamento.

## Mensagens comuns

| Mensagem | O que fazer |
|---|---|
| A data do pagamento não pode ser futura. | Use a data em que o pagamento foi feito |
| A data do estorno não pode ser anterior à do pagamento (dd/mm/aaaa). | Use uma data a partir da do pagamento |
| O contrato não permite pagamento parcial | Informe o saldo inteiro da parcela ou revise o contrato |
| Pagamento maior que o saldo da parcela | Separe a multa e os juros de atraso no campo próprio |
| Este pagamento já foi estornado. | Nada a fazer; confira o histórico |
