# Operação

## Painel "Saúde Operacional"

Endereço: `/{cliente}/saude-operacional`, visível somente para a superadmin. Mostra:

- **Status geral:** operacional, limitado, instável ou indisponível, e os incidentes abertos.
- **Componentes:** backend, banco (com latência do ping), worker (último ciclo), filas (atraso máximo), provedores de IA.
- **Provedores de IA:** situação, motivo, latência, chamadas e erros, último sucesso, trocas de provedor. Botões Testar e Resetar.
- **Fila:** filtro por estado. As tarefas com falha podem ser reprocessadas e as abertas podem ser canceladas.
- **Agentes:** última execução, pendências e falhas, botão Pausar/Retomar.
- **Integrações:** classificação honesta por integração:
  - `operacional_validada`
  - `parcial`
  - `configurada_nao_validada`
  - `dependente_autorizacao`
  - `indisponivel`
  - `nao_implementada`

  TikTok, Google Analytics e CRM externo estão como **não implementadas**.
- **Custos:** mês atual, por provedor e por projeto, mais os tetos.
- **Limites de alerta** e **logs** (com segredos mascarados).

## Alertas

`src/alertas.js` avalia a cada 60 s. Cada condição tem uma chave e é **deduplicada**: abre uma vez, atualiza enquanto durar e fecha sozinha quando a condição some.

O que gera alerta:

- **IA:** crédito esgotado, autenticação, instabilidade, nenhum provedor disponível.
- **Orçamento:** consumo acima de 70/85/95% do teto; consumo anormal (mais de 3× a média diária).
- **Worker e fila:** worker parado, fila congestionada, tarefas com falha.
- **Publicação:** token expirado, publicação incerta ou com falha, publicação atrasada mais de 30 min.
- **Outros:** ações incertas, emergência ativa.

Incidentes críticos geram e-mail via Resend para `ALERT_EMAIL`, com nova notificação depois de `ALERT_RENOTIFY_H` horas (padrão 24).

## Procedimentos

| Situação | O que fazer |
|---|---|
| "IA sem crédito" | Recarregue o provedor ou configure outra chave (`OPENAI_API_KEY` / `GEMINI_API_KEY`). Trocar a chave fecha o disjuntor automaticamente. As tarefas em `aguardando_ia` retomam sozinhas. |
| Publicação `incerto` | Confira no Instagram ou Facebook se o post saiu. Se não saiu, use "Publicar agora" ou reagende. Se saiu, marque como publicada. O sistema **não** repete sozinho para não duplicar. |
| Ação de tráfego `uncertain` | O servidor reiniciou no meio da execução. Confira no Gerenciador de Anúncios antes de aprovar de novo. |
| Tarefa em `falhou` | Leia o erro no painel, corrija a causa e clique em Reprocessar. |
| Algo saindo do controle | Use "Pausar automações" (emergência). Tudo para, nada se perde. |
| Token expirado | Gere um token novo na Meta ou no LinkedIn e atualize nas Integrações. As publicações retidas voltam para a fila. |

## Recriação do carrossel com problema

No primeiro boot desta versão, a flag única `carrossel_errado_20261203` enfileira a recriação dos carrosséis gerados com o prompt antigo. São os itens de carrossel com menos de 2 artes e nota "gerado automaticamente", em aguardando aprovação ou ajustes.

- A arte nova é gerada **antes** da troca, e a anterior fica guardada em `arte_anterior`.
- Recriação manual: `POST /api/content/:id/recriar-arte`.
- **Requisitos:** `OPENAI_API_KEY` e `DRY_RUN=false`. Sem eles, a tarefa espera em `aguardando_integracao`.

## Testes

```powershell
npm test
```

São 739 verificações, entre elas `test/provedores.js` (gerente de IA), `test/fila.js` (fila, publicação idempotente, corrida de aprovação) e `test/operacional.js` (ponta a ponta com servidor e provedores simulados). Nenhum teste chama serviços reais.
