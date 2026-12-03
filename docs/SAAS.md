# Gestor Agent como SaaS — pré-estrutura

Este documento diz o que já está pronto no código para virar SaaS e o que falta, na ordem.

## O que já existe

| Peça | Onde | O que faz hoje |
|---|---|---|
| Empresas (tenants) | `src/saas/tenants.js` | Cria a empresa "principal", dona de todos os clientes e usuários. Todo usuário tem `tenant_id`. O login (`requireUser`) já coloca `req.tenant` em toda requisição autenticada. |
| Planos | `src/saas/planos.js` | Starter, Pro e Agência, com preço, limite de clientes e usuários e teto de IA. O plano "interno" não tem teto. |
| Medição de IA | `src/saas/uso.js` | Toda chamada à IA passa por `chamarIA` (`src/agent.js`) e grava tokens e custo por empresa, mês, área (chat, Hugo, Felipe…) e cliente. |
| Teto de IA | `limiteIA()` | Quando o gasto do mês passa do teto, o chat e o Hugo param com aviso; os comandos fixos continuam funcionando. |
| Painel | Configurações → "Consumo de IA e segundo cérebro" | Gasto do mês, quanto veio do cache e por área. Rota: `GET /api/saas/uso`. |
| Segundo cérebro | `cerebro/` + `src/cerebro.js` | Skills por agente (cofre Obsidian) e memórias por cliente. |
| Esquema do banco alvo | `db/schema-saas.sql` | Tabelas com `tenant_id` e RLS, prontas para a migração (ainda não aplicadas). |

## Variáveis de ambiente novas

| Variável | Padrão | Para quê |
|---|---|---|
| `AI_EFFORT` | `medium` | Esforço de raciocínio do chat (`low` gasta menos). |
| `AI_EFFORT_AUTO` | `medium` | Esforço do Hugo automático. |
| `ANTHROPIC_MODEL_AUTO` | o principal | Modelo do Hugo automático. |
| `AI_MODEL_FELIPE` | o principal | Modelo do Felipe; `claude-haiku-5-5` corta muito o custo das conversas. |
| `AI_MODEL_RAPIDO` | `claude-haiku-5-5` | Tarefas simples de extração (segmentação de público). |
| `AI_TOOL_SEARCH` | ligado | `false` volta a mandar todas as ferramentas em toda chamada do chat. |
| `AI_CACHE` | ligado | `false` desliga o cache de prompt. |
| `AI_TOOL_RESULT_MAX` | `12000` | Corte, em caracteres, do resultado de cada ferramenta. |
| `AI_MONTHLY_CAP_USD` | sem teto | Teto de gasto com IA no mês para a empresa principal. |
| `SAAS_PLANO` / `SAAS_NOME` | `interno` | Plano e nome da empresa principal. |

Se a API recusar algum recurso de economia (erro 400), ele é desligado sozinho e a chamada é refeita sem ele; aparece no log como `[ia] a API recusou …`.

## O que falta, na ordem

1. **Banco por tabelas** (`db/schema-saas.sql`): script que copia o `app_state` para as tabelas e troca o `store.js` coleção por coleção. É o que tira o limite de ~25–30 clientes.
2. **Filtrar tudo por empresa**: cada rota usa `req.tenant.id`; liga o RLS no Postgres.
3. **Fila e worker** (tabela `jobs` ou pg-boss): rotina das 07h, agendamentos e Felipe saem do `setInterval`, e dá para ter mais de um servidor.
4. **Cadastro de agência e cobrança** (Stripe ou Asaas): ao pagar, cria o tenant com o plano; inadimplência bloqueia a IA.
5. **Conexões por agência**: cada agência conecta a própria Meta, Google e LinkedIn (OAuth) — pedir a revisão dos apps cedo, leva semanas.
6. **Imagens fora do banco** (R2/S3) e **monitoramento** (Sentry, backups).
7. **Memórias no banco com busca em português** (`memorias` + índice GIN) quando passar de alguns milhares.
