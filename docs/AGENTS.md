# Agentes

| Agente | Função | Executa via | Precisa de IA? | Escrita externa |
|---|---|---|---|---|
| Hugo | Planejamento, pedidos, textos, chat | fila `pedidos.atender` | Sim (fallback entre provedores) | Nunca direta: propõe ações que exigem aprovação |
| Luiz | Design / artes / carrossel | fila `criativo.recriar` e fluxo de conteúdo | Imagem: OpenAI; lâminas: regex, com IA como reserva | Não |
| Vítor | Vídeo (render automático) | worker de render (`docs/RENDER.md`) | Roteiro sim, render não | Não |
| Mariana | Publicação (Instagram, Facebook, LinkedIn) | tick de conteúdo | **Não** | Sim, somente conteúdo aprovado e agendado |
| Camila | Tráfego pago (Meta, Google, LinkedIn Ads) | ações com aprovação (`guardrails.js`) | Análise sim, execução não | Sim, somente após aprovação humana e dentro dos tetos |
| Felipe | Vendas / WhatsApp | tick de vendas + webhook | Opcional: sem IA usa o roteiro de reserva | Mensagens apenas para leads com consentimento |

## Governança

- **Nível de autonomia atual: 2 (propõe; o humano aprova).** Toda escrita em plataforma externa (orçamento, ativação, publicação) exige aprovação ou agendamento feito por um humano. Os níveis 3 e 4 (execução automática dentro de limites) **não estão habilitados** e ficam documentados como evolução futura.
- **Ferramentas por agente:** o Hugo tenta usar ferramentas fora da sua lista, como `meta_ajustar_orcamento`, e elas são recusadas (coberto pelo teste `test/operacional.js`).
- **Tetos no código:** `MAX_DAILY_BUDGET_BRL`, `MAX_BUDGET_INCREASE_PCT` e `MAX_ACTIVATIONS_PER_DAY` valem mesmo se a IA pedir outra coisa.
- **Pausa por agente:** `POST /api/saude/agentes/:id/pausar` e `/retomar`. Um agente pausado não pega tarefas novas. Mariana pausada não publica; Felipe pausado não envia.
- **Pausa de emergência:** `POST /api/saude/emergencia` com `{ativa: true}` para o worker, as publicações, os envios e a execução de aprovações. Nada é perdido: as tarefas ficam na fila.
- **Auditoria:** aprovações, execuções, pausas, mudanças de provedor e reprocessamentos ficam registrados (`store.audit`, eventos de IA, histórico de incidentes).
