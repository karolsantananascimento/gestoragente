// Prompt livre no chat → o time age sozinho. Servidor REAL + simulador local da API da Anthropic (nenhuma chamada externa):
// - um prompt com pedido de pauta E ajuste vira pedido na fila do Hugo e ajuste na fila do time, na peça certa
// - pergunta vira conversa (não cria pedido)
// - IA fora: as regras fixas continuam valendo, inclusive "deixe…" como ajuste e "post agendado" sem ser recusado
// - a validação recusa peça inexistente e peça já agendada; o chat livre ganha a ferramenta de pedir ajuste
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const MOCK = 3292, PORT = 3293, BASE = `http://localhost:${PORT}`;
const DIR = './data/triagem-test';
const ADMIN = 'admin@teste.local', SENHA = 'senha-do-admin-1';
fs.rmSync(DIR, { recursive: true, force: true });

let fora = false; let triagens = 0;
const resp = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const msg = (content, stop) => ({ id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: 'claude-simulado', content, stop_reason: stop, usage: { input_tokens: 800, output_tokens: 120 } });
const mock = http.createServer((req, res) => {
  let raw = ''; req.on('data', (c) => (raw += c)); req.on('end', () => {
    if (fora) return resp(res, 529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
    const body = raw ? JSON.parse(raw) : {};
    const sistema = (Array.isArray(body.system) ? body.system.map((b) => (typeof b === 'string' ? b : b.text || '')).join('\n') : String(body.system || ''));
    const usuario = String(body.messages?.find((m) => m.role === 'user')?.content || '');
    if ((body.tools || []).some((t) => t.name === 'encaminhar_ao_time')) {
      triagens++;
      if (/campanhas/i.test(usuario)) return resp(res, 200, msg([{ type: 'tool_use', id: 'tu1', name: 'encaminhar_ao_time', input: { pedidos: [], ajustes: [], conversa: true } }], 'tool_use'));
      const alvo = (sistema.match(/"id":"([^"]+)"[^{}]*?"titulo":"Post antigo sobre const/) || [])[1];
      if (!alvo) console.error('[simulador] peça não encontrada no prompt:', sistema.slice(0, 300));
      return resp(res, 200, msg([{ type: 'tool_use', id: 'tu2', name: 'encaminhar_ao_time', input: {
        pedidos: [{ cliente_id: 'disco', texto: 'Carrosséis sobre constância no Instagram, tom direto, CTA para a DM', formato_midia: 'ig_carrossel', quantidade: 2, data_publicacao: '2030-01-10' }],
        ajustes: [{ item_id: alvo || 'nao-achou', instrucao: 'troque o fundo para preto' }, { item_id: 'inexistente', instrucao: 'x' }], conversa: false } }], 'tool_use'));
    }
    // conversa livre e rodadas do Hugo: respondem só com texto (nada a fazer)
    return resp(res, 200, msg([{ type: 'text', text: 'Resposta da conversa.' }], 'end_turn'));
  });
});
await new Promise((ok) => mock.listen(MOCK, ok));

const env = { ...process.env, PORT: String(PORT), DATA_DIR: DIR, DRY_RUN: 'true', APP_PASSWORD: SENHA, MCP_TOKEN: 'tok', ADMIN_EMAIL: ADMIN, AUTO_TEAM_DAILY: 'false', SECRETS_DIR: './nao-existe',
  ANTHROPIC_API_KEY: 'sk-ant-simulado', ANTHROPIC_BASE_URL: `http://localhost:${MOCK}/anthropic`, AI_PROVIDERS: 'anthropic', WORKER_INTERVAL_MS: '300', AI_BACKOFF_MS: '10', AI_TOOL_SEARCH: 'false' };
