// Adaptadores dos provedores de IA. O formato CANÔNICO do sistema é o da API de mensagens da Anthropic
// (system em duas partes, messages com blocos text / tool_use / tool_result, tools com input_schema).
// Cada adaptador traduz esse formato para a API do provedor e devolve a resposta no mesmo formato canônico:
//   { content: [{type:'text',text} | {type:'tool_use',id,name,input}], stop_reason, usage, modelo }
// Assim o laço dos agentes (chat, Hugo automático, Felipe) não muda quando o provedor muda, e a troca de provedor
// no meio de uma tarefa preserva histórico, ferramentas, instruções de marca e estrutura esperada da resposta.
import Anthropic from '@anthropic-ai/sdk';
import crypto from 'node:crypto';
import { config } from '../config.js';

const TIMEOUT_MS = () => Number(process.env.AI_TIMEOUT_MS || 120_000);

// Erro normalizado de provedor: status HTTP, corpo e cabeçalho retry-after quando existirem.
export class ErroProvedor extends Error {
  constructor(provedor, message, { status, code, retryAfterMs, causa } = {}) {
    super(message);
    this.provedor = provedor; this.status = status; this.code = code; this.retryAfterMs = retryAfterMs; this.causa = causa;
  }
}

const retryAfter = (h) => {
  const v = typeof h?.get === 'function' ? h.get('retry-after') : h?.['retry-after'];
  if (!v) return undefined;
  const n = Number(v); if (!Number.isNaN(n)) return n * 1000;
  const d = Date.parse(v); return Number.isNaN(d) ? undefined : Math.max(0, d - Date.now());
};

async function postJson(provedor, url, headers, body) {
  let r;
  try {
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS()) });
  } catch (e) {
    const timeout = e?.name === 'TimeoutError' || e?.name === 'AbortError';
    throw new ErroProvedor(provedor, timeout ? `timeout após ${TIMEOUT_MS()} ms` : `falha de rede: ${e?.cause?.code || e.message}`, { code: timeout ? 'timeout' : (e?.cause?.code || 'rede'), causa: e });
  }
  const txt = await r.text();
  let j = null; try { j = JSON.parse(txt); } catch {}
  if (!r.ok) {
    const msg = j?.error?.message || j?.message || txt.slice(0, 300) || `HTTP ${r.status}`;
    throw new ErroProvedor(provedor, `${r.status} ${msg}`.slice(0, 500), { status: r.status, code: j?.error?.code || j?.error?.type || j?.error?.status, retryAfterMs: retryAfter(r.headers) });
  }
  return j;
}

