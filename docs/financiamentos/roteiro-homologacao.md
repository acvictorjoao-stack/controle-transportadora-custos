# Financiamentos — roteiro de homologação

Roteiro completo para homologar o módulo de financiamentos **antes** de habilitá-lo em qualquer empresa real. Preparado na etapa 8 (2026-12-03). Nenhum passo deste roteiro foi executado em produção.

## 0. Regras

- **Só em ambiente isolado:** Supabase local (Docker) ou um projeto Supabase separado, criado para homologação. Nunca no projeto `fleetcontrol-production`, nem com dados fictícios em produção.
- Cada passo que habilita o módulo, aplica migration ou grava dados é feito **só nesse ambiente** e só com autorização.
- Usuário de teste com senha própria do ambiente, nunca a de produção.
- Registrar em cada caso: data, quem executou, resultado (ok / falhou) e evidência (print, planilha exportada ou resultado de SQL).

## 1. Preparar o ambiente

1. Subir o ambiente isolado. Nesta máquina não há Docker nem WSL; usar outra máquina com Docker (`supabase start`) ou um projeto Supabase novo e vazio.
2. Aplicar as migrations `001` a `117` na ordem. A `112` só grava dados da carga antiga; pode ser pulada.
3. Conferir:
   - `select count(*) from public.company_enabled_modules;` → 0;
   - a função `vehicle_financing_guard_vehicle_soft_delete` contém `transaction_isolation` (117);
   - a view `financial_cash_flow_lines` tem os braços `vehicle_financing` (116).
4. Carregar a empresa HML com `npm run seed:hml` apontando para o ambiente isolado (o `production-guard` recusa produção).
5. Apontar o app local (`npm run dev`) para o ambiente isolado com um `.env` próprio da homologação. Não alterar o `.env.local` de produção.
6. Registrar os números de **antes** (empresa ainda sem o módulo):
   - DRE do mês corrente e do anterior (Lucro Operacional e total de custos);
   - Fluxo de Caixa (Saldo Atual, A Pagar, Saldo Projetado);
   - Dashboard Financeiro e Dashboard Executivo (cards);
   - Conciliação (resumo);
   - exportar Excel e PDF do DRE e do Dashboard Executivo.

## 2. Empresa sem o módulo (nada pode mudar)

| # | Caso | Esperado |
|---|---|---|
| 2.1 | Menu com usuário Administrador | "Financiamentos" não aparece |
| 2.2 | Abrir `/financeiro/financiamentos` pela URL | "Módulo não disponível" |
| 2.3 | DRE, Dashboards, Fluxo de Caixa, Conciliação | Números iguais aos do passo 1.6 |
| 2.4 | Exportações do DRE e do Dashboard Executivo | Arquivos iguais aos do passo 1.6 (mesmos KPIs e seções) |
| 2.5 | Excluir veículo sem vínculo | Exclui normalmente |

## 3. Habilitar o módulo na empresa HML

Só com autorização e só no ambiente isolado:

```sql
insert into public.company_enabled_modules (company_id, module_code, notes)
values ('<id da empresa HML>', 'vehicle_financing', 'homologação');
```

| # | Caso | Esperado |
|---|---|---|
| 3.1 | Usuário com `financiamentos:read` | Menu mostra "Financiamentos" |
| 3.2 | Usuário sem `financiamentos:read` | Menu não mostra; a URL redireciona para o Dashboard |
| 3.3 | Sem contratos: DRE, Dashboards, Fluxo, exportações | Iguais ao passo 1.6 |

## 4. Contratos

| # | Caso | Esperado |
|---|---|---|
| 4.1 | Contrato Price com taxa mensal, 1 veículo | Cronograma gerado; parcela fixa igual à contratada |
| 4.2 | Contrato SAC, 2 veículos (60% / 40%) | Parcela decrescente; percentuais somam 100% |
| 4.3 | Contrato com composição informada pelo credor (carnê) | A composição do credor prevalece |
| 4.4 | Contrato sem composição (só valor da parcela) | Aviso "sem composição"; nenhum juro estimado |
| 4.5 | Mesmo número de contrato para o mesmo credor | Recusado com "Já existe um contrato ativo com este número…" |
| 4.6 | Valores inválidos (percentual 0, 361 parcelas, cláusula vazia) | Mensagens em português; **nenhum** nome de tabela ou constraint na tela (E4-B1) |
| 4.7 | Trocar o veículo do contrato a partir de uma data | Vínculo antigo encerrado; novo começa na data |
| 4.8 | Veículo já vinculado a outro contrato no período | Recusado |

