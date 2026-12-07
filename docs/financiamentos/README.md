# Financiamentos de veículos — documentação

## Para implantar e operar

| Documento | Para quem | Conteúdo |
|---|---|---|
| [checklist-implantacao.md](checklist-implantacao.md) | Implantação | Passo a passo para cada nova empresa |
| [ativacao-e-desativacao.md](ativacao-e-desativacao.md) | Suporte / implantação | Pré-requisitos, SQL de ativação e desativação, conferências antes e depois |
| [permissoes.md](permissoes.md) | Administrador do cliente / suporte | Permissões, papéis padrão e o que cada papel vê |
| [procedimento-duplicidades.md](procedimento-duplicidades.md) | Implantação / financeiro do cliente | Data de corte e prevenção de saída em dobro com Contas a Pagar |
| [manual-contratos.md](manual-contratos.md) | Usuário | Cadastro, edição, troca de veículos e cancelamento |
| [manual-pagamentos-e-estornos.md](manual-pagamentos-e-estornos.md) | Usuário | Pagamentos (total e parcial), estornos e vencidas |
| [indicadores.md](indicadores.md) | Usuário / gestor | Significado e cálculo de cada indicador |

## Técnicos

| Documento | Conteúdo |
|---|---|
| [pendencias-antes-da-habilitacao.md](pendencias-antes-da-habilitacao.md) | Pendências e achados das auditorias |
| [roteiro-homologacao.md](roteiro-homologacao.md) | Roteiro de homologação em ambiente isolado |

| Migration | Reversão | Teste (PostgreSQL local) |
|---|---|---|
| `115_vehicle_financing.sql` | `database/rollback/financiamentos-115.sql` | `database/tests/vehicle-financing.sql` |
| `116_vehicle_financing_cash_flow_protections.sql` | `database/rollback/financiamentos-116.sql` | `database/tests/vehicle-financing-116.sql` |
| `117_vehicle_financing_soft_delete_isolation.sql` | `database/rollback/financiamentos-117.sql` | `database/tests/vehicle-financing-117-isolation.sh` |
| `118_vehicle_financing_commercial_readiness.sql` | `database/rollback/financiamentos-118.sql` | `database/tests/vehicle-financing-118.sql` |