/* ------------------------------------------------------------------ Anthropic */
// Recursos exclusivos da Anthropic (cache de prompt, esforço, busca de ferramentas) ficam só neste adaptador.
// Se a API recusar um deles (400), ele é desligado e a chamada refeita sem ele.
const recursos = {
  cacheAuto: process.env.AI_CACHE !== 'false',
  cache: process.env.AI_CACHE !== 'false',
  esforco: !['', 'off', 'false'].includes(process.env.AI_EFFORT || 'medium'),
  buscaFerramentas: process.env.AI_TOOL_SEARCH !== 'false',
};
export const recursosAnthropic = () => ({ ...recursos });
const NUCLEO_CHAT = ['status_sistema', 'listar_pendentes', 'rejeitar_acao', 'time_proximas_tarefas', 'marca_ver', 'conteudo_listar', 'conteudo_revisar', 'pedidos_listar', 'hugo_criar_pauta', 'formatos_ver', 'cerebro_ler', 'cerebro_buscar', 'cerebro_lembrar'];
const BUSCA_TOOL = { type: 'tool_search_tool_bm25_20251119', name: 'tool_search_tool_bm25' };
const montarFerramentas = (defs, busca) => (busca ? [BUSCA_TOOL, ...defs.map((t) => (NUCLEO_CHAT.includes(t.name) ? t : { ...t, defer_loading: true }))] : defs);
function recusado(e) {
  const m = String(e?.message || '');
  if (/tool_search|defer_loading/i.test(m) && recursos.buscaFerramentas) return 'buscaFerramentas';
  if (/output_config|effort/i.test(m) && recursos.esforco) return 'esforco';
  if (/cache_control/i.test(m) && recursos.cacheAuto) return 'cacheAuto';
  if (/cache_control/i.test(m) && recursos.cache) return 'cache';
  return null;
}
let clienteAnthropic = null; let chaveCliente = '';
export function clienteClaude() {
  if (!clienteAnthropic || chaveCliente !== config.anthropicKey) {
    chaveCliente = config.anthropicKey;
    // maxRetries 0: novas tentativas e fallback são decididos pelo gerente de provedores, nunca em duplicidade pelo SDK
    clienteAnthropic = new Anthropic({ apiKey: config.anthropicKey, maxRetries: 0, timeout: TIMEOUT_MS(), ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}) });
  }
  return clienteAnthropic;
}
// Mensagens vindas de outro provedor não têm blocos especiais da Anthropic; as da Anthropic podem ter (busca de ferramentas).
async function anthropicGerar({ modelo, system: [estavel, volatil = ''], tools, messages, max_tokens, effort, buscaFerramentas }) {
  for (;;) {
    const sys = [{ type: 'text', text: estavel, ...(recursos.cache ? { cache_control: { type: 'ephemeral' } } : {}) }];
    if (volatil) sys.push({ type: 'text', text: volatil });
    const body = { model: modelo, max_tokens, system: sys, messages };
    if (tools?.length) body.tools = montarFerramentas(tools, buscaFerramentas && recursos.buscaFerramentas);
    if (recursos.cacheAuto && recursos.cache) body.cache_control = { type: 'ephemeral' };
    if (effort && recursos.esforco) body.output_config = { effort };
    try {
      const res = await clienteClaude().messages.create(body);
      return { content: res.content, stop_reason: res.stop_reason, usage: res.usage, modelo };
    } catch (e) {
      const r = e?.status === 400 ? recusado(e) : null;
      if (r) { recursos[r] = false; console.error(`[ia] a Anthropic recusou "${r}"; seguindo sem ele`); continue; }
      const timeout = /timed? ?out/i.test(e?.message || '') || e?.name === 'APIConnectionTimeoutError';
      throw new ErroProvedor('anthropic', String(e?.message || e).slice(0, 500), { status: e?.status, code: timeout ? 'timeout' : (e?.error?.error?.type || (e?.status ? undefined : 'rede')), retryAfterMs: retryAfter(e?.headers), causa: e });
    }
  }
}
async function anthropicTestar() { await clienteClaude().models.list({ limit: 1 }); return true; }

/* ------------------------------------------------------------------ tradução comum */
// Blocos que só a Anthropic entende (busca de ferramentas no servidor, raciocínio) não vão para outro provedor.
const blocos = (c) => (typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : []);
const textoDe = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b.type === 'text' ? b.text : typeof b === 'string' ? b : '')).filter(Boolean).join('\n') : String(c ?? ''));
const resultadoTexto = (b) => (typeof b.content === 'string' ? b.content : textoDe(b.content));