## 5. Pagamentos e estornos

| # | Caso | Esperado |
|---|---|---|
| 5.1 | Pagar parcela inteira | Parcela paga; saldo devedor cai pelo principal |
| 5.2 | Pagamento parcial em contrato que não permite | Recusado |
| 5.3 | Pagamento parcial permitido, discriminado pelo credor | Aplicação conforme o credor |
| 5.4 | Pagamento com encargos de atraso | Atraso registrado à parte |
| 5.5 | Estornar um pagamento | Parcela volta a aberta; o estorno aparece negativo no caixa |
| 5.6 | Estornar duas vezes o mesmo pagamento | Recusado ("já foi estornado") |
| 5.7 | Enviar comprovante (usuário com `financeiro:update`) | Arquivo anexado; abrir exige `financeiro:read` |
| 5.8 | Repetir o envio do mesmo pagamento (duplo clique) | Um único pagamento (idempotência) |

## 6. DRE e exportações

Com o período de um mês inteiro, sem filtros:

| # | Caso | Esperado |
|---|---|---|
| 6.1 | Card Resultado | Lucro Operacional **igual** ao passo 1.6; abaixo, juros e encargos, encargos de atraso e "Resultado após custos financeiros" |
| 6.2 | Painel "fora do resultado" | Amortização e pagamentos do período; não entram na despesa |
| 6.3 | Exportar **Excel** | Depois dos KPIs atuais: os 3 KPIs de financiamento; seção "Financiamentos" com juros, atraso, resultado, amortização, pagamentos e avisos |
| 6.4 | Exportar **PDF** | Mesmo conteúdo do Excel |
| 6.5 | Valores da exportação × tela | Iguais, centavo a centavo |
| 6.6 | Filtro de centro de custo | Tela e exportação mostram só o aviso, sem valores |
| 6.7 | Sem período (todo o histórico) | Tela e exportação pedem o período |
| 6.8 | Filtro de cliente, rota ou motorista | Só a parte rateada; aviso na tela e na exportação |
| 6.9 | Período cortando um mês ao meio | Aviso de mês parcial na tela e na exportação |
| 6.10 | Modo só custos | "Resultado após custos financeiros" = "—" |

## 7. Dashboard Executivo e exportações

| # | Caso | Esperado |
|---|---|---|
| 7.1 | Card "Financiamentos" | Posição atual (veículos, contratos, parcelas mensais, saldo devedor, vencidas, próximos 30 dias) e período (juros, atraso, amortização, custo por km, participação no custo da frota) |
| 7.2 | KPI "Contas a Pagar" com `financiamentos:read` | Título "Saldo em aberto — Contas a Pagar (sem financiamentos)"; valor **só** de Contas a Pagar, igual ao passo 1.6 (o financiamento fica no card próprio) |
| 7.2a | O mesmo KPI na exportação Excel e PDF | Mesmo rótulo "(sem financiamentos)" e mesmo valor da tela |
| 7.2b | "Contas a Pagar" do Executivo × do Dashboard Financeiro | Diferença = "a pagar" do financiamento (linha "Inclui Financiamento" do Financeiro); o Executivo deixa isso explícito no rótulo |
| 7.3 | Exportar Excel e PDF | Duas seções novas ao fim: "posição atual (não muda com o período)" e "no período", com os mesmos valores do card |
| 7.4 | Usuário sem `financiamentos:read` | Sem card; rótulo original "Saldo em aberto — Contas a Pagar"; exportação igual à de antes |

## 8. Consistência entre telas (M1)

Mesmo dia, sem filtros de período no Fluxo de Caixa:

| # | Conferência | Esperado |
|---|---|---|
| 8.1 | "A Pagar" do Fluxo de Caixa × "A Pagar" do Dashboard Financeiro | Iguais |
| 8.2 | "Saldo Projetado" do Fluxo × Dashboard Financeiro | Iguais |
| 8.3 | Linha "Inclui Financiamento" do Dashboard Financeiro | Soma das parcelas em aberto, vencidas e pagas no mês do módulo |
| 8.4 | Próximos vencimentos do Dashboard Financeiro | Parcelas do módulo misturadas por data, com link para o contrato |
| 8.5 | Custo financeiro do DRE (mês) × soma da rentabilidade por veículo no mesmo mês | Iguais, somando o custo dos meses sem veículo (regra da etapa 7) |
| 8.6 | Juros + amortização + atraso de uma parcela × valor pago | Iguais |
| 8.7 | Aba "Financiamento" do veículo × custo por veículo do módulo | Iguais |

## 9. Duplicidades e data de corte (M2)

Segue `procedimento-duplicidades.md` (opção 3: o módulo controla o contrato a partir da data de corte).

Preparar, **antes** de cadastrar o contrato, um contrato de 12 parcelas lançado à mão em Contas a Pagar, com veículo, todas no mesmo valor:

- parcelas 1 a 4 **pagas**, em meses já "fechados";
- parcela 5 **vencida e não paga**, em mês fechado;
- parcelas 6 a 12 **pendentes**, a partir do mês aberto.

Registrar o DRE e o Fluxo de Caixa dos meses das parcelas 1 a 5 (números de antes).

| # | Caso | Esperado |
|---|---|---|
| 9.1 | Rodar `financiamentos-pre-habilitacao-readonly.sql` | As 12 contas aparecem nas consultas 2 ou 3; nada é gravado (termina em `rollback`) |
| 9.2 | Escolher a data de corte pela regra do procedimento | Corte = vencimento da parcela 6 (primeira sem pagamento em mês aberto); a 5 fica antes do corte |
| 9.3 | Cadastrar o contrato a partir do corte | 7 parcelas no módulo, valor financiado = saldo na data de corte, vínculo começando no corte; **nenhum** pagamento registrado |
| 9.4 | Antes de cancelar: Fluxo de Caixa e Conciliação | Aviso no Fluxo; a planilha lista só as parcelas 6 a 12 (pendentes); nenhuma parcela anterior ao corte |
| 9.5 | Cancelar as contas 6 a 12 em Contas a Pagar | Somem do aviso e da planilha; contas 1 a 5 intactas |
| 9.6 | DRE dos meses das parcelas 1 a 5 | **Idêntico** aos números de antes; nenhum custo financeiro antes do corte |
| 9.7 | Fluxo de Caixa dos meses das parcelas 1 a 5 | Idêntico; a parcela 5 continua em aberto só em Contas a Pagar, **não** aparece como parcela vencida do módulo |
| 9.8 | Card e alerta de financiamento do Executivo | Sem parcelas vencidas do módulo (as anteriores ao corte não existem nele) |
| 9.9 | DRE a partir do corte | Só juros e encargos do módulo; a parcela inteira não é mais despesa |
| 9.10 | Contra-prova (só no ambiente isolado, depois desfazer): cadastrar um contrato **retroativo** com as parcelas 1 a 5 | DRE dos meses passados muda (juros somados) e as parcelas aparecem vencidas no Fluxo e no Executivo: confirma o risco que o procedimento evita |
| 9.11 | Usuário sem `financeiro:read` | Sem aviso e sem bloco na Conciliação |

## 10. Proteções de exclusão de veículo

| # | Caso | Esperado |
|---|---|---|
| 10.1 | Excluir veículo com vínculo vigente pela tela | Recusado com a mensagem de vínculo |
| 10.2 | O mesmo por SQL direto (`update vehicles set deleted_at = now()`) | Recusado pelo gatilho (23503) |
| 10.3 | Rodar `database/tests/vehicle-financing-116-concurrency.sh` no banco descartável | Cenários A e B ok |
| 10.4 | Rodar `database/tests/vehicle-financing-117-isolation.sh` no banco descartável | 7 casos ok |
| 10.5 | Excluir em `begin isolation level repeatable read` | Recusado (55000), pede o isolamento padrão |

