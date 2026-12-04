# Relatório de Auditoria — Arquitetura Operacional (03/12/2026)

Branch: `feat/arquitetura-operacional`, a partir de `0d59f1a`. Checkpoint: tag `checkpoint-pre-auditoria-20261203`.

## 1. Diagnóstico

O sistema funcionava bem enquanto a API da Anthropic respondia. A análise do código mostrou que qualquer falha de IA, como crédito, sobrecarga ou chave, travava todo o trabalho inteligente. Mostrou também que vários processos dependiam de estado em memória, perdido a cada restart ou deploy. A camada de execução (publicar, aprovar, pausar campanha) já era independente da IA, mas tinha dois riscos de duplicação de ação externa.

## 2. Problemas encontrados e corrigidos

| # | Severidade | Problema | Onde (antes) | Correção |
|---|---|---|---|---|
| 1 | **Crítica** | Dependência total da Anthropic: sem crédito, todo o time parava | `src/agent.js` (`chamarIA`, `iaStatus`) | Gerente de provedores com fallback Anthropic → OpenAI → Gemini (`src/ia/`) |
| 2 | **Crítica** | Publicação podia duplicar se o processo caísse durante a chamada à Meta | `src/content.js` (tick de publicação) | Marcador `publicando` gravado antes da rede; marcador velho vira `incerto` e nunca é repetido sozinho |
| 3 | **Alta** | Corrida na aprovação: dois cliques executavam a ação externa 2× | `src/guardrails.js` (decidir/executar) | `executing` gravado de forma síncrona antes do primeiro `await`; recuperação de `executing` órfão no boot |
| 4 | **Alta** | Qualquer erro de IA bloqueava toda a IA por 10 min (flag em memória, sem distinguir o tipo de erro) | `src/agent.js` (`marcarIA`) | Disjuntor por provedor, persistido, com classificação de erro e meio-aberto |
| 5 | **Alta** | Uso de IA nunca atribuído ao tenant do assinante, então os tetos dos assinantes não valiam | `src/agent.js` → `src/saas/uso.js` | Tenant resolvido por `projetoDoCliente` em cada chamada |
| 6 | **Alta** | Pedidos pendentes só eram retomados às 07:00 ou no restart (`atenderQuandoLivre` em memória) | `src/server.js` | Fila persistente com retry, backoff, DLQ e recuperação |
| 7 | **Média** | Rotina diária rodava de novo a cada restart (flag em memória) | `src/server.js` | `settings.rotina_diaria_ultima` persistido |
| 8 | **Média** | Erros transitórios de publicação (5xx, rede) viravam erro definitivo | `src/content.js` | Backoff com até 5 tentativas; token expirado vira `erro` com `token_expirado` e gera alerta |
| 9 | **Média** | **Carrossel errado:** o briefing inteiro ia para o prompt de cada lâmina, que saíam repetidas ou misturadas | `src/agent.js` (geração de arte de carrossel) | `laminasDoBriefing` (regex, sem IA), com `laminasPorIA` como reserva; cada lâmina recebe só estilo e conteúdo próprio; recriação automática dos afetados |
| 10 | **Média** | Chat respondia 500 quando a IA falhava | `src/agent.js` (chat) | Mensagem clara e lista dos comandos que funcionam sem IA |
| 11 | **Baixa** | Nenhuma visibilidade do estado operacional nem alertas preventivos | — | Área Saúde Operacional e `src/alertas.js` |

## 3. Arquivos

**Novos:**

- `src/ia/adaptadores.js`
- `src/ia/gerente.js`
- `src/fila.js`
- `src/tarefas.js`
- `src/alertas.js`
- `src/saude.js`
- `test/provedores.js`
- `test/fila.js`
- `test/operacional.js`
- `README.md` e `docs/*.md` (7 documentos)

**Alterados:**

- Código: `src/agent.js`, `src/content.js`, `src/guardrails.js`, `src/server.js`, `src/store.js`, `src/config.js`, `src/saas/uso.js`, `src/segmentacao.js`, `src/vendas.js`
- Painel: `public/index.html` (nova aba Saúde Operacional)
- Testes e configuração: `test/content.js`, `package.json` (script de teste), `.env.example`, `render.yaml` (somente variáveis novas, sem mudança de plano)

## 4. Dependências novas

**Nenhuma.** OpenAI e Gemini são chamados via `fetch` nativo do Node 24.

## 5. Variáveis de ambiente

Veja `docs/DEPLOYMENT.md` e `.env.example`. Todas as variáveis novas são opcionais; sem elas, o comportamento é igual ao de antes, com fallback desligado se não houver outra chave.

## 6. Migrações

