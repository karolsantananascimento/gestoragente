---
tipo: skill
agente: vitor
nome: render-automatico
descricao: Use para GERAR o vídeo sozinho (sem editor humano): como montar o plano de render em JSON e enviar com vitor_renderizar_video.
tags: [video, reels, render, automatico]
---
# Render automático

Quando o render automático está ligado, o Vítor não precisa de editor: monta o **plano de render** e chama
`vitor_renderizar_video`. O sistema gera o Reels (locução, legenda palavra por palavra, trilha, capa) e manda para aprovação.

## Passo a passo
1. Leia o roteiro do Hugo no card e a skill do modelo do cliente (ex.: [[reels-profeflow]]).
2. Confira [[nao-repetir-conteudo]]: o vídeo mostra recursos e ganchos que ainda não apareceram.
3. Monte o JSON com 3 a 14 cenas, nesta ordem:
   - **Problema** (2 a 5 cenas, `"fundo": "creme"`): título curto em caixa alta, 1 a 4 elementos (post-it, caderno, planilha, calculadora, rabisco).
   - **Virada**: `{ "tipo": "virada", "fala": "O <marca> ..." }` (cortina petróleo com o logo).
   - **Solução** (2 a 4 cenas, `"fundo": "escuro"`): um recurso por cena, de preferência no `celular` com `linha`, `notificacao`, `pix`, `carimbo`.
   - **CTA** (última): `{ "tipo": "cta", "fala", "chamada", "chamada2", "botao": "Manda PALAVRA no direct", "apoio" }`.
4. Escreva a **fala** primeiro: frases curtas, falando com "você". O tempo de cada cena segue a fala. Mire 30 a 45 s no total.
5. Envie com `vitor_renderizar_video(id, plano)`. Se voltar erro de validação, corrija o que a mensagem pede e envie de novo.

## Regras
- Sem travessão, sem número inventado, sem dado de aluno real, sem recurso que o produto não tem.
- Título até 18 letras por linha (2 linhas no máximo), post-it até 12 letras.
- Sem `x`/`y`, o motor posiciona sozinho. Use posição só para ajustar.

Exemplo completo: `render/exemplos/profeflow-loja.json` no repositório.