## 11. Erros e mensagens (E4-B1 / E4-B2)

| # | Caso | Esperado |
|---|---|---|
| 11.1 | Forçar erro de leitura (ex.: revogar temporariamente o select da view de parcelas no ambiente isolado) | Tela mostra "Erro ao carregar … Tente de novo em instantes."; o detalhe aparece só no log do servidor |
| 11.2 | Violação de constraint vinda do banco | Mensagem em português; sem nome de tabela, coluna ou constraint |

## 12. Reset da empresa HML

| # | Caso | Esperado |
|---|---|---|
| 12.1 | Reset da empresa HML com contratos, parcelas e pagamentos | Dados do módulo apagados junto; nenhuma sobra |
| 12.2 | Linha em `company_enabled_modules` | Preservada (é configuração) |
| 12.3 | Outras empresas | Intactas |
| 12.4 | Depois do reset: DRE, Fluxo, Dashboards | Iguais a uma empresa recém-carregada |

## 13. Reversão (rollback)

No ambiente isolado, depois dos casos acima:

1. Remover a habilitação: `delete from public.company_enabled_modules where company_id = '<id HML>';`. Esperado: menu some; DRE, Dashboards, Fluxo e exportações voltam aos números sem o módulo.
2. Rodar `database/rollback/financiamentos-117.sql`. Esperado: função igual à da 116; ACL `{postgres=X/postgres}`.
3. Rodar `database/rollback/financiamentos-116.sql`. Esperado: view, funções e permissões iguais às de antes da 116.
4. Abrir o app: todas as telas funcionam (o código não depende da 116 nem da 117).

## 13a. Casos complementares

| # | Caso | Esperado |
|---|---|---|
| 13a.1 | Segunda empresa **sem** o módulo, no mesmo ambiente, depois de habilitar a primeira | Telas e exportações iguais às de antes; usuário de uma empresa não vê nada da outra |
| 13a.2 | Modo Master (Portal) atuando pela empresa habilitada | Mesmo comportamento de um membro com as mesmas permissões |
| 13a.3 | Usuário com `financeiro:read` e **sem** `financiamentos:read` | Fluxo de Caixa e Dashboard Financeiro sem financiamento, mas iguais entre si |
| 13a.4 | Pagamento parcial permitido | A linha em aberto no Fluxo = total da parcela − valor pago |
| 13a.5 | Parcela vencendo hoje, consultada entre 21h e meia-noite | Registrar o resultado (pendência B2 da etapa 5: a view de parcelas usa a data UTC) |
| 13a.6 | Contas a Pagar na empresa habilitada: criar, pagar e cancelar uma conta comum | Comportamento igual ao de antes |
| 13a.7 | Telas novas em 375 px e no modo escuro | Sem corte de texto; tabelas rolam na horizontal |
| 13a.8 | Volume: contar vínculos e veículos da empresa | Menos de 1.000 vínculos (E4-B5) e de 500 veículos (E4-B8), ou a correção feita antes |

## 14. Critérios de aceite

A homologação é aprovada quando:

1. Todos os casos das seções 2 a 13a estão "ok", com evidência.
2. **Nenhuma** tela ou exportação de empresa sem o módulo mudou (seções 2 e 13).
3. O Lucro Operacional do DRE é igual antes e depois de habilitar, e os meses anteriores à data de corte não mudam (seção 9).
4. Fluxo de Caixa e Dashboard Financeiro mostram o mesmo "A Pagar" e o mesmo "Saldo Projetado".
5. Exportações Excel e PDF trazem os mesmos valores da tela.
6. Nenhuma mensagem técnica (tabela, coluna, constraint, PostgREST) aparece na tela.
7. Rollback devolve o estado anterior.
8. As pendências bloqueantes de `pendencias-antes-da-habilitacao.md` estão resolvidas ou com decisão registrada.

Só depois disso, e com autorização expressa, segue o checklist de produção (seção 4 das pendências) e a habilitação da primeira empresa real.
