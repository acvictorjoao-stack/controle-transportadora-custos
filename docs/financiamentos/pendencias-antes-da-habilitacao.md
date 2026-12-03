# Financiamentos — pendências antes da habilitação

Registro único do que falta, do que foi resolvido e do que depende de decisão, antes de habilitar o módulo de financiamentos em **qualquer** empresa. Atualizado na etapa 8 (2026-12-03).

**Estado atual:**

- módulo desligado em todas as empresas;
- migration 115 aplicada em produção (2026-12-01);
- migrations 116 e 117 **não aplicadas** em nenhum ambiente além do PostgreSQL local descartável;
- o código na `main` funciona sem a 116 e sem a 117.

Legenda: ✅ resolvido · 🟡 decisão pendente · ⏳ registrado para depois (não bloqueia) · ⛔ bloqueia a habilitação.

## 1. Bloqueios da habilitação

| Item | Situação | Onde |
|---|---|---|
| Confirmação somente leitura de que o módulo segue desligado (0 linhas em `company_enabled_modules`) | ⛔ pendente com o usuário desde a etapa 6 | Rodar no painel do Supabase: `select * from public.company_enabled_modules;` |
| Migration 116 em produção (proteções do caixa, trava de exclusão, reset HML) | ⛔ não aplicada | Seção 4 |
| Migration 117 em produção (exclusão fora de READ COMMITTED) | ⛔ não aplicada; aplicar junto ou depois da 116 | Seção 4 |
| Homologação completa em ambiente isolado | ⛔ não executada; exige Docker ou projeto Supabase separado | `roteiro-homologacao.md` |
| Procedimento de duplicidades executado para a empresa | ⛔ por empresa | `procedimento-duplicidades.md` |
| Opção para contas manuais **pagas** (procedimento, passo 5) | 🟡 decisão do usuário | `procedimento-duplicidades.md` |

## 2. Pontos médios da etapa 5

| Item | Situação | Como foi resolvido |
|---|---|---|
| **M1** — Fluxo de Caixa e Dashboard Financeiro divergiam | ✅ etapa 8 | O Dashboard Financeiro recebe a mesma origem do Fluxo de Caixa, na mesma condição (módulo habilitado e `financiamentos:read`). Resumo, contagens, vencidas, pago no mês e próximos vencimentos usam a mesma view e a mesma regra. Uma linha abaixo dos cards mostra quanto do total vem do financiamento. Sem a condição, consultas e números são idênticos aos de antes (testado). |
| **M2** — saída em dobro com parcela lançada à mão em Contas a Pagar | ✅ ferramentas na etapa 8; 🟡 execução por empresa | SQL somente leitura de pré-habilitação, planilha de conferência na Conciliação, aviso no Fluxo de Caixa e o procedimento escrito. Nada é apagado automaticamente. |

**Observação sobre M1:** o KPI "Contas a Pagar" do **Dashboard Executivo** continua só com Contas a Pagar, de propósito. O financiamento aparece no card próprio "Financiamentos", com parcelas vencidas e próximos vencimentos. Somar os dois no mesmo KPI contaria a parcela duas vezes na leitura do card.

## 3. Pendências de segurança

| Item | Origem | Situação |
|---|---|---|
| Exclusão de veículo fora de READ COMMITTED com vínculo criado em paralelo | B1 da etapa 5 | ✅ migration 117 (recusa a exclusão em REPEATABLE READ e SERIALIZABLE na empresa que usa o módulo). Testada localmente: 7 casos; sem a 117, os casos 1 e 2 falham sempre. Reversão em `database/rollback/financiamentos-117.sql`. |
| Mensagem técnica de constraint do PostgreSQL chegava à tela | E4-B1 (etapa 4) | ✅ `mapFinancingRpcError`: o texto gerado pelo PostgreSQL vira mensagem conhecida (pelo nome da constraint) ou genérica. As mensagens escritas nas RPCs continuam. Um teste confere que nenhuma mensagem `raise exception` da 115 é confundida com texto técnico. |
| Erro de leitura mostrava o texto do PostgREST | E4-B2 (etapa 4) | ✅ `failFinancingRead`: o detalhe vai para o log do servidor; a tela recebe só o contexto ("Erro ao carregar o contrato. Tente de novo em instantes."). Vale para as consultas do módulo e para as de custo por veículo. |
| Aviso de bloqueio revela que existe financiamento a quem não tem `financiamentos:read` | B3 da etapa 5 | 🟡 aceito até aqui (o app já revelava). Mudar exigiria mensagem genérica no gatilho da 116. |
| Fail-closed bloqueia exclusão de veículo em qualquer empresa se a RPC falhar | B4 da etapa 5 | ✅ comportamento exigido pelo usuário. |

## 4. Aplicar 116 e 117 em produção (checklist)

