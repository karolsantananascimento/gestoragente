// Testa o segundo cérebro, a economia de tokens e a medição de uso da IA, com uma API da Anthropic falsa (local).
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';

const PORT = 3228, FAKE = 3229;
const BASE = `http://localhost:${PORT}`;
const DIR = './data/cerebro-test';
const ADMIN = 'admin@teste.local';
fs.rmSync(DIR, { recursive: true, force: true });

// API falsa: guarda cada corpo recebido; recusa a busca de ferramentas uma vez (para testar o recuo automático).
const corpos = [];
let recusarBusca = true;
const fake = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => { b += c; });
  req.on('end', () => {
    const body = JSON.parse(b || '{}');
    corpos.push(body);
    const temBusca = (body.tools || []).some((t) => String(t.type || '').startsWith('tool_search'));
    if (temBusca && recusarBusca) {
      recusarBusca = false;
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'tool_search_tool_bm25_20251119 is not supported' } }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'Pronto.' }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 } }));
  });
}).listen(FAKE);

const env = { ...process.env, PORT: String(PORT), DATA_DIR: DIR, DRY_RUN: 'true', APP_PASSWORD: 'senha-do-admin-1', MCP_TOKEN: 'tok', ADMIN_EMAIL: ADMIN, AUTO_TEAM_DAILY: 'false', SECRETS_DIR: './nao-existe', ANTHROPIC_API_KEY: 'chave-falsa', ANTHROPIC_BASE_URL: `http://localhost:${FAKE}`, ANTHROPIC_MODEL: 'claude-sonnet-5-5' };
for (const k of ['OPENAI_API_KEY', 'META_ACCESS_TOKEN', 'META_AD_ACCOUNT_ID', 'PUBLIC_URL', 'RENDER_EXTERNAL_URL', 'DATABASE_URL', 'AI_MONTHLY_CAP_USD', 'AI_TOOL_SEARCH', 'AI_CACHE', 'AI_EFFORT']) delete env[k];
const srv = spawn('node', ['src/server.js'], { env, stdio: 'ignore' });
const done = (code) => { srv.kill(); fake.close(); fs.rmSync(DIR, { recursive: true, force: true }); process.exitCode = code; setTimeout(() => process.exit(code), 200).unref(); };

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`); if (!cond) fails++; };
const call = async (path, { method = 'GET', body, token } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

try {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  const admin = (await call('/api/login', { method: 'POST', body: { email: ADMIN, password: 'senha-do-admin-1' } })).data.token;
  ok(!!admin, 'admin entra');

  // 1) Chat: prompt em duas partes com cache, esforço, ferramentas sob demanda, recuo quando a API recusa
  let r = await call('/api/chat', { method: 'POST', token: admin, body: { message: 'Como estão as campanhas desta semana?', sessionId: 't1' } });
  ok(r.status === 200 && /Pronto/.test(r.data.reply || ''), 'chat responde pela API (falsa)');
  // a 1ª chamada é a triagem do prompt (decide se é pedido, ajuste ou conversa); as da conversa vêm depois
  const triagem = corpos.filter((c) => (c.tools || []).some((t) => t.name === 'encaminhar_ao_time'));
  ok(triagem.length === 1, 'o prompt passa pela triagem antes da conversa');
  const conversa = corpos.filter((c) => !triagem.includes(c));
  const primeiro = conversa[0], ultimo = conversa.at(-1);
  ok(primeiro && (primeiro.tools || []).some((t) => t.type === 'tool_search_tool_bm25_20251119'), '1ª tentativa usa busca de ferramentas');
  ok(primeiro && (primeiro.tools || []).some((t) => t.defer_loading) && (primeiro.tools || []).some((t) => t.name === 'marca_ver' && !t.defer_loading), 'ferramentas fora do núcleo ficam sob demanda; núcleo vai completo');
  ok(conversa.length === 2 && !(ultimo.tools || []).some((t) => t.defer_loading || String(t.type || '').startsWith('tool_search')), 'API recusou a busca: refaz sem ela e o chat não para');
  ok(Array.isArray(ultimo.system) && ultimo.system[0].cache_control?.type === 'ephemeral' && /Hoje é/.test(ultimo.system[1]?.text || '') && !/Hoje é/.test(ultimo.system[0].text), 'prompt fixo no cache; data no bloco variável');
  ok(ultimo.cache_control?.type === 'ephemeral', 'histórico da conversa também vai para o cache');
  ok(ultimo.output_config?.effort === 'medium', 'esforço de raciocínio "medium" por padrão');
  ok(/legenda-que-converte/.test(ultimo.system[0].text) && !/Gancho na 1ª linha/.test(ultimo.system[0].text), 'skills entram só como índice (sem o texto inteiro)');
  ok((ultimo.tools || []).some((t) => t.name === 'cerebro_ler'), 'agentes têm as ferramentas do cérebro');

  // 2) Medição de uso
  r = await call('/api/saas/uso', { token: admin });
  ok(r.status === 200 && r.data.uso.chamadas === 2 && r.data.uso.custo_usd > 0, 'consumo do mês registrado (triagem + a chamada da conversa que deu certo)');
  ok(Math.abs(r.data.uso.custo_usd - 2 * (1000 * 2 + 200 * 10 + 5000 * 0.1) / 1e6) < 1e-9, 'custo calculado com o preço do Sonnet 5.5 e a leitura do cache');
  ok(r.data.uso.aproveitamento_cache > 0.8, 'mostra quanto da entrada veio do cache');
  ok(r.data.ia.buscaFerramentas === false, 'recurso recusado fica desligado até reiniciar');
  ok(r.data.empresa.id === 'principal' && r.data.cerebro.skills >= 15, 'empresa principal criada e cofre carregado');

  // 3) Ajuste pedido vira memória do cliente
  const cl = (await call('/api/clients', { method: 'POST', token: admin, body: { nome: 'Cliente Cérebro', meta_semanal: 2 } })).data;
  await call(`/api/brand?cliente=${cl.id}`, { method: 'PUT', token: admin, body: { identidade: 'Marca', tom_de_voz: 'Leve', estilo_visual: 'Limpo', estilo_comunicacao: 'Direto' } });
  r = await call('/api/content', { method: 'POST', token: admin, body: { cliente: cl.id, titulo: 'Post teste', legenda: 'Legenda', briefing_arte: 'Briefing', canais: ['instagram'], data_publicacao: '2027-01-10T10:00' } });
  const id = r.data.item?.id || r.data.id;
  ok(!!id, 'card criado');
  r = await call(`/api/content/${id}/changes`, { method: 'POST', token: admin, body: { nota: 'Nunca usar a cor vermelha nas artes' } });
  r = await call(`/api/cerebro/memorias?cliente=${cl.id}`, { token: admin });
  ok(r.data.memorias?.some((m) => /vermelha/.test(m.texto)), 'ajuste pedido gravado como memória do cliente');
  r = await call(`/api/cerebro/memorias?cliente=${cl.id}&busca=cor vermelha`, { token: admin });
  ok(r.data.memorias?.[0]?.tipo === 'memoria', 'busca acha a memória');
  r = await call('/api/cerebro/exportar', { token: admin });
  ok(r.data.arquivos?.some((a) => a.caminho.startsWith('memoria/cliente-cerebro/') && /\[\[cliente-cerebro\]\]/.test(a.conteudo)), 'exporta a memória como nota do Obsidian');
  ok((await call('/api/cerebro/exportar')).status === 401, 'exportar exige login');

  // 4) Pauta parecida com outra do mesmo cliente volta com aviso de repetição
  const base = { cliente: cl.id, briefing_arte: 'Briefing', canais: ['instagram'], formato_midia: 'ig_feed' };
  const criar = async (titulo, legenda) => (await call('/api/content', { method: 'POST', token: admin, body: { ...base, titulo, legenda } })).data;
  const c1 = await criar('Aluno sumindo da academia', 'Seu aluno começou a faltar e ninguém percebeu. O alerta de aluno em risco avisa antes da desistência.');
  ok(c1.item && !c1.aviso, 'primeira pauta sem aviso');
  const c2 = await criar('Aluno sumindo sem ninguém ver', 'Seu aluno começou a faltar e ninguém percebeu? O alerta de aluno em risco avisa antes da desistência.');
  ok(c2.item && /repetir/.test(c2.aviso || '') && c2.repetidos?.[0]?.id === c1.item.id, 'pauta repetida é criada com aviso apontando a original');
  const c3 = await criar('Loja da academia', 'Kimono e faixa vendidos pelo sistema, com estoque por tamanho e pedido que vira cobrança.');
  ok(c3.item && !c3.aviso, 'pauta de tema novo passa sem aviso');
} catch (e) { console.error(e); fails++; }

console.log(fails ? `\n${fails} falha(s).` : '\nTudo certo.');
done(fails ? 1 : 0);
