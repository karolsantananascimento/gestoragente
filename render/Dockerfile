# Worker de render para servidor próprio (Oracle Cloud Always Free, VPS, Cloud Run Job).
#   docker build -f render/Dockerfile -t gestor-render .
#   docker run -d --restart=always -e GESTOR_URL=https://... -e RENDER_WORKER_TOKEN=... gestor-render
# Sem argumentos fica buscando a fila; com "--id <card>" renderiza um card e sai (Cloud Run Job).
FROM node:22-bookworm-slim
ARG PIPER_VERSAO=2023.11.14-2
ARG PIPER_VOZ=pt_BR-faber-medium
ARG PIPER_ARQ=x86_64
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends ffmpeg fonts-inter fonts-comic-neue curl ca-certificates \
  && mkdir -p /opt/piper && cd /opt/piper \
  && curl -sSL "https://github.com/rhasspy/piper/releases/download/${PIPER_VERSAO}/piper_linux_${PIPER_ARQ}.tar.gz" | tar -xz \
  && curl -sSL -o voz.onnx "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/pt/pt_BR/faber/medium/${PIPER_VOZ}.onnx" \
  && curl -sSL -o voz.onnx.json "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/pt/pt_BR/faber/medium/${PIPER_VOZ}.onnx.json" \
  && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY render ./render
ENV TTS_MOTOR=piper PIPER_BIN=/opt/piper/piper/piper PIPER_MODEL=/opt/piper/voz.onnx
ENTRYPOINT ["node", "render/worker.js"]
