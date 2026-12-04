# Deploy (Render)

O serviço continua o mesmo: web `traffic-agent`, plano starter, disco de 1 GB em `/var/data`, health check em `/health`. **Nenhuma mudança de plano é necessária.**

## Passo a passo

1. Faça merge da branch `feat/arquitetura-operacional` na `main`. O autoDeploy publica a nova versão.
2. Variáveis **novas** (todas opcionais, configure no painel do Render):
   - `GEMINI_API_KEY`: terceiro provedor de IA.
   - `AI_PROVIDERS`: padrão `anthropic,openai,gemini`.
   - `AI_CLIENT_MONTHLY_CAP_USD` e `AI_GLOBAL_MONTHLY_CAP_USD`: tetos mensais de IA.
   - `ALERT_EMAIL`: destino dos incidentes críticos (usa o `RESEND_API_KEY` existente).
   - `WORKER_CONCURRENCY` (4) e `WORKER_INTERVAL_MS` (5000).
   - Opcionais: `OPENAI_MODEL*`, `GEMINI_MODEL*`, `ANTHROPIC_MODEL_SIMPLES`, `AI_TIMEOUT_MS`, `AI_RETRIES`, `AI_BACKOFF_MS`.
3. Depois do deploy, confira:
   - `GET /health` responde `{"ok":true,"worker":"ok","ia":"ok"}` (`ia: "sem_provedor"` se nenhuma chave de IA estiver configurada).
   - Painel → Saúde Operacional: o status geral não deve ficar "indisponível".
   - Testar cada provedor configurado pelo botão Testar.
4. Mantenha **uma instância**. O estado é um blob único; veja ARCHITECTURE.md.

## Migrações

Não há migração de esquema. Os novos campos (`fila`, `ia`, `incidentes`) são criados por `normalize()` no blob existente, de forma aditiva e compatível com a versão anterior, que simplesmente os ignora.

## Rollback

1. No Render: Deploys → escolha o deploy anterior → **Rollback**. Outra opção é reverter o merge na `main`.
2. Os dados continuam compatíveis: a versão anterior ignora `fila`, `ia` e `incidentes`.
3. Tag de checkpoint local anterior à auditoria: `checkpoint-pre-auditoria-20261203`.
4. Ao voltar, os pedidos que estavam na fila não são executados pela versão antiga. Voltam a ser tratados no próximo deploy desta versão.
