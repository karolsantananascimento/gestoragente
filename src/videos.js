import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// Vídeos de criativo: ficam num arquivo temporário (nunca no banco), só até subirem ao Meta.
export const MAX_VIDEO = 100 * 1024 * 1024; // 100 MB
export const TIPOS_VIDEO = ['video/mp4', 'video/quicktime'];
const PREFIXO = 'gestoragente-video-';
const caminho = (id) => path.join(os.tmpdir(), `${PREFIXO}${id}`);
export const idValido = (id) => /^[a-f0-9]{32}$/.test(String(id || ''));

export const videoExiste = (id) => idValido(id) && fs.existsSync(caminho(id));
export const videoTamanho = (id) => fs.statSync(caminho(id)).size;
export const videoCaminho = caminho;
export function apagarVideo(id) { try { fs.unlinkSync(caminho(id)); return true; } catch { return false; } }

// Grava o corpo da requisição em disco, em stream (sem carregar o vídeo na memória) e respeitando o limite de tamanho.
export async function salvarVideo(req, max = MAX_VIDEO) {
  const id = crypto.randomBytes(16).toString('hex'); const alvo = caminho(id); let total = 0;
  const limite = new Transform({ transform(chunk, _e, cb) { total += chunk.length; cb(total > max ? new Error(`O vídeo passa de ${Math.round(max / 1048576)} MB. Comprima ou corte antes de enviar.`) : null, chunk); } });
  try { await pipeline(req, limite, fs.createWriteStream(alvo)); }
  catch (e) { try { fs.unlinkSync(alvo); } catch {} throw e; }
  if (!total) { try { fs.unlinkSync(alvo); } catch {} throw new Error('Arquivo vazio.'); }
  return { id, bytes: total };
}

// Vídeo de PAUTA (Reels, TikTok, Shorts…): fica guardado de vez (store.blobPut) e é servido em /video/<id>.mp4,
// link público que o painel toca e que o Instagram/Facebook baixam na publicação.
export const MAX_VIDEO_PAUTA = 60 * 1024 * 1024; // 60 MB: o arquivo passa pela memória ao ir para o banco
const EXT = { 'video/mp4': 'mp4', 'video/quicktime': 'mov' };
export const extDoTipo = (tipo) => EXT[tipo] || 'mp4';
const cacheDe = (id) => path.join(os.tmpdir(), `gestoragente-vcache-${id}`);
export const VIDEO_URL_RE = /\/video\/([a-f0-9]{32})\.(mp4|mov)$/;

// Move o upload temporário para o armazenamento definitivo. Devolve o id do vídeo guardado.
export async function guardarVideoPauta(tmpId, tipo, store) {
  const buf = fs.readFileSync(caminho(tmpId));
  const id = crypto.randomBytes(16).toString('hex');
  await store.blobPut(id, tipo, buf);
  try { fs.renameSync(caminho(tmpId), cacheDe(id)); } catch { apagarVideo(tmpId); }
  return id;
}

// Caminho local do vídeo para servir (com suporte a Range). Sem cópia em disco (ex.: depois de um deploy), busca no banco uma vez.
export async function arquivoDoVideo(id, store) {
  if (!idValido(id)) return null;
  const c = cacheDe(id);
  if (fs.existsSync(c)) return c;
  const b = await store.blobGet(id);
  if (!b) return null;
  const tmp = `${c}.${process.pid}.part`;
  fs.writeFileSync(tmp, b.data); fs.renameSync(tmp, c);
  return c;
}
export function apagarCacheVideo(id) { try { fs.unlinkSync(cacheDe(id)); } catch {} }

// Vídeos enviados e nunca usados somem em 48 h.
export function limparVideos(maxMs) {
  let n = 0;
  try {
    for (const f of fs.readdirSync(os.tmpdir())) {
      if (!f.startsWith(PREFIXO)) continue;
      const p = path.join(os.tmpdir(), f);
      try { if (Date.now() - fs.statSync(p).mtimeMs > maxMs) { fs.unlinkSync(p); n++; } } catch {}
    }
  } catch {}
  return n;
}
