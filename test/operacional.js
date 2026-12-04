// Ponta a ponta com o servidor REAL e um simulador local das APIs da Anthropic e da OpenAI (nenhuma chamada externa):
// - Claude sem créditos → o Hugo escreve a pauta pela OpenAI (fallback com tool calling de verdade)
// - agente tentando ferramenta não autorizada → recusada, nada é criado
// - vários clientes ao mesmo tempo → cada pauta no cliente certo
// - todos os provedores fora → pedido guardado em "Aguardando IA"; sobrevive a reinício; volta quando a IA volta
// - Saúde Operacional: estado real, ações administrativas, emergência, isolamento (assinante não vê)
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const MOCK = 3290, PORT = 3291, BASE = `http://localhost:${PORT}`;
const DIR = './data/operacional-test';
const ADMIN = 'admin@teste.local', SENHA = 'senha-do-admin-1';
fs.rmSync(DIR, { recursive: true, force: true });

/* ------------------------------------------------------------ simulador de provedores */
const modo = { anthropic: 'credito', openai: 'ok' };
const hits = { anthropic: 0, openai: 0 };
let recusouNaoAutorizada = false;
const resp = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
// Hugo simulado: 1) tenta uma ferramenta proibida, 2) lista os pedidos, 3) cria uma pauta por pedido, 4) responde.
function hugo(body) {
  const msgs = body.messages; const nomes = {};
  for (const m of msgs) for (const c of m.tool_calls || []) nomes[c.id] = c.function.name;
  const tools = msgs.filter((m) => m.role === 'tool');
  for (const t of tools) if (nomes[t.tool_call_id] === 'meta_ajustar_orcamento' && /não permitida/i.test(t.content)) recusouNaoAutorizada = true;
  const ult = msgs[msgs.length - 1];
  const cliente = (msgs.find((m) => m.role === 'user')?.content.match(/cliente "([^"]+)"/) || [])[1];
  const msg = (m, fr = 'tool_calls') => ({ choices: [{ finish_reason: fr, message: m }], usage: { prompt_tokens: 2000, completion_tokens: 300 } });
  if (!tools.length) return msg({ content: null, tool_calls: [call(`call_proibida_${Date.now()}`, 'meta_ajustar_orcamento', { id: '1', orcamento_diario: 9999 })] });
  if (ult.role === 'tool' && nomes[ult.tool_call_id] === 'meta_ajustar_orcamento') return msg({ content: null, tool_calls: [call(`call_listar_${Date.now()}`, 'pedidos_listar', { cliente })] });
  if (ult.role === 'tool' && nomes[ult.tool_call_id] === 'pedidos_listar') {
    const peds = JSON.parse(ult.content).pedidos || [];
    if (!peds.length) return msg({ content: 'Nada a fazer.' }, 'stop');
    return msg({ content: null, tool_calls: peds.map((p, i) => call(`call_criar_${i}_${Date.now()}`, 'hugo_criar_pauta', { cliente: p.cliente, pedido_id: p.pedido_id, titulo: `Pauta OpenAI: ${p.pedido.slice(0, 40)}`, legenda: 'Legenda escrita pelo fallback. Chame na DM. #iaparamarketing', briefing_arte: 'Arte limpa, título grande.', texto_arte: 'Constância sem esforço', canais: ['instagram'], data_publicacao: '2030-01-10T11:00', formato_midia: 'ig_feed' })) });
  }
  return msg({ content: 'Pautas criadas.' }, 'stop');
}
const mock = http.createServer((req, res) => {
  let raw = ''; req.on('data', (c) => (raw += c)); req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {};
    if (req.url.startsWith('/anthropic/')) {
      hits.anthropic++;
      if (modo.anthropic === 'credito') return resp(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } });
      return resp(res, 500, { type: 'error', error: { type: 'api_error', message: 'simulador: modo não suportado' } });
    }
    if (req.url.startsWith('/openai/')) {
      hits.openai++;
      if (modo.openai === 'down') return resp(res, 503, { error: { message: 'Service Unavailable', type: 'server_error' } });
      if (req.url.includes('/models')) return resp(res, 200, { data: [{ id: 'gpt-5' }] });
      return resp(res, 200, hugo(body));
    }
    resp(res, 404, {});
  });
});
await new Promise((ok) => mock.listen(MOCK, ok));

