---
tipo: indice
nome: cerebro
descricao: Mapa do segundo cérebro do time. Abra esta pasta como cofre no Obsidian.
---
# Segundo cérebro do Gestor Agent

Abra a pasta `cerebro/` como **cofre (vault) no Obsidian**. Cada nota é um arquivo Markdown; os links `[[nome-da-nota]]` viram o grafo.

## Como os agentes usam
- No prompt de cada agente vai só o **índice** das skills (nome + uma linha). O texto inteiro só é lido quando a tarefa pede, com a ferramenta `cerebro_ler`. Isso gasta muito menos tokens do que mandar tudo em toda chamada.
- `cerebro_buscar` procura por palavra em skills e memórias.
- `cerebro_lembrar` grava um aprendizado (ex.: "a Ju não quer a palavra Taróloga"). Ajustes pedidos nos cards viram memória sozinhos.
- Memórias gravadas pelo sistema ficam no banco; `node scripts/baixar-cerebro.js` traz para `memoria/` para você ver no Obsidian.

## Agentes
- [[hugo]] · planejamento e redação
- [[luiz]] · direção de arte
- [[vitor]] · vídeo
- [[camila]] · tráfego pago
- [[mariana]] · agendamento
- [[felipe]] · vendas / SDR

## Do time inteiro
- [[fluxo-do-time]]
- [[kit-de-marca]]
- [[lgpd-e-consentimento]]

## Escrever uma skill nova
Crie `skills/<agente>/<nome>.md` com o cabeçalho:
```
---
tipo: skill
agente: hugo
nome: nome-da-skill
descricao: uma linha dizendo QUANDO usar
tags: [copy, instagram]
---
```
O sistema relê o cofre no próximo deploy.
