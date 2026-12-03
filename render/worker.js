#!/usr/bin/env node
// Worker de render do Gestor Agent.
//   node render/worker.js                  fica rodando e busca a fila a cada 30 s (PC da agência, servidor próprio)
//   node render/worker.js --id <card>      renderiza um card e sai (GitHub Actions, Cloud Run Job)
//   node render/worker.js --uma            pega o próximo da fila, renderiza e sai
//   node render/worker.js --plano p.json --saida v.mp4 [--logo logo.svg]   só renderiza um arquivo local (sem servidor)
// Variáveis: GESTOR_URL (ex.: https://gestoragente.onrender.com), RENDER_WORKER_TOKEN, TTS_MOTOR / PIPER_BIN / PIPER_MODEL.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderizar } from './video.js';
import { normalizarPlano } from './plano.js';

const args = process.argv.slice(2);
const arg = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true) : undefined; };
const URL_ = (process.env.GESTOR_URL || '').replace(/\/$/, '');
const TOKEN = process.env.RENDER_WORKER_TOKEN || '';
const log = (...m) => console.log(new Date().toISOString().slice(11, 19), ...m);

async function api(caminho, { method = 'POST', json, body, headers = {} } = {}) {
  const r = await fetch(URL_ + caminho, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(json ? { 'content-type': 'application/json' } : {}), ...headers }, body: json ? JSON.stringify(json) : body });
  if (r.status === 204) return null;
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status} em ${caminho}`);
  return d;
}

async function baixarLogo(url) {
  if (!url) return null;
  try { const r = await fetch(url); if (!r.ok) return null; return Buffer.from(await r.arrayBuffer()); } catch { return null; }
}

async function processar(trabalho) {
  const { id } = trabalho;
  log(`render ${id}: ${trabalho.titulo} (${trabalho.cliente})`);
  const saida = path.join(os.tmpdir(), `gestor-${id}-${Date.now()}.mp4`);
  try {
    const r = await renderizar({ plano: trabalho.plano, saida, logo: await baixarLogo(trabalho.logo_url), cliente: trabalho.cliente, progresso: (p) => p.etapa === 'quadros' && log(`  quadros ${p.feito}/${p.total}`) });
    log(`  vídeo pronto: ${r.duracao.toFixed(1)} s, voz: ${r.voz}`);
    let capaUrl = '';
    if (r.capa) { const c = await api(`/api/render/${id}/capa`, { json: { file: `data:image/jpeg;base64,${r.capa.toString('base64')}` } }); capaUrl = c?.url || ''; }
    const obs = `Render automático (modelo ${trabalho.plano.modelo}, voz ${r.voz}, ${r.duracao.toFixed(0)} s).`;
    const v = await api(`/api/render/${id}/video`, { body: fs.readFileSync(saida), headers: { 'content-type': 'video/mp4', 'x-file-name': encodeURIComponent(`${id}.mp4`), 'x-capa-url': capaUrl, 'x-observacoes': encodeURIComponent(obs) } });
    log(`  entregue: ${v?.item?.status} (${v?.mb} MB)`);
    return true;
  } catch (e) {
    log(`  falhou: ${e.message}`);
    try { await api(`/api/render/${id}/erro`, { json: { erro: e.message } }); } catch {}
    return false;
  } finally { fs.rmSync(saida, { force: true }); }
}

async function main() {
  if (arg('plano')) { // modo arquivo local
    const n = normalizarPlano(fs.readFileSync(arg('plano'), 'utf8'));
    if (n.error) { console.error(n.error); process.exit(1); }
    const saida = arg('saida') || 'video.mp4';
    const r = await renderizar({ plano: n.plano, saida, logo: arg('logo') ? fs.readFileSync(arg('logo')) : null, cliente: arg('cliente') || '', escala: Number(arg('escala') || 1), progresso: (p) => p.etapa === 'quadros' && log(`quadros ${p.feito}/${p.total}`) });
    if (r.capa) fs.writeFileSync(saida.replace(/\.mp4$/, '-capa.jpg'), r.capa);
    log(`ok ${saida} (${r.duracao.toFixed(1)} s, voz ${r.voz})`);
    return;
  }
  if (!URL_ || !TOKEN) { console.error('Defina GESTOR_URL e RENDER_WORKER_TOKEN.'); process.exit(1); }
  const id = arg('id');
  if (id || arg('uma')) {
    const t = await api('/api/render/pegar', { json: id && id !== true ? { id } : {} });
    if (!t) { log('nada na fila'); return; }
    process.exitCode = (await processar(t)) ? 0 : 1;
    return;
  }
  const intervalo = Number(process.env.RENDER_INTERVALO || 30) * 1000;
  log(`worker ligado em ${URL_}, buscando a fila a cada ${intervalo / 1000} s`);
  for (;;) {
    try { const t = await api('/api/render/pegar', { json: {} }); if (t) { await processar(t); continue; } }
    catch (e) { log(`erro ao buscar a fila: ${e.message}`); }
    await new Promise((ok) => setTimeout(ok, intervalo));
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
