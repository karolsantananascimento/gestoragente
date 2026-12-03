// Testa o render automático de vídeo: plano, fila, disparo do GitHub Actions (API falsa), rotas do worker e o motor.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizarPlano } from '../render/plano.js';
import { compilarCenas } from '../render/cenas.js';
import { quadroSVG, renderizar, ffmpegDisponivel } from '../render/video.js';
import * as L from '../render/lib.js';

const PORT = 3238, FAKE = 3239;
const BASE = `http://localhost:${PORT}`;
const DIR = './data/render-test';
const ADMIN = 'admin@teste.local', WTOKEN = 'token-do-worker-123';
fs.rmSync(DIR, { recursive: true, force: true });

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`); if (!cond) fails++; };
const exemplo = JSON.parse(fs.readFileSync('render/exemplos/profeflow-loja.json', 'utf8'));

// 1) Plano: validação e mensagens que o Vítor entende
let n = normalizarPlano(exemplo);
ok(n.plano && n.plano.cenas.length === 9, 'exemplo do ProfeFlow é um plano válido');
ok(n.plano.cenas[0].capa === true && n.plano.cenas[0].titulo === 'KIMONO\nNO PAPELZINHO.', 'título e capa preservados');
ok(/cta/.test(normalizarPlano({ cenas: exemplo.cenas.slice(0, 5) }).error || ''), 'sem cena de CTA: erro explica o que falta');
ok(/travessão/.test(normalizarPlano({ cenas: [{ ...exemplo.cenas[0], fala: 'Caderno — planilha' }, ...exemplo.cenas.slice(1)] }).error || ''), 'travessão é recusado (regra da marca)');
ok(/não existe/.test(normalizarPlano({ cenas: [{ ...exemplo.cenas[0], elementos: [{ tipo: 'foguete' }] }, ...exemplo.cenas.slice(1)] }).error || ''), 'elemento desconhecido é recusado com a lista dos válidos');
ok(/JSON/.test(normalizarPlano('{ruim').error || ''), 'JSON quebrado é recusado');

// 2) Motor: cenas viram SVG no estilo aprovado
await L.carregarLogo(null, 'ProfeFlow');
const cenas = compilarCenas(n.plano);
cenas.forEach((c) => { c.dur = 3; c.palavras = L.tempos(c.fala, 0.1, 2.5); });
const svg0 = quadroSVG(cenas[0], 2);
ok(svg0.includes('KIMONO') && svg0.includes('#FBF6F3') && svg0.includes('#FEB452'), 'cena de problema: fundo creme, título e sublinhado laranja');
ok(quadroSVG(cenas[5], 2).includes('#184B59'), 'cena de solução desenha o celular petróleo');
ok(quadroSVG(cenas[8], 2.5).includes('Manda LOJA no direct'), 'CTA com o botão da palavra-chave');
ok(!/filter="url\(#sb\)"/.test(svg0), 'sombras rápidas (sem filtro lento) no vídeo');

if (ffmpegDisponivel()) {
  const curto = { modelo: 'teste', cenas: [exemplo.cenas[2], exemplo.cenas[4], exemplo.cenas[8]] };
  const saida = path.join(os.tmpdir(), `render-teste-${Date.now()}.mp4`);
  const r = await renderizar({ plano: normalizarPlano(curto).plano, saida, cliente: 'ProfeFlow', fps: 6, escala: 0.25, voz: 'nenhuma' });
  ok(fs.existsSync(saida) && fs.statSync(saida).size > 1000 && r.capa?.length > 1000, 'gera MP4 e capa de verdade (ffmpeg)');
  fs.rmSync(saida, { force: true });
} else console.log('---- ffmpeg não instalado: pulei o render real');

// 3) Servidor: fila, disparo do GitHub e rotas do worker
const disparos = [];
const fake = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { disparos.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b || '{}') }); res.writeHead(204); res.end(); }); }).listen(FAKE);
const env = { ...process.env, PORT: String(PORT), DATA_DIR: DIR, DRY_RUN: 'true', APP_PASSWORD: 'senha-do-admin-1', MCP_TOKEN: 'tok', ADMIN_EMAIL: ADMIN, AUTO_TEAM_DAILY: 'false', SECRETS_DIR: './nao-existe', PUBLIC_URL: BASE,
  RENDER_WORKER_TOKEN: WTOKEN, RENDER_GITHUB_REPO: 'agencia/gestor', RENDER_GITHUB_TOKEN: 'gh-falso', RENDER_GITHUB_API: `http://localhost:${FAKE}` };