/* ------------------------------------------------------------------ OpenAI (Chat Completions) */
export function paraOpenAI({ system: [estavel, volatil = ''], tools, messages }) {
  const out = [{ role: 'system', content: volatil ? `${estavel}\n\n${volatil}` : estavel }];
  for (const m of messages) {
    if (m.role === 'assistant') {
      const bs = blocos(m.content);
      const texto = bs.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      const calls = bs.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      if (!texto && !calls.length) continue;
      out.push({ role: 'assistant', content: texto || null, ...(calls.length ? { tool_calls: calls } : {}) });
    } else {
      const bs = blocos(m.content);
      for (const b of bs.filter((x) => x.type === 'tool_result')) out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: resultadoTexto(b) || '(vazio)' });
      const texto = bs.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      if (texto) out.push({ role: 'user', content: texto });
    }
  }
  const body = { messages: out };
  if (tools?.length) body.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: String(t.description || '').slice(0, 1024), parameters: t.input_schema || { type: 'object', properties: {} } } }));
  return body;
}
export function deOpenAI(j, modelo) {
  const ch = j?.choices?.[0]; const msg = ch?.message || {};
  const content = [];
  if (msg.content) content.push({ type: 'text', text: msg.content });
  for (const c of msg.tool_calls || []) {
    let input = {}; try { input = JSON.parse(c.function?.arguments || '{}'); } catch { input = { _bruto: c.function?.arguments }; }
    content.push({ type: 'tool_use', id: c.id || `call_${crypto.randomUUID().slice(0, 12)}`, name: c.function?.name, input });
  }
  const fr = ch?.finish_reason;
  const stop_reason = (msg.tool_calls || []).length ? 'tool_use' : fr === 'length' ? 'max_tokens' : 'end_turn';
  const u = j?.usage || {};
  const cached = u.prompt_tokens_details?.cached_tokens || 0;
  return { content, stop_reason, modelo, usage: { input_tokens: Math.max(0, (u.prompt_tokens || 0) - cached), output_tokens: u.completion_tokens || 0, cache_read_input_tokens: cached, cache_creation_input_tokens: 0 } };
}
async function openaiGerar(req) {
  const base = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const body = { model: req.modelo, ...paraOpenAI(req), max_completion_tokens: req.max_tokens };
  const j = await postJson('openai', `${base}/chat/completions`, { authorization: `Bearer ${config.openaiKey}` }, body);
  return deOpenAI(j, req.modelo);
}
async function openaiTestar() {
  const base = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  let r;
  try { r = await fetch(`${base}/models?limit=1`, { headers: { authorization: `Bearer ${config.openaiKey}` }, signal: AbortSignal.timeout(15000) }); }
  catch (e) { throw new ErroProvedor('openai', `falha de rede: ${e.message}`, { code: 'rede' }); }
  if (!r.ok) { const t = await r.text(); throw new ErroProvedor('openai', `${r.status} ${t.slice(0, 200)}`, { status: r.status }); }
  return true;
}