Não há migração de banco. Os campos `fila`, `ia` e `incidentes` são adicionados ao blob existente por `normalize()`, de forma aditiva e reversível.

## 7. Testes

`npm test`: **739 verificações, todas passando** (03/12/2026). Os cenários obrigatórios cobertos:

1. Provedor principal sem crédito → fallback para o secundário (ponta a ponta, servidor real e provedores simulados).
2. Todos os provedores fora → tarefa em `aguardando_ia`, sem consumir tentativas, retomada quando um provedor volta.
3. Retry com backoff para falha transitória; 3 falhas seguidas abrem o disjuntor.
4. Disjuntor meio-aberto deixa passar uma única chamada de teste; troca de chave fecha o disjuntor.
5. Teto mensal por cliente e global bloqueia a chamada (`orcamento`).
6. Custo registrado por tenant, por provedor e por dia.
7. Cache de resposta só sem ferramentas.
8. Idempotência na fila: mesma chave, mesma tarefa.
9. Reinício do servidor: as tarefas persistem e são recuperadas.
10. Falhas esgotadas vão para `falhou` (DLQ) e podem ser reprocessadas.
11. Timeout da tarefa vira falha registrada.
12. Publicação não duplica após um crash (marcador `publicando` → `incerto`).
13. Erro temporário da Meta volta para a fila com backoff.
14. Corrida de aprovação: a ação executa só uma vez.
15. O agente não usa ferramenta fora da sua permissão (`meta_ajustar_orcamento` recusada).
16. Dois clientes simultâneos não misturam dados.
17. Assinante recebe 403 nas rotas de saúde; sem login, 401.
18. Pausa de emergência e pausa por agente.
19. Ações administrativas: reprocessar, cancelar, testar e resetar provedor.
20. Camada de execução funciona sem nenhuma chave de IA.

**Não executados:** testes de carga, testes contra APIs reais (Meta, Google, OpenAI, Gemini) e testes no ambiente do Render. Isso exige credenciais reais e autorização.

## 8. Pendências (honestas)

- **Autonomia níveis 3–4** não habilitados. A aprovação humana segue obrigatória para escrita externa.
- **Estado em blob único:** exige uma instância e mantém o worker no processo web. A migração para tabelas por entidade é o próximo passo para escalar.
- **Integrações não implementadas:** TikTok, Google Analytics, CRM externo.
- **Integrações configuradas mas não validadas** em produção nesta auditoria. O painel mostra isso explicitamente.
- **Carrossel errado em produção:** a correção do prompt está feita e a recriação é enfileirada automaticamente no primeiro boot. Só acontece de fato com `OPENAI_API_KEY` válida e `DRY_RUN=false`, e o resultado precisa ser conferido e aprovado no painel.
- Rate-limit por IP na API e rotação automática de tokens.

## 9. Limitações externas

- Os provedores de IA cobram por uso e precisam de crédito próprio. O fallback só ajuda se pelo menos uma segunda chave estiver configurada e com saldo.
- Tokens da Meta e do LinkedIn expiram e exigem uma ação humana para renovar.
- O plano starter do Render tem uma instância e o disco persistente impede deploy sem downtime.

## 10. Estimativa de custo de IA

Pela tabela de preços configurada em `src/saas/uso.js` (US$ por milhão de tokens; **confirme os valores atuais nos sites dos provedores**), um pedido típico do Hugo com cerca de 30 mil tokens de entrada e 4 mil de saída custa:

| Modelo | Custo estimado |
|---|---|
| claude-sonnet-5-5 | ≈ US$ 0,10 |
| gpt-5 | ≈ US$ 0,08 |
| gemini-2.5-pro | ≈ US$ 0,08 |
| Modelos "simples" (haiku / gpt-5-mini / flash) | ≈ US$ 0,005–0,02 |

O fallback não aumenta o custo: só um provedor responde cada chamada. Use os tetos `AI_CLIENT_MONTHLY_CAP_USD` e `AI_GLOBAL_MONTHLY_CAP_USD` para limitar o gasto.

## 11. Riscos

- A tradução de mensagens e ferramentas entre formatos pode ter diferenças de comportamento entre modelos. Coberta por testes com provedores simulados, mas não validada contra as APIs reais.
- Os preços na tabela podem desatualizar, e o custo exibido é sempre uma estimativa.
- Publicações em `incerto` exigem conferência humana. É uma escolha deliberada: preferir não duplicar a publicar duas vezes.

## 12. Deploy e rollback

Veja `docs/DEPLOYMENT.md`. Resumo: merge na `main`, autoDeploy, conferir `/health` e a aba Saúde Operacional. Para voltar, use o Rollback no Render: os dados são compatíveis com a versão anterior.