for (const k of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'META_ACCESS_TOKEN', 'META_AD_ACCOUNT_ID', 'RENDER_EXTERNAL_URL', 'DATABASE_URL']) delete env[k];
const srv = spawn('node', ['src/server.js'], { env, stdio: 'ignore' });
const done = (code) => { srv.kill(); fake.close(); fs.rmSync(DIR, { recursive: true, force: true }); process.exitCode = code; setTimeout(() => process.exit(code), 200).unref(); };
const call = async (p, { method = 'GET', body, token, raw, headers = {} } = {}) => {
  const r = await fetch(BASE + p, { method, headers: { ...(raw ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

try {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  const admin = (await call('/api/login', { method: 'POST', body: { email: ADMIN, password: 'senha-do-admin-1' } })).data.token;
  ok(!!admin, 'admin entra');
  const cl = (await call('/api/clients', { method: 'POST', token: admin, body: { nome: 'Academia Teste', meta_semanal: 2 } })).data;
  await call(`/api/brand?cliente=${cl.id}`, { method: 'PUT', token: admin, body: { identidade: 'Marca', tom_de_voz: 'Leve', estilo_visual: 'Limpo', estilo_comunicacao: 'Direto' } });
  const novo = async (titulo) => (await call('/api/content', { method: 'POST', token: admin, body: { cliente: cl.id, titulo, legenda: `Legenda de ${titulo}`, briefing_arte: 'Reels no modelo', roteiro: 'Cena 1 gancho, cena 2 solução, CTA final.', canais: ['instagram'], formato_midia: 'reels', data_publicacao: '2027-02-10T18:00' } })).data.item;
  const v1 = await novo('Reels da loja');
  ok(v1?.status === 'em_video', 'card de vídeo nasce em "Em vídeo"');

  let r = await call(`/api/content/${v1.id}/renderizar`, { method: 'POST', token: admin, body: { plano: { cenas: [] } } });
  ok(r.status === 400 && /3 a 14 cenas/.test(r.data.error), 'plano inválido não entra na fila');
  r = await call(`/api/content/${v1.id}/renderizar`, { method: 'POST', token: admin, body: { plano: exemplo } });
  ok(r.status === 200 && r.data.item.render.status === 'fila' && r.data.item.render.motor === 'github', 'plano válido entra na fila (motor GitHub)');
  ok(disparos.length === 1 && disparos[0].url === '/repos/agencia/gestor/actions/workflows/render-video.yml/dispatches' && disparos[0].auth === 'Bearer gh-falso' && disparos[0].body.inputs.id === v1.id && disparos[0].body.ref === 'main', 'dispara o workflow do GitHub com o id do card');
  r = await call('/api/render/status', { token: admin });
  ok(r.data.ligado && r.data.fila === 1, 'status mostra 1 vídeo na fila');

  ok((await call('/api/render/pegar', { method: 'POST', body: {} })).status === 401, 'worker sem token é barrado');
  ok((await call('/api/render/pegar', { method: 'POST', token: 'errado', body: {} })).status === 401, 'worker com token errado é barrado');
  r = await call('/api/render/pegar', { method: 'POST', token: WTOKEN, body: { id: v1.id } });
  ok(r.status === 200 && r.data.id === v1.id && r.data.plano.cenas.length === 9 && r.data.cliente === 'Academia Teste', 'worker pega o trabalho com o plano');
  ok((await call('/api/render/pegar', { method: 'POST', token: WTOKEN, body: {} })).status === 204, 'fila vazia depois que o worker pegou');
  r = await call(`/api/content/${v1.id}/renderizar`, { method: 'POST', token: admin });
  ok(r.status === 400 && /sendo renderizado/.test(r.data.error), 'não duplica enquanto renderiza');

  const jpg = await L.sharp({ create: { width: 40, height: 70, channels: 3, background: '#0F3740' } }).jpeg().toBuffer();
  r = await call(`/api/render/${v1.id}/capa`, { method: 'POST', token: WTOKEN, body: { file: `data:image/jpeg;base64,${jpg.toString('base64')}` } });
  const capa = r.data.url;
  ok(r.status === 200 && capa?.startsWith(`${BASE}/media/`), 'worker envia a capa');
  r = await call(`/api/render/${v1.id}/video`, { method: 'POST', token: WTOKEN, raw: Buffer.from('mp4 de mentira para teste'), headers: { 'content-type': 'video/mp4', 'x-capa-url': capa, 'x-file-name': 'v.mp4', 'x-observacoes': encodeURIComponent('Render automático') } });
  ok(r.status === 200 && r.data.item.status === 'aguardando_aprovacao' && r.data.item.arte_url === capa && /\/video\/[a-f0-9]{32}\.mp4$/.test(r.data.item.video_url), 'vídeo entregue vai para aprovação com a capa');
  const lista = (await call(`/api/content?cliente=${cl.id}`, { token: admin })).data.items;
  ok(lista.find((c) => c.id === v1.id)?.render?.status === 'pronto', 'render marcado como entregue');

  // falha do worker: card volta com erro e pode tentar de novo
  const v2 = await novo('Reels do campeonato');
  await call(`/api/content/${v2.id}/renderizar`, { method: 'POST', token: admin, body: { plano: JSON.stringify(exemplo) } });
  await call('/api/render/pegar', { method: 'POST', token: WTOKEN, body: {} });
  r = await call(`/api/render/${v2.id}/erro`, { method: 'POST', token: WTOKEN, body: { erro: 'ffmpeg não encontrado' } });
  ok(r.data.item?.render?.status === 'erro' && /ffmpeg/.test(r.data.item.render.erro), 'falha do worker fica registrada no card');
  r = await call(`/api/content/${v2.id}/renderizar`, { method: 'POST', token: admin });
  ok(r.status === 200 && r.data.item.render.status === 'fila' && disparos.length === 3, 'botão "tentar de novo" reaproveita o plano salvo');
} catch (e) { console.error(e); fails++; }

console.log(fails ? `\n${fails} falha(s).` : '\nTudo certo.');
done(fails ? 1 : 0);
