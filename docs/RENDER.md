# Render automático de vídeo (gratuito)

O Vítor monta o **plano de render** (JSON, no modelo aprovado do cliente) e chama `vitor_renderizar_video`.
O card entra na fila; um **worker** gera o Reels (locução, legenda palavra por palavra, trilha leve, capa)
e devolve o MP4. O card vai sozinho para **Aguardando aprovação**. Nada é publicado sem aprovação humana.

```
Vítor (plano JSON) ──► /api/content/:id/renderizar ──► fila
                                                       │
         GitHub Actions (render-video.yml)  ◄──────────┤  dispara sozinho se RENDER_GITHUB_* estiverem configurados
         ou worker no PC / servidor próprio ◄──────────┘  busca a fila a cada 30 s
                    │
                    └──► /api/render/:id/video ──► "Aguardando aprovação"
```

O motor fica em `render/`: `plano.js` (formato e validação), `cenas.js` (elementos e layout), `lib.js` (desenho no
estilo aprovado), `video.js` (quadros + ffmpeg), `tts.js` (voz) e `worker.js` (linha de comando).

## 1. No servidor (Render)

| Variável | Para quê |
|---|---|
| `RENDER_WORKER_TOKEN` | Senha longa que o worker usa (gere uma, ex.: `openssl rand -hex 32`). Sem ela o render automático fica desligado. |
| `RENDER_GITHUB_REPO` | `dono/repositorio` onde está o workflow (ex.: `karolsantananascimento/gestoragente`). Opcional. |
| `RENDER_GITHUB_TOKEN` | Token fine-grained do GitHub só deste repositório, permissão **Actions: Read and write**. Opcional. |
| `RENDER_GITHUB_REF` | Branch do workflow (padrão `main`). |

Sem as variáveis `RENDER_GITHUB_*`, os pedidos ficam na fila esperando um worker (PC ou servidor).

## 2. Opção A: GitHub Actions (grátis, sem servidor)

1. O arquivo `.github/workflows/render-video.yml` precisa estar na branch `main`.
2. No GitHub: **Settings > Secrets and variables > Actions > New repository secret**:
   - `GESTOR_URL` = `https://gestoragente.onrender.com`
   - `RENDER_WORKER_TOKEN` = o mesmo valor do Render.
3. Crie o token fine-grained (Settings da conta > Developer settings > Fine-grained tokens), só para este
   repositório, com **Actions: Read and write**, e coloque em `RENDER_GITHUB_TOKEN` no Render.

Cada vídeo usa de 4 a 10 minutos do Actions. Repositório privado: 2.000 min/mês grátis (cerca de 250 vídeos).
Voz: **Piper** (código aberto, voz `pt_BR-faber-medium`), baixada e guardada em cache no primeiro uso.

> Os termos do GitHub Actions não cobrem usar o Actions como parte de um serviço comercial vendido a terceiros.
> Use para a sua própria agência; para o SaaS com outras agências, use a opção C.

## 3. Opção B: o seu PC como worker

Precisa de Node 22+ e ffmpeg (`winget install Gyan.FFmpeg`). Na pasta do projeto:

```powershell
$env:GESTOR_URL = "https://gestoragente.onrender.com"; $env:RENDER_WORKER_TOKEN = "<o mesmo do Render>"; node render/worker.js
```

No Windows a voz é a do próprio sistema (Microsoft Maria). Para usar Piper: `TTS_MOTOR=piper`, `PIPER_BIN` e `PIPER_MODEL`.

## 4. Opção C: servidor próprio (Oracle Cloud Always Free, VPS, Cloud Run Job)

```bash
docker build -f render/Dockerfile -t gestor-render .
docker run -d --restart=always -e GESTOR_URL=https://gestoragente.onrender.com -e RENDER_WORKER_TOKEN=... gestor-render
```

Em máquina ARM (Oracle Ampere) use `--build-arg PIPER_ARQ=aarch64`. Para Cloud Run Job, rode com `--id <card>`.

## Testar sem servidor

```powershell
node render/worker.js --plano render/exemplos/profeflow-loja.json --saida teste.mp4 --cliente ProfeFlow --escala 0.5
```

## Limites

- Estilo: o motor desenha o modelo **problema (creme) → virada → solução (petróleo) → CTA** com os elementos do
  catálogo (`render/plano.js`). Outro estilo de cliente precisa de novos elementos/paleta no código.
- Voz sintética: Piper é natural o bastante para Reels, mas não substitui locução humana.
- Trilha gerada (acordes suaves). Para música de biblioteca, troque o filtro de áudio em `render/video.js`.
- Vídeo até 60 MB (limite do upload de pauta).