/* ------------------------------------------------------------ servidor */
const env = { ...process.env, PORT: String(PORT), DATA_DIR: DIR, DRY_RUN: 'true', APP_PASSWORD: SENHA, MCP_TOKEN: 'tok', ADMIN_EMAIL: ADMIN, AUTO_TEAM_DAILY: 'false', SECRETS_DIR: './nao-existe',
  ANTHROPIC_API_KEY: 'sk-ant-simulado', ANTHROPIC_BASE_URL: `http://localhost:${MOCK}/anthropic`, OPENAI_API_KEY: 'sk-simulado', OPENAI_BASE_URL: `http://localhost:${MOCK}/openai/v1`,
  AI_PROVIDERS: 'anthropic,openai', WORKER_INTERVAL_MS: '300', AI_BACKOFF_MS: '10', AI_TOOL_SEARCH: 'false' };
for (const k of ['GEMINI_API_KEY', 'META_ACCESS_TOKEN', 'META_AD_ACCOUNT_ID', 'PUBLIC_URL', 'RENDER_EXTERNAL_URL', 'DATABASE_URL', 'RASCUNHO_SEM_IA', 'AI_MONTHLY_CAP_USD']) delete env[k];
let srv;
const subir = async () => { srv = spawn('node', ['src/server.js'], { env, stdio: 'ignore' }); for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/health')).ok) return; } catch {} await new Promise((r) => setTimeout(r, 250)); } throw new Error('servidor não subiu'); };
const derrubar = async () => { srv.kill('SIGKILL'); await new Promise((r) => setTimeout(r, 400)); };
const done = (code) => { try { srv.kill(); } catch {} mock.close(); fs.rmSync(DIR, { recursive: true, force: true }); process.exitCode = code; setTimeout(() => process.exit(code), 200).unref(); };

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`); if (!cond) fails++; };
const api = async (path, { method = 'GET', body, token } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const ate = async (fn, ms = 20000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await new Promise((r) => setTimeout(r, 250)); } };

try {
  await subir();
  let r = await api('/api/login', { method: 'POST', body: { email: ADMIN, password: SENHA } });
  const tk = r.data.token; ok(!!tk, 'admin entra');

  // 1) Claude sem créditos: o pedido é atendido pela OpenAI, com as ferramentas do Hugo
  r = await api('/api/requests', { method: 'POST', token: tk, body: { cliente: 'disco', texto: 'Post sobre constância no Instagram', formato_midia: 'ig_feed', canais: ['instagram'] } });
  const ped1 = r.data.pedido?.id;
  ok(r.status === 200 && ['ia', 'fila'].includes(r.data.automatico) && !!ped1, 'pedido registrado e enviado à fila na hora (a resposta não depende da IA)');
  const atendido = await ate(async () => (await api('/api/requests?status=atendido&cliente=disco', { token: tk })).data.pedidos?.find((p) => p.id === ped1));
  ok(!!atendido, 'Claude sem crédito: a pauta foi escrita mesmo assim (fallback para a OpenAI)');
  const itens = (await api('/api/content?cliente=disco', { token: tk })).data.items || [];
  ok(itens.some((i) => /^Pauta OpenAI: Post sobre constância/.test(i.titulo)), 'pauta criada de verdade pela ferramenta hugo_criar_pauta');
  ok(hits.anthropic === 1, `Anthropic sem crédito chamada uma única vez (sem retry inútil): ${hits.anthropic}`);
  ok(recusouNaoAutorizada, 'agente tentou ferramenta não autorizada (orçamento de anúncio): recusada pelo sistema');
  ok(!(await api('/api/pending', { token: tk })).data.length, 'nenhuma ação de campanha criada pela tentativa não autorizada');

  // 2) Saúde Operacional reflete o estado real
  r = await api('/api/saude', { token: tk });
  const an = r.data.ia?.provedores?.find((p) => p.id === 'anthropic');
  ok(r.status === 200 && an?.disjuntor.tipo === 'credito' && an.situacao === 'indisponivel', 'Saúde: Anthropic indisponível por falta de crédito');
  ok(r.data.ia.eventos.some((e) => e.tipo === 'fallback' && e.para === 'openai'), 'Saúde: histórico de fallback');
  ok(r.data.componentes.worker === 'operacional' && r.data.componentes.banco === 'operacional', 'Saúde: worker e armazenamento operacionais');
  ok(r.data.custos.por_provedor.some((p) => p.id === 'openai' && p.custo_usd > 0) && r.data.custos.estimado === true, 'Saúde: custo por provedor (estimado) registrado');
  ok(Array.isArray(r.data.integracoes) && r.data.integracoes.find((i) => i.id === 'tiktok')?.situacao === 'nao_implementada' && r.data.integracoes.find((i) => i.id === 'meta_ads')?.situacao === 'indisponivel', 'Saúde: integrações classificadas sem fingir que funcionam');
  ok(!JSON.stringify(r.data).includes('sk-simulado') && !JSON.stringify(r.data).includes('sk-ant-simulado'), 'Saúde não expõe chaves');
  r = await api('/api/saude/logs?n=200', { token: tk });
  ok(r.status === 200 && !JSON.stringify(r.data).includes('sk-simulado'), 'logs sem segredos');
  await ate(async () => (await api('/api/saude', { token: tk })).data.incidentes?.abertos?.some((i) => i.chave === 'ia_credito:anthropic'), 20000);
  ok((await api('/api/saude', { token: tk })).data.incidentes.abertos.some((i) => i.chave === 'ia_credito:anthropic' && i.severidade === 'critico'), 'alerta preventivo: falta de crédito do Claude vira incidente crítico');

  // 3) Vários clientes ao mesmo tempo: cada pauta no cliente certo
  r = await api('/api/clients', { token: tk });
  const outro = (r.data.clientes || r.data).find?.((c) => c.id === 'lumiere') ? 'lumiere' : null;
  if (outro) {
    const [a, b] = await Promise.all([
      api('/api/requests', { method: 'POST', token: tk, body: { cliente: 'disco', texto: 'Post Disco simultaneo', formato_midia: 'ig_feed' } }),
      api('/api/requests', { method: 'POST', token: tk, body: { cliente: outro, texto: 'Post Lumiere simultaneo', formato_midia: 'ig_feed' } }),
    ]);
    const okA = await ate(async () => (await api('/api/requests?status=atendido&cliente=disco', { token: tk })).data.pedidos?.some((p) => p.id === a.data.pedido?.id));
    const okB = await ate(async () => (await api(`/api/requests?status=atendido&cliente=${outro}`, { token: tk })).data.pedidos?.some((p) => p.id === b.data.pedido?.id));
    const lum = (await api(`/api/content?cliente=${outro}`, { token: tk })).data.items || [];
    const dis = (await api('/api/content?cliente=disco', { token: tk })).data.items || [];
    ok(okA && okB, 'dois clientes ao mesmo tempo: os dois pedidos atendidos');
    ok(lum.some((i) => /Lumiere simultaneo/.test(i.titulo)) && !dis.some((i) => /Lumiere simultaneo/.test(i.titulo)), 'nenhuma pauta cai no cliente errado');
  } else ok(true, '(cliente lumiere ausente: cenário de concorrência pulado)');

  // 4) Todos os provedores fora: o pedido não some, fica "Aguardando IA"
  modo.openai = 'down';
  r = await api('/api/requests', { method: 'POST', token: tk, body: { cliente: 'disco', texto: 'Post durante a queda da IA', formato_midia: 'ig_feed' } });
  const ped2 = r.data.pedido?.id;
  const tarefa = await ate(async () => (await api('/api/saude/tarefas', { token: tk })).data.tarefas?.find((t) => t.tipo === 'pedidos.atender' && t.estado === 'aguardando_ia'));
  ok(!!tarefa, 'todos os provedores indisponíveis: a tarefa fica em "Aguardando disponibilidade de IA"');
  ok((await api('/api/requests?status=aberto&cliente=disco', { token: tk })).data.pedidos?.some((p) => p.id === ped2), 'o pedido continua aberto (nada descartado)');
  // a execução sem IA continua: comandos fixos e consultas respondem
  r = await api('/api/chat', { method: 'POST', token: tk, body: { message: 'listar pauta', cliente: 'disco' } });
  ok(r.status === 200 && r.data.comando, 'sem IA: comandos fixos continuam funcionando');
  r = await api('/api/chat', { method: 'POST', token: tk, body: { message: 'qual a melhor estratégia para dezembro?', cliente: 'disco' } });
  ok(r.status === 200 && /indisponível/i.test(r.data.reply || ''), 'sem IA: o chat responde com aviso claro em vez de erro 500');

  // 5) Reinício do servidor com a tarefa guardada
  await derrubar(); await subir();
  r = await api('/api/login', { method: 'POST', body: { email: ADMIN, password: SENHA } });
  const tk2 = r.data.token;
  const depois = (await api('/api/saude/tarefas', { token: tk2 })).data.tarefas?.find((t) => t.id === tarefa.id);
  ok(depois && ['aguardando_ia', 'nova_tentativa', 'pendente', 'em_execucao'].includes(depois.estado), `reinício: a tarefa continua na fila (${depois?.estado})`);
  ok((await api('/api/saude', { token: tk2 })).data.ia.provedores.find((p) => p.id === 'anthropic').disjuntor.tipo === 'credito', 'reinício: o sistema lembra que a Anthropic está sem crédito (não volta a gastar chamadas)');

  // 6) IA voltou: reprocessar (ou esperar) e o pedido é atendido
  modo.openai = 'ok';
  await api('/api/saude/ia/openai/resetar', { method: 'POST', token: tk2 });
  r = await api(`/api/saude/tarefas/${tarefa.id}/reprocessar`, { method: 'POST', token: tk2 });
  ok(r.status === 200 || /Não dá para reprocessar/.test(r.data.error || ''), 'reprocessamento manual aceito');
  const voltou = await ate(async () => (await api('/api/requests?status=atendido&cliente=disco', { token: tk2 })).data.pedidos?.some((p) => p.id === ped2));
  ok(!!voltou, 'recuperação após indisponibilidade: o pedido guardado foi atendido');

  // 7) Ações administrativas
  r = await api('/api/saude/ia/openai/testar', { method: 'POST', token: tk2 });
  ok(r.data.ok === true, 'testar conexão de provedor');
  r = await api('/api/saude/ia', { method: 'PUT', token: tk2, body: { preferido: 'openai' } });
  ok(r.status === 200 && (await api('/api/saude', { token: tk2 })).data.ia.ordem[0] === 'openai', 'alterar provedor preferido');
  r = await api('/api/saude/alertas', { method: 'PUT', token: tk2, body: { limiares: [70, 85, 95] } });
  ok(r.status === 200 && r.data.limiares.join() === '70,85,95', 'configurar limiares de alerta');
  r = await api('/api/saude/agentes/felipe/pausar', { method: 'POST', token: tk2 });
  ok(r.data.agentes_pausados?.includes('felipe') && (await api('/api/saude', { token: tk2 })).data.agentes.find((a) => a.id === 'felipe').pausado, 'pausar agente');
  await api('/api/saude/agentes/felipe/retomar', { method: 'POST', token: tk2 });
  r = await api('/api/saude/emergencia', { method: 'POST', token: tk2, body: { pausar: true } });
  ok(r.data.pausado && (await api('/api/saude', { token: tk2 })).data.emergencia.ativa, 'botão de emergência pausa as automações');
  await api('/api/saude/emergencia', { method: 'POST', token: tk2, body: { pausar: false } });

  // 8) Isolamento: assinante não alcança a Saúde Operacional nem as ações administrativas
  r = await api('/api/cadastro', { method: 'POST', body: { email: 'dona@agencia.test', nome: 'Dona', empresa: 'Agência Teste', password: 'senha-forte-123' } });
  const tkAss = r.data.token;
  ok(!!tkAss, 'assinante criado (cadastro)');
  for (const [m, p] of [['GET', '/api/saude'], ['GET', '/api/saude/logs'], ['GET', '/api/saude/tarefas'], ['POST', '/api/saude/emergencia'], ['PUT', '/api/saude/ia'], ['POST', `/api/saude/tarefas/${tarefa.id}/cancelar`]]) {
    const x = await api(p, { method: m, token: tkAss, body: m === 'GET' ? undefined : {} });
    ok(x.status === 403, `assinante recebe 403 em ${m} ${p}`);
  }
  ok((await api('/api/saude')).status === 401, 'sem login: 401');
} catch (e) { console.error(e); fails++; }

console.log(fails ? `\n${fails} falha(s)` : '\nTodos os testes passaram');
done(fails ? 1 : 0);