/* ------------------------------------------------------------------ Google Gemini (generateContent) */
// O Gemini aceita um subconjunto do JSON Schema (OpenAPI 3): só estas chaves passam.
const CHAVES_GEMINI = new Set(['type', 'format', 'description', 'nullable', 'enum', 'properties', 'required', 'items']);
export function esquemaGemini(s) {
  if (!s || typeof s !== 'object') return s;
  if (Array.isArray(s)) return s.map(esquemaGemini);
  const o = {};
  for (const [k, v] of Object.entries(s)) {
    if (!CHAVES_GEMINI.has(k)) continue;
    if (k === 'properties') o.properties = Object.fromEntries(Object.entries(v || {}).map(([p, d]) => [p, esquemaGemini(d)]));
    else if (k === 'items') o.items = esquemaGemini(v);
    else if (k === 'required') { if (Array.isArray(v) && v.length) o.required = v; }
    else o[k] = v;
  }
  if (o.type === 'object' && o.properties && !Object.keys(o.properties).length) delete o.properties;
  return o;
}
export function paraGemini({ system: [estavel, volatil = ''], tools, messages }) {
  const nomes = new Map(); // tool_use_id -> nome (o Gemini responde a função pelo nome)
  const contents = [];
  for (const m of messages) {
    const parts = [];
    for (const b of blocos(m.content)) {
      if (b.type === 'text' && b.text) parts.push({ text: b.text });
      else if (b.type === 'tool_use') { nomes.set(b.id, b.name); parts.push({ functionCall: { name: b.name, args: b.input ?? {} } }); }
      else if (b.type === 'tool_result') parts.push({ functionResponse: { name: nomes.get(b.tool_use_id) || 'ferramenta', response: { content: resultadoTexto(b) } } });
    }
    if (!parts.length) continue;
    const role = m.role === 'assistant' ? 'model' : 'user';
    const ult = contents[contents.length - 1];
    if (ult && ult.role === role) ult.parts.push(...parts); else contents.push({ role, parts });
  }
  const body = { systemInstruction: { parts: [{ text: volatil ? `${estavel}\n\n${volatil}` : estavel }] }, contents };
  if (tools?.length) body.tools = [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: String(t.description || '').slice(0, 1024), parameters: esquemaGemini(t.input_schema || { type: 'object' }) })) }];
  return body;
}
export function deGemini(j, modelo) {
  const cand = j?.candidates?.[0];
  const content = [];
  for (const p of cand?.content?.parts || []) {
    if (p.text) content.push({ type: 'text', text: p.text });
    if (p.functionCall) content.push({ type: 'tool_use', id: `gem_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`, name: p.functionCall.name, input: p.functionCall.args || {} });
  }
  if (!cand && j?.promptFeedback?.blockReason) throw new ErroProvedor('gemini', `400 conteúdo bloqueado pelo Gemini: ${j.promptFeedback.blockReason}`, { status: 400, code: 'bloqueado' });
  const u = j?.usageMetadata || {};
  const cached = u.cachedContentTokenCount || 0;
  const stop_reason = content.some((b) => b.type === 'tool_use') ? 'tool_use' : cand?.finishReason === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn';
  return { content, stop_reason, modelo, usage: { input_tokens: Math.max(0, (u.promptTokenCount || 0) - cached), output_tokens: u.candidatesTokenCount || 0, cache_read_input_tokens: cached, cache_creation_input_tokens: 0 } };
}
const geminiBase = () => (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
async function geminiGerar(req) {
  const body = { ...paraGemini(req), generationConfig: { maxOutputTokens: req.max_tokens } };
  const j = await postJson('gemini', `${geminiBase()}/models/${encodeURIComponent(req.modelo)}:generateContent`, { 'x-goog-api-key': config.geminiKey }, body);
  return deGemini(j, req.modelo);
}
async function geminiTestar() {
  let r;
  try { r = await fetch(`${geminiBase()}/models?pageSize=1`, { headers: { 'x-goog-api-key': config.geminiKey }, signal: AbortSignal.timeout(15000) }); }
  catch (e) { throw new ErroProvedor('gemini', `falha de rede: ${e.message}`, { code: 'rede' }); }
  if (!r.ok) { const t = await r.text(); throw new ErroProvedor('gemini', `${r.status} ${t.slice(0, 200)}`, { status: r.status }); }
  return true;
}

/* ------------------------------------------------------------------ catálogo */
// Modelos por faixa de complexidade. Todos configuráveis por variável de ambiente; confirme os nomes vigentes
// na documentação de cada provedor antes de trocar (os padrões abaixo são os usados neste projeto em 12/2026).
export const PROVEDORES = {
  anthropic: {
    nome: 'Anthropic Claude',
    chave: () => config.anthropicKey,
    modelos: () => ({
      simples: process.env.ANTHROPIC_MODEL_SIMPLES || process.env.AI_MODEL_RAPIDO || 'claude-haiku-5-5',
      medio: config.model,
      complexo: process.env.ANTHROPIC_MODEL_COMPLEXO || config.model,
    }),
    gerar: anthropicGerar, testar: anthropicTestar,
  },
  openai: {
    nome: 'OpenAI',
    chave: () => (process.env.OPENAI_TEXT === 'false' ? '' : config.openaiKey),
    modelos: () => ({
      simples: process.env.OPENAI_MODEL_SIMPLES || 'gpt-5-mini',
      medio: process.env.OPENAI_MODEL || 'gpt-5',
      complexo: process.env.OPENAI_MODEL_COMPLEXO || process.env.OPENAI_MODEL || 'gpt-5',
    }),
    gerar: openaiGerar, testar: openaiTestar,
  },
  gemini: {
    nome: 'Google Gemini',
    chave: () => config.geminiKey,
    modelos: () => ({
      simples: process.env.GEMINI_MODEL_SIMPLES || 'gemini-2.5-flash',
      medio: process.env.GEMINI_MODEL || 'gemini-2.5-pro',
      complexo: process.env.GEMINI_MODEL_COMPLEXO || process.env.GEMINI_MODEL || 'gemini-2.5-pro',
    }),
    gerar: geminiGerar, testar: geminiTestar,
  },
};
