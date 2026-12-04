# Arquitetura — Gestor Agent

## Visão geral

Um único serviço Node 24 (Express, ESM) no Render. Ele serve o painel (`public/index.html`), a API, o endpoint MCP e roda o **worker de tarefas** no mesmo processo.

```
Navegador (painel / portal)
        │  HTTPS
        ▼
┌──────────────────────── serviço web (src/server.js) ───────────────────────┐
│ Rotas /api/*  ──►  camada de execução (sem IA)                             │
│   content.js · guardrails.js · vendas.js · adapters/* (Meta, Google, IG…) │
│                                                                            │
│ Fila persistente (src/fila.js) ◄── enfileirar(pedidos, recriação, …)       │
│   worker (ciclo 5 s) ──► handlers (src/tarefas.js) ──► agentes (agent.js)  │
│                                                   │                        │
│                                                   ▼                        │
│                      Gerente de Provedores de IA (src/ia/gerente.js)       │
│                      Anthropic → OpenAI → Gemini (adaptadores.js)          │
│                                                                            │
│ Alertas (src/alertas.js, a cada 60 s) · Saúde (src/saude.js)               │
└──────────────────────────────┬─────────────────────────────────────────────┘
                               ▼
              Estado: Postgres (`app_state`) ou DATA_DIR/store.json
```

## Camadas

| Camada | Arquivos | Depende de IA? |
|---|---|---|
| Execução (publicar, agendar, aprovar, pausar campanha, orçamento, leads) | `content.js`, `guardrails.js`, `vendas.js`, `adapters/*` | **Não** |
| Orquestração (fila, worker, recuperação, idempotência) | `fila.js`, `tarefas.js` | Não |
| Inteligência (planejar, escrever, decidir lâminas, chat) | `agent.js` via `ia/gerente.js` | Sim, com fallback |
| Observabilidade | `saude.js`, `alertas.js`, `saas/uso.js` | Não |

Se todos os provedores de IA caírem, publicações já aprovadas, agendamentos, aprovações, pausas e o funil de vendas (roteiro de reserva) continuam. As tarefas que precisam de IA ficam em `aguardando_ia` sem consumir tentativas e voltam sozinhas quando um provedor responde.

## Antes × depois

| Tema | Antes | Depois |
|---|---|---|
| IA | Só Anthropic; qualquer erro bloqueava toda a IA por 10 min (estado em memória) | Gerente com 3 provedores, fallback, retry com backoff, disjuntor persistido por provedor |
| Custo | Todo uso atribuído ao projeto `principal` | Uso por tenant, por provedor e por dia; tetos por cliente e global |
| Pedidos | `atenderQuandoLivre` em memória; só tentava de novo às 07:00 ou ao reiniciar | Fila persistente com estados, prioridades, retry, DLQ e recuperação no boot |
| Rotina diária | Flag "já rodou" em memória (repetia a cada restart) | `settings.rotina_diaria_ultima` persistido |
| Publicação | Crash no meio da chamada podia duplicar; sem retry para erro transitório | Marcador `publicando` gravado antes da rede; marcador velho vira `incerto`; backoff para erros transitórios |
| Aprovação | Dois cliques simultâneos podiam executar 2× | Status `executing` gravado antes do primeiro `await`; ações deixadas em `executing` no boot viram `uncertain` |
| Carrossel | O briefing inteiro ia para cada lâmina (lâminas repetidas) | Lâminas extraídas do briefing (regex, sem IA, com fallback por IA); cada imagem recebe só o próprio conteúdo |
| Visibilidade | Nenhuma | Área "Saúde Operacional" + alertas deduplicados + e-mail para incidentes críticos |

## Estados de tarefa

`pendente → em_execucao → concluida`, com os desvios `agendada`, `em_planejamento`, `aguardando_aprovacao`, `aguardando_integracao`, `aguardando_ia`, `nova_tentativa`, `falhou` (DLQ, reprocessável), `cancelada`.

- **Idempotência:** `chave` única por tarefa ativa (ex.: `pedidos:disco:abertos`). Enfileirar duas vezes devolve a mesma tarefa.
- **Lease:** cada execução grava `boot` + `lease_ate`. No boot, tarefas de outro processo são recuperadas: tarefas idempotentes voltam para `nova_tentativa`; as não idempotentes passam por `verificar()` ou ficam marcadas como incertas para revisão humana.
- **Concorrência:** limite global (`WORKER_CONCURRENCY`), por tipo e 1 por cliente+tipo (sem duas execuções do mesmo cliente ao mesmo tempo).

## Limitação conhecida (dívida técnica)

Todo o estado é um blob JSON único (`app_state`). Dois processos escrevendo ao mesmo tempo sobrescreveriam um ao outro. Por isso o worker roda **dentro** do processo web, e o serviço deve ter **uma instância**. Para escalar horizontalmente, o próximo passo é migrar fila, conteúdo e auditoria para tabelas próprias (fila com `SELECT … FOR UPDATE SKIP LOCKED`) e então separar um Background Worker no Render.
