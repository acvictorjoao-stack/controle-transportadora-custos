# Financiamentos — manual de cadastro de contratos

**Caminho:** Financeiro → Financiamentos → Contratos → **Novo contrato**.

**Permissão:** `financiamentos:create`, com o módulo habilitado na empresa.

> **Antes do primeiro contrato da empresa:** defina a **data de corte** do contrato (`procedimento-duplicidades.md`). Só cadastre parcelas que vencem a partir do corte. Não registre no módulo pagamentos que já foram lançados em Contas a Pagar.

## Campos

| Campo | Como preencher |
|---|---|
| Título | Nome curto do contrato (ex.: "Scania R450 — Banco X") |
| Credor | Banco ou financeira |
| Fornecedor (opcional) | Fornecedor já cadastrado, se houver |
| Número do contrato | Como no contrato. Não se repete para o mesmo credor em contratos ativos |
| Data do contrato | Data de assinatura |
| Vencimento da 1ª parcela | A primeira parcela **controlada pelo módulo** (a partir da data de corte) |
| Valor financiado | Principal financiado (sem a entrada) |
| Entrada | Informativo; não entra no cronograma |
| Quantidade de parcelas | Parcelas controladas pelo módulo (de 1 a 360) |
| Sistema de amortização | **Price** (parcela fixa), **SAC** (amortização constante), Outro ou Não informado |
| Taxa de juros mensal (%) | Obrigatória para Price e SAC |
| Valor da parcela (carnê) | No Price, o valor do carnê prevalece sobre o cálculo (diferença de até R$ 0,01) |
| Encargos fixos por parcela | Seguro, tarifa etc. discriminados no contrato. Não são juros |
| Ordem de aplicação dos pagamentos | **Contrato omisso: juros antes do capital (art. 354 CC)** ou **Definida em cláusula do contrato**. Na segunda opção, o texto da cláusula é obrigatório |
| O contrato permite pagamento parcial | Marque só se o contrato prevê parcial. Sem a marca, o pagamento precisa quitar a parcela |
| Veículos | Um veículo (100%) ou vários, com percentuais que somam 100% |
| Observações | Livre |

**Prévia do cronograma:** o módulo monta as parcelas (juros, principal e encargos) com o motor de cálculo e mostra a prévia antes de salvar. O servidor recalcula tudo, e o banco confere que a soma das amortizações fecha com o valor financiado.

**Composição desconhecida** (sistema "Outro" ou "Não informado"):
- as parcelas ficam sem juros e principal;
- o custo financeiro não é calculado nem estimado, e o saldo devedor aparece como saldo nominal de parcelas a vencer;
- informe a composição de cada parcela depois, em **Composição**, com os valores discriminados pelo credor (carnê ou extrato).

## Depois de salvar

| Ação | Permissão | Observação |
|---|---|---|
| **Editar** (dados descritivos) | update | Título, credor, fornecedor, número, texto da cláusula e observações. Valores, datas e parcelas **não** são editáveis |
| **Composição** de uma parcela | update | Só em parcela sem pagamento válido. Juros + principal + encargos = valor da parcela |
| **Cancelar parcela** | update | Só sem pagamento válido; motivo obrigatório |
| **Trocar veículos** | update | Com a data "Vale a partir de". O vínculo anterior é encerrado na véspera e o histórico fica guardado. Não pode ser anterior ao vínculo vigente |
| **Cancelar contrato** | delete | Só sem pagamento válido. Todas as parcelas são canceladas. Contrato cancelado não volta a ativo |

**Contrato com dado estrutural errado** (valor, taxa, datas, parcelas):
- **sem pagamento:** cancele e cadastre de novo;
- **com pagamento:** estorne os pagamentos antes.

## O que o módulo ainda não faz

| Situação | O que fazer hoje |
|---|---|
| **Quitação antecipada** | Não há rotina. Registre os pagamentos das parcelas e confira o saldo com o credor |
| **Renegociação** | Não há rotina. O saldo devedor pode ficar inflado se o contrato for refeito fora do módulo |

## Onde o contrato aparece
- **Visão geral, Contratos, Parcelas e Custo por veículo:** telas do próprio módulo.
- **Fora do módulo** (com `financiamentos:read`): DRE, Fluxo de Caixa, Dashboard Financeiro, Dashboard Executivo, Rentabilidade por Veículo e por Viagem, aba Financiamento do veículo, e Conciliação.
- **Exclusão do veículo:** um veículo com contrato ativo não pode ser excluído. Troque o veículo do contrato ou encerre o contrato antes.