Só com autorização expressa, nesta ordem:

1. Autorização expressa do usuário para cada migration.
2. Confirmação somente leitura de que o módulo está desligado (seção 1).
3. Conferir, só lendo, que produção não divergiu: view `financial_cash_flow_lines` igual à da 108, funções da 115 iguais às do repositório e reset igual ao da 104. Se divergir, a reversão da 116 não devolve o estado exato.
4. Backup (snapshot ou ponto de restauração) e janela tranquila: o gatilho da 116 trava `vehicles` por instantes.
5. Aplicar a 116 pela CLI do Supabase, ou no SQL Editor dentro de `begin; … commit;` (o arquivo não tem transação própria).
6. Conferência pós-aplicação da 116:
   - os totais do Fluxo de Caixa de algumas empresas iguais aos de antes;
   - o gatilho existe;
   - as permissões de `vehicle_financing_duplicate_candidates` estão certas.
7. Aplicar a 117 do mesmo jeito. Conferir que a função `vehicle_financing_guard_vehicle_soft_delete` tem a checagem de `transaction_isolation` e o ACL `{postgres=X/postgres}`.
8. Guardar `database/rollback/financiamentos-117.sql` e `financiamentos-116.sql`. Para reverter, a 117 sai antes da 116. Nenhuma reversão exige voltar o deploy.

## 5. Achados baixos da etapa 4 (E4-B1 a E4-B9)

Os de segurança foram tratados na etapa 8. Os demais **não foram alterados**: seguem aguardando sua decisão, como combinado.

| # | Achado | Situação |
|---|---|---|
| E4-B1 | Constraint do banco com mensagem técnica | ✅ etapa 8 |
| E4-B2 | Erro de leitura com texto do PostgREST | ✅ etapa 8 |
| E4-B3 | Total da parcela vem do cliente na conferência da composição (o banco confere a soma) | 🟡 aguardando decisão |
| E4-B4 | Comprovante enviado antes da RPC: arquivo órfão se o registro falhar | 🟡 aguardando decisão |
| E4-B5 | Vínculos de veículo lidos com limite de 1.000 linhas | 🟡 aguardando decisão |
| E4-B6 | Lista e visão geral leem todas as parcelas e pagamentos a cada acesso | 🟡 aguardando decisão (desempenho) |
| E4-B7 | Uma RPC a mais (`company_module_enabled`) em toda página | 🟡 aguardando decisão (desempenho) |
| E4-B8 | Seleção de veículos limitada a 500 | 🟡 aguardando decisão |
| E4-B9 | Data de pagamento futura e estorno anterior ao pagamento aceitos | 🟡 aguardando decisão (regra no banco só com migration) |

## 6. Achados baixos da etapa 5

| # | Achado | Situação |
|---|---|---|
| B1 | Corrida em REPEATABLE READ | ✅ migration 117 |
| B2 | "Vencida" pode divergir perto da meia-noite (view da 115 usa a data UTC; o caixa usa São Paulo, das 21h à meia-noite) | ⏳ registrado; corrigir exige migration na view de parcelas |
| B3 | Mensagem de bloqueio revela que existe financiamento | 🟡 ver seção 3 |
| B4 | Fail-closed vale para todas as empresas | ✅ comportamento exigido |
| B5 | Uma RPC a mais no Fluxo de Caixa e na Conciliação | ⏳ desempenho |
| B6 | Scripts de diagnóstico (`fase-1-consistency-sql-editor.sql`, `fase1-etapa0-diagnostico-readonly.ts`) leem a view inteira e contariam o financiamento | ⏳ ajustar antes de usar esses scripts numa empresa habilitada |
| B7 | Heurística de duplicidade; aviso "pode haver mais" com exatamente 500; acentos do comentário do reset | ⏳ registrado; a heurística está documentada no procedimento |

## 7. Achados da etapa 7 ainda abertos

| # | Achado | Situação |
|---|---|---|
| B3 | Leitura de viagens sem contratos, com centro de custo ou sem período; leitura repetida no Dashboard | ⏳ desempenho futuro (decisão de 2026-12-02) |
| B7 | Saldo devedor inflado com contratos quitados/renegociados ou parcelas canceladas | ⏳ latente; rever quando quitação e renegociação existirem |
| M2 (etapa 7) | Exportações sem financiamento | ✅ etapa 8 (DRE e Dashboard Executivo) |

## 8. Fora do escopo desta etapa

- Exportações das rentabilidades (por veículo e por viagem) ainda não trazem as colunas de financiamento da etapa 6.
- O alerta de parcelas vencidas do Dashboard não é exportado. Os alertas atuais também não são.
- A ação de estorno de conta a pagar (`reverseFinancialEntryAction`) não tem botão na tela (ver procedimento, passo 5).
