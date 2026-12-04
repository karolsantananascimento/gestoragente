# Provedores de IA

Toda chamada de IA passa por `src/ia/gerente.js` (`gerar(req, {origem, cliente, tenantId})`). Nenhum módulo chama SDK de provedor diretamente.

## Provedores suportados

| Id | Chave | Modelos (simples / médio / complexo) — padrão |
|---|---|---|
| `anthropic` | `ANTHROPIC_API_KEY` | `ANTHROPIC_MODEL_SIMPLES` (claude-haiku-5-5) / `ANTHROPIC_MODEL` / `ANTHROPIC_MODEL_COMPLEXO` |
| `openai` | `OPENAI_API_KEY` (também usada pelo Luiz para imagens) | `OPENAI_MODEL_SIMPLES` (gpt-5-mini) / `OPENAI_MODEL` (gpt-5) / `OPENAI_MODEL_COMPLEXO` |
| `gemini` | `GEMINI_API_KEY` | `GEMINI_MODEL_SIMPLES` (gemini-2.5-flash) / `GEMINI_MODEL` (gemini-2.5-pro) / `GEMINI_MODEL_COMPLEXO` |

O formato canônico das mensagens é o da Anthropic (blocos text / tool_use / tool_result). Os adaptadores traduzem para OpenAI Chat Completions e Gemini generateContent, incluindo ferramentas (function calling). `OPENAI_TEXT=false` deixa a chave OpenAI só para imagens.

## Ordem e roteamento

1. `AI_PROVIDERS` define os provedores autorizados e a ordem (padrão `anthropic,openai,gemini`).
2. No painel (Saúde Operacional → Provedores) é possível escolher o provedor preferido, a ordem, desabilitar um provedor e ligar "priorizar custo".
3. **Complexidade:** cada chamada declara `simples | medio | complexo` e o gerente escolhe o modelo correspondente no provedor da vez. Exemplo: escolher as lâminas de um carrossel usa `simples`; planejar a semana usa `complexo`.

## Resiliência

- **Retry:** `AI_RETRIES` (padrão 2) com backoff exponencial a partir de `AI_BACKOFF_MS`, apenas para erros transitórios (`sobrecarga`, `servidor`, `timeout`, `rede`).
- **Classificação de erro:** `credito`, `auth`, `rate_limit`, `sobrecarga`, `servidor`, `timeout`, `rede`, `modelo`, `requisicao`, `desconhecido`.
- **Disjuntor (circuit breaker), persistido em `store.ia.circuitos`:**
  - **Abre** por `credito` (`AI_CB_CREDITO_MIN`, 30 min), `auth` (`AI_CB_AUTH_MIN`, 360 min), `rate_limit` e `modelo`, ou depois de 3 falhas transitórias seguidas.
  - **Meio-aberto:** quando o prazo vence, deixa passar uma única chamada de teste.
  - **Fecha** imediatamente se a chave do provedor mudar, comparando a impressão digital (SHA-256) da chave.
- **Fallback:** se um provedor falhar ou estiver com o disjuntor aberto, o gerente tenta o próximo. Cada troca vira um evento visível no painel.
- **Sem provedor:** lança `SemProvedorError` (`code: 'sem_ia'`). A fila converte em `aguardando_ia` e o chat responde com uma mensagem clara em vez de erro 500.

## Orçamento e custo

- Preços por milhão de tokens em `src/saas/uso.js` (sobrescreva com `AI_PRICES_JSON`). Custos são **estimados** a partir dos tokens informados pelo provedor.
- Uso registrado por tenant, provedor e dia (`por_provedor`, `por_dia`).
- Tetos mensais: `AI_CLIENT_MONTHLY_CAP_USD` (por tenant) e `AI_GLOBAL_MONTHLY_CAP_USD`, editáveis no painel. Estourou → `OrcamentoError` (`code: 'orcamento'`), e a tarefa fica parada com motivo `limite`.
- Alertas em 70/85/95% do teto (configuráveis).
- **Cache de respostas:** só para chamadas sem ferramentas que pedem `cache: true`, com validade de `AI_RESPONSE_CACHE_MIN`. Na Anthropic, o prompt caching de sistema continua ativo (`AI_CACHE`).

## Operação

- Testar um provedor: `POST /api/saude/ia/:id/testar` (faz uma chamada mínima).
- Fechar o disjuntor manualmente: `POST /api/saude/ia/:id/resetar`.
- Configurar: `PUT /api/saude/ia` com `{preferido, ordem, desabilitados, priorizar_custo, teto_cliente_usd, teto_global_usd}`.
