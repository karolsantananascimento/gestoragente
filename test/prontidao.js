// Testa o diagnóstico de prontidão: só admin, aponta o que falta por etapa e não chama APIs externas sem "testar".
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 3227;
const BASE = `http://localhost:${PORT}`;
const DIR = './data/prontidao-test';
const ADMIN = 'admin@teste.local';
fs.rmSync(DIR, { recursive: true, force: true });

const env = { ...process.env, PORT: String(PORT), DATA_DIR: DIR, DRY_RUN: 'true', APP_PASSWORD: 'senha-do-admin-1', MCP_TOKEN: 'tok', ADMIN_EMAIL: ADMIN, AUTO_TEAM_DAILY: 'false', SECRETS_DIR: './nao-existe' };
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'META_ACCESS_TOKEN', 'META_AD_ACCOUNT_ID', 'PUBLIC_URL', 'RENDER_EXTERNAL_URL', 'DATABASE_URL']) delete env[k];
const srv = spawn('node', ['src/server.js'], { env, stdio: 'ignore' });
// sai com um pequeno atraso: no Windows, process.exit com conexões do fetch ainda fechando derruba o Node (UV_HANDLE_CLOSING)
const done = (code) => { srv.kill(); fs.rmSync(DIR, { recursive: true, force: true }); process.exitCode = code; setTimeout(() => process.exit(code), 200).unref(); };

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`); if (!cond) fails++; };
const call = async (path, { method = 'GET', body, token } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

try {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  let r = await call('/api/login', { method: 'POST', body: { email: ADMIN, password: 'senha-do-admin-1' } });
  const admin = r.data.token;
  ok(!!admin, 'admin entra');
  ok((await call('/api/prontidao')).status === 401, 'sem login: recusa');

  r = await call('/api/clients', { method: 'POST', token: admin, body: { nome: 'Cliente Pronto', meta_semanal: 2 } });
  const id = r.data.id;
  r = await call(`/api/prontidao?cliente=${id}`, { token: admin });
  ok(r.status === 200 && Array.isArray(r.data.etapas) && r.data.etapas.length === 5, 'devolve as 5 etapas');
  const itens = Object.fromEntries(r.data.etapas.flatMap((e) => e.itens.map((i) => [i.nome, i])));
  ok(r.data.pronto === false && r.data.bloqueios.length > 0, 'sem chaves: não está pronto e lista os bloqueios');
  ok(itens['Chave da IA (Anthropic)']?.ok === false && /ANTHROPIC_API_KEY/.test(itens['Chave da IA (Anthropic)'].como), 'aponta a falta da chave da IA e diz o que fazer');
  ok(itens['Geração de imagem (OpenAI)']?.ok === false, 'aponta a falta da chave de imagem');
  ok(itens['Modo real']?.ok === false, 'aponta o DRY_RUN ligado');
  ok(itens['Kit de marca de Cliente Pronto']?.ok === false, 'aponta o kit de marca incompleto');
  ok(itens['Meta Ads: token']?.ok === false, 'aponta a falta do token da Meta');
  ok(itens['Instagram']?.ok === null, 'rede sem conta é aviso (publicação manual), não bloqueio');

  await call(`/api/brand?cliente=${id}`, { method: 'PUT', token: admin, body: { identidade: 'Marca de teste', tom_de_voz: 'Leve', estilo_visual: 'Limpo', estilo_comunicacao: 'Direto' } });
  r = await call(`/api/prontidao?cliente=${id}`, { token: admin });
  const kit = r.data.etapas[0].itens.find((i) => i.nome.startsWith('Kit de marca'));
  ok(kit?.ok === true, 'kit preenchido: passa a constar como pronto');

  r = await call(`/api/prontidao?cliente=${id}&testar=1`, { token: admin });
  ok(r.status === 200 && r.data.testado === true, 'testar sem chaves não quebra');
} catch (e) { console.error(e); fails++; }

console.log(fails ? `\n${fails} falha(s).` : '\nTudo certo.');
done(fails ? 1 : 0);