for (const k of ['GEMINI_API_KEY', 'OPENAI_API_KEY', 'META_ACCESS_TOKEN', 'META_AD_ACCOUNT_ID', 'PUBLIC_URL', 'RENDER_EXTERNAL_URL', 'DATABASE_URL', 'RASCUNHO_SEM_IA', 'AI_MONTHLY_CAP_USD']) delete env[k];
let srv;
const subir = async () => { srv = spawn('node', ['src/server.js'], { env, stdio: 'ignore' }); for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/health')).ok) return; } catch {} await new Promise((r) => setTimeout(r, 250)); } throw new Error('servidor não subiu'); };
const done = (code) => { try { srv.kill(); } catch {} mock.close(); fs.rmSync(DIR, { recursive: true, force: true }); process.exitCode = code; setTimeout(() => process.exit(code), 200).unref(); };

let fails = 0;
const ok = (cond, m) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${m}`); if (!cond) fails++; };
const api = async (path, { method = 'GET', body, token } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const novaPeca = (tk, titulo) => api('/api/content', { method: 'POST', token: tk, body: { cliente: 'disco', titulo, legenda: 'Legenda de teste com chamada para a DM.', briefing_arte: 'Fundo branco, título grande.', canais: ['instagram'], formato_midia: 'ig_feed', data_publicacao: '2030-01-05T11:00' } });

try {
  await subir();
  const tk = (await api('/api/login', { method: 'POST', body: { email: ADMIN, password: SENHA } })).data.token;
  ok(!!tk, 'admin entra');
  const alvo = (await novaPeca(tk, 'Post antigo sobre constância')).data.item;
  await novaPeca(tk, 'Outro post qualquer');
  ok(!!alvo?.id, 'peça de teste criada');

  // 1) Um prompt com pedido E ajuste, sem citar título exato nem usar palavras-chave fixas
  let r = await api('/api/chat', { method: 'POST', token: tk, body: { message: 'Quero dois carrosséis sobre constância pra dia 10/01 e aquele post de constância fica melhor com fundo preto', cliente: 'disco' } });
  ok(r.status === 200 && r.data.comando && triagens === 1, 'o prompt passou pela triagem da IA');
  ok(/Pedido: 2 × Carrossel/.test(r.data.reply) && /Ajuste em "Post antigo sobre constância"/.test(r.data.reply), `a resposta diz o que o time vai fazer: ${String(r.data.reply).slice(0, 160)}`);
  ok(/ainda não tem arte/.test(r.data.reply) && !/Aprovação em alguns minutos/.test(r.data.reply) && !r.data.reply.includes('..'), 'peça sem arte: a resposta não promete Aprovação em minutos e não sai com ponto duplicado');
  ok(/Não identifiquei a peça/.test(r.data.reply), 'ajuste de peça inexistente vira aviso (não quebra o resto)');
  const peds = (await api('/api/requests?cliente=disco', { token: tk })).data.pedidos || [];
  const ped = peds.find((p) => p.formato_midia === 'ig_carrossel');
  ok(!!ped && /\b2\b/.test(ped.texto) && ped.data_publicacao === '2030-01-10', 'pedido registrado com formato, quantidade e data certos');
  const it = ((await api('/api/content?cliente=disco', { token: tk })).data.items || []).find((i) => i.id === alvo.id);
  ok(it?.feedback?.includes('fundo para preto') && ['ajustes', 'aguardando_aprovacao'].includes(it.status), 'ajuste registrado na peça certa');
  const tarefas = (await api('/api/saude/tarefas', { token: tk })).data.tarefas || [];
  ok(tarefas.some((t) => t.tipo === 'ajustes.aplicar' && t.chave === `ajustes:${alvo.id}`), 'ajuste entrou na fila do time (aplica sozinho)');
  ok(tarefas.some((t) => t.tipo === 'pedidos.atender' && t.cliente_id === 'disco'), 'pedido entrou na fila do Hugo (atende sozinho)');

  // 2) Pergunta vira conversa, sem criar pedido
  const antes = peds.length;
  r = await api('/api/chat', { method: 'POST', token: tk, body: { message: 'Como estão as campanhas desta semana? Algum post performou bem?', cliente: 'disco' } });
  ok(r.status === 200 && /Resposta da conversa/.test(r.data.reply || ''), 'pergunta vai para a conversa');
  ok(((await api('/api/requests?cliente=disco', { token: tk })).data.pedidos || []).length === antes, 'pergunta não cria pedido');

  // 3) IA fora: as regras fixas assumem
  fora = true;
  const outro = (await novaPeca(tk, 'Post da coragem para agendar')).data.item;
  r = await api('/api/chat', { method: 'POST', token: tk, body: { message: `No post da coragem para agendar, deixe o título em caixa alta`, cliente: 'disco' } });
  const it2 = ((await api('/api/content?cliente=disco', { token: tk })).data.items || []).find((i) => i.id === outro.id);
  ok(r.status === 200 && it2?.status === 'ajustes' && /caixa alta/.test(it2.feedback || ''), 'sem IA: "deixe…" é reconhecido como ajuste na peça certa');
} catch (e) { console.error(e); fails++; }

// Unidade: validação e ferramenta do chat livre
{
  process.env.DATA_DIR = DIR + '-unit'; delete process.env.DATABASE_URL;
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  const { store } = await import('../src/store.js'); await store.init();
  store.clientes().push({ id: 'disco', nome: 'Disco', marca: {}, contas: {} });
  store.addContent({ id: 'agd1', cliente_id: 'disco', titulo: 'Já agendado', status: 'agendado', historico: [] });
  store.addContent({ id: 'arte1', cliente_id: 'disco', titulo: 'Em arte', status: 'em_arte', historico: [] });
  const { validar } = await import('../src/triagem.js');
  const v = validar({ pedidos: [{ cliente_id: 'disco', texto: 'Posts sobre atendimento rápido', formato_midia: 'ig_feed', quantidade: 3 }, { cliente_id: 'naoexiste', texto: 'qualquer coisa aqui', formato_midia: 'ig_feed', quantidade: 1 }], ajustes: [{ item_id: 'agd1', instrucao: 'mude a cor' }, { item_id: 'arte1', instrucao: 'troque a foto' }, { item_id: 'arte1', instrucao: 'e o título' }] });
  ok(v.pedidos.length === 1 && /^3 peças/.test(v.pedidos[0].texto), 'quantidade entra no texto do pedido (o time confere por ele)');
  ok(v.avisos.some((a) => /Já agendado/.test(a)) && v.avisos.some((a) => /naoexiste/.test(a)), 'peça agendada e cliente inexistente viram aviso');
  ok(v.ajustes.length === 1 && /troque a foto \| e o título/.test(v.ajustes[0].instrucao), 'dois ajustes na mesma peça viram um só');
  const { runCommand } = await import('../src/commands.js');
  store.addContent({ id: 'agd2', cliente_id: 'disco', titulo: 'Carrossel de sexta', status: 'aguardando_aprovacao', historico: [] });
  const c1 = runCommand({ texto: 'ajuste o carrossel de sexta que vai ser agendado: troque o fundo', cliente: 'disco', by: 't' });
  ok(c1.ajuste === 'agd2', '"agendado" na frase não faz recusar o ajuste');
  const c2 = runCommand({ texto: 'crie 2 posts novos sobre o carrossel de sexta', cliente: 'disco', by: 't' });
  ok(!!c2.pedidos?.length && !c2.ajuste, '"crie 2 posts" é pauta nova, não ajuste');
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
}

console.log(fails ? `\n${fails} falha(s)` : '\nTodos os testes passaram');
done(fails ? 1 : 0);
