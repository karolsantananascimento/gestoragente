// Gerente de provedores de IA (AI Provider Manager). TODA chamada de IA do sistema passa por aqui.
//
// Fluxo de uma chamada:
//  1. Confere orçamento (projeto, cliente e plataforma). Orçamento estourado não troca de provedor: a tarefa espera.
//  2. Escolhe os provedores candidatos: autorizados (AI_PROVIDERS / Saúde Operacional), configurados (chave presente)
//     e com o disjuntor (circuit breaker) permitindo. O preferido vai primeiro; opcionalmente ordena por custo.
//  3. Escolhe o modelo do provedor pela complexidade da tarefa (simples / medio / complexo).
//  4. Falha transitória (sobrecarga, 5xx, timeout, rede) → nova tentativa no MESMO provedor com backoff exponencial.
//  5. Falha definitiva (sem crédito, chave inválida, limite de requisições, modelo indisponível) → abre o disjuntor
//     desse provedor e passa para o próximo. Sem crédito / chave inválida NÃO são tentados de novo a cada chamada.
//  6. Nenhum disponível → lança SemProvedorError. Quem chamou preserva a tarefa (fila: "aguardando IA").
//
// O formato das mensagens é o canônico (Anthropic); a tradução fica em adaptadores.js. Contexto do cliente, memória,
// histórico, instruções de marca, ferramentas e permissões estão nas mensagens e no system, então trocam de provedor junto.
import crypto from 'node:crypto';
import { store } from '../store.js';
import { PROVEDORES, ErroProvedor, recursosAnthropic } from './adaptadores.js';
import { registrarUso, usoDoMes, usoGlobalDoMes, limiteIA, precoDe } from '../saas/uso.js';
import { projetoDoCliente, TENANT_PADRAO } from '../saas/tenants.js';

export class SemProvedorError extends Error {
  constructor(tentativas, message) { super(message || 'Nenhum provedor de IA disponível agora.'); this.code = 'sem_ia'; this.tentativas = tentativas; }
}
export class OrcamentoError extends Error {
  constructor(message, escopo) { super(message); this.code = 'orcamento'; this.escopo = escopo; }
}

/* ------------------------------------------------------------------ classificação de erros */
// tipo: credito | auth | rate_limit | sobrecarga | servidor | timeout | rede | modelo | requisicao | desconhecido
// retry = vale tentar de novo no mesmo provedor; fallback = vale tentar outro provedor.
export function classificar(e) {
  const m = String(e?.message || e || ''); const st = e?.status; const code = String(e?.code || '');
  if (st === 402 || /credit balance|billing|purchase credits|insufficient_quota|exceeded your current quota|quota exceeded|payment required/i.test(m) || /insufficient_quota|billing/i.test(code)) return { tipo: 'credito', retry: false, fallback: true };
  if (st === 401 || st === 403 || /invalid x-api-key|invalid api key|incorrect api key|authentication|api key not valid|permission_denied|unauthorized/i.test(m)) return { tipo: 'auth', retry: false, fallback: true };
  if (st === 429 || /rate.?limit|resource_exhausted|too many requests/i.test(m)) return { tipo: 'rate_limit', retry: (e?.retryAfterMs ?? 99e3) <= 10_000, fallback: true, esperaMs: e?.retryAfterMs };
  if (st === 529 || /overloaded/i.test(m)) return { tipo: 'sobrecarga', retry: true, fallback: true };
  if (st === 404 || /model.*(not found|does not exist|not_found|unavailable)|not_found_error/i.test(m)) return { tipo: 'modelo', retry: false, fallback: true };
  if (code === 'timeout' || /timed? ?out|timeout/i.test(m)) return { tipo: 'timeout', retry: true, fallback: true };
  if (st >= 500) return { tipo: 'servidor', retry: true, fallback: true };
  if (!st && (code === 'rede' || /ECONNRESET|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|fetch failed|socket hang up|network|connection error/i.test(m + code))) return { tipo: 'rede', retry: true, fallback: true };
  if (st === 400 || st === 413 || st === 422) return { tipo: 'requisicao', retry: false, fallback: true };
  return { tipo: 'desconhecido', retry: false, fallback: true };
}
const ROTULO = {
  credito: 'sem crédito', auth: 'chave recusada', rate_limit: 'limite de requisições', sobrecarga: 'sobrecarregado', servidor: 'erro no servidor do provedor',
  timeout: 'sem resposta (timeout)', rede: 'falha de conexão', modelo: 'modelo indisponível', requisicao: 'requisição recusada', desconhecido: 'erro', orcamento: 'teto de gasto atingido',
};
export const rotuloErro = (tipo) => ROTULO[tipo] || tipo;

/* ------------------------------------------------------------------ configuração */
const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const MIN = 60e3;
const ia = () => { const b = store.bag('ia'); b.circuitos ||= {}; b.eventos ||= []; b.config ||= {}; return b; };
export const IDS = Object.keys(PROVEDORES);

// Ordem autorizada: Saúde Operacional (gravada) > AI_PROVIDERS > padrão. Provedor fora da lista nunca é usado.
function ordemAutorizada() {
  const c = ia().config;
  const lista = (Array.isArray(c.ordem) && c.ordem.length ? c.ordem : String(env('AI_PROVIDERS', 'anthropic,openai,gemini')).split(/[,\s]+/))
    .map((x) => x.trim().toLowerCase()).filter((x) => PROVEDORES[x]);
  const unica = [...new Set(lista)];
  const pref = c.preferido && unica.includes(c.preferido) ? c.preferido : null;
  return pref ? [pref, ...unica.filter((x) => x !== pref)] : unica;
}
const desabilitado = (id) => (ia().config.desabilitados || []).includes(id);
export const configurado = (id) => !!PROVEDORES[id]?.chave();
const fp = (id) => crypto.createHash('sha256').update(String(PROVEDORES[id]?.chave() || '')).digest('hex').slice(0, 12);

/* ------------------------------------------------------------------ disjuntor (circuit breaker) */
// Estado persistido: provedor sem crédito continua "aberto" depois de um reinício (não queima chamadas à toa).
const circ = (id) => {
  const c = (ia().circuitos[id] ||= { estado: 'fechado', falhas_seguidas: 0 });
  // chave trocada no servidor: o motivo "chave recusada / sem crédito" pode não valer mais → volta a testar
  if (c.estado !== 'fechado' && c.chave_fp && c.chave_fp !== fp(id)) Object.assign(c, { estado: 'fechado', falhas_seguidas: 0, ate: null, motivo: 'chave trocada' });
  return c;
};
const sondando = new Set(); // provedores em "meio aberto" com uma chamada de teste em andamento
function permite(id) {
  const c = circ(id);
  if (c.estado === 'fechado') return true;
  if (c.ate && Date.parse(c.ate) <= Date.now() && !sondando.has(id)) return true; // meio aberto: deixa UMA chamada testar
  return false;
}
const DURACAO = { credito: () => Number(env('AI_CB_CREDITO_MIN', 30)) * MIN, auth: () => Number(env('AI_CB_AUTH_MIN', 360)) * MIN, modelo: () => 30 * MIN };
function abrir(id, tipo, msg, esperaMs) {
  const c = circ(id);
  let dur;
  if (DURACAO[tipo]) dur = DURACAO[tipo]();
  else if (tipo === 'rate_limit') dur = Math.min(15 * MIN, Math.max(30e3, esperaMs || 60e3));
  else { c.aberturas = (c.aberturas || 0) + 1; dur = Math.min(15 * MIN, 2 * MIN * 2 ** Math.min(3, c.aberturas - 1)); }
  Object.assign(c, { estado: 'aberto', tipo, motivo: String(msg).slice(0, 240), aberto_em: new Date().toISOString(), ate: new Date(Date.now() + dur).toISOString(), chave_fp: fp(id) });
  evento({ tipo: 'disjuntor_aberto', provedor: id, erro: tipo, ate: c.ate });
  store.touch();
}
function fechar(id) {
  const c = circ(id);
  const reabriu = c.estado !== 'fechado';
  Object.assign(c, { estado: 'fechado', falhas_seguidas: 0, ate: null, tipo: null, motivo: '', aberturas: 0, ultimo_sucesso: new Date().toISOString() });
  if (reabriu) { evento({ tipo: 'disjuntor_fechado', provedor: id }); store.touch(); }
}

/* ------------------------------------------------------------------ métricas e eventos */
const metricas = {}; // em memória: latência e contagens desde o início do processo
const met = (id) => (metricas[id] ||= { chamadas: 0, sucessos: 0, erros: 0, por_tipo: {}, latencias: [] });
function medir(id, ms, ok, tipo) {
  const m = met(id); m.chamadas++;
  if (ok) { m.sucessos++; m.latencias.push(ms); if (m.latencias.length > 100) m.latencias.shift(); m.ultimo_sucesso = new Date().toISOString(); }
  else { m.erros++; m.por_tipo[tipo] = (m.por_tipo[tipo] || 0) + 1; m.ultimo_erro = new Date().toISOString(); }
}
export function evento(e) {
  const l = ia().eventos; l.unshift({ at: new Date().toISOString(), ...e }); if (l.length > 200) l.length = 200; store.touch();
}
const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

/* ------------------------------------------------------------------ orçamento */
function conferirOrcamento(tenantId, cliente) {
  const lt = limiteIA(tenantId);
  if (!lt.ok) throw new OrcamentoError(`O teto de IA do mês deste projeto foi atingido (US$ ${lt.usado_usd.toFixed(2)} de US$ ${lt.teto_usd}).`, 'projeto');
  const tetoCli = Number(ia().config.teto_cliente_usd ?? env('AI_CLIENT_MONTHLY_CAP_USD', 0)) || 0;
  if (tetoCli && cliente) {
    const gasto = usoDoMes(tenantId).por_cliente?.[cliente] || 0;
    if (gasto >= tetoCli) throw new OrcamentoError(`O teto de IA do mês deste cliente foi atingido (US$ ${gasto.toFixed(2)} de US$ ${tetoCli}).`, 'cliente');
  }
  const tetoGlobal = Number(ia().config.teto_global_usd ?? env('AI_GLOBAL_MONTHLY_CAP_USD', 0)) || 0;
  if (tetoGlobal) { const g = usoGlobalDoMes(); if (g.custo_usd >= tetoGlobal) throw new OrcamentoError(`O teto global de IA da plataforma foi atingido (US$ ${g.custo_usd.toFixed(2)} de US$ ${tetoGlobal}).`, 'global'); }
}

/* ------------------------------------------------------------------ cache de respostas */
// Só para chamadas que pedem (cache:true) e sem efeito colateral. Chave isolada por projeto + cliente.
const cache = new Map(); const CACHE_MAX = 300;
const CACHE_TTL = () => Number(env('AI_RESPONSE_CACHE_MIN', 360)) * MIN;
const chaveCache = (tenantId, cliente, req) => crypto.createHash('sha256').update(JSON.stringify([tenantId, cliente || '', req.complexidade, req.system, req.messages, (req.tools || []).map((t) => t.name)])).digest('hex');

/* ------------------------------------------------------------------ complexidade */
// Pedido com nome de modelo da Anthropic vira faixa de complexidade nos outros provedores.
export function complexidadeDe({ complexidade, model }) {
  if (complexidade) return complexidade;
  if (/haiku|mini|flash/i.test(model || '')) return 'simples';
  if (/opus/i.test(model || '')) return 'complexo';
  return 'medio';
}
function modeloPara(id, req) {
  if (id === 'anthropic' && req.model) return req.model; // quem chamou escolheu um modelo da Anthropic: respeita
  return PROVEDORES[id].modelos()[complexidadeDe(req)];
}

export function candidatos(req = {}) {
  let ids = ordemAutorizada().filter((id) => !desabilitado(id) && configurado(id));
  if (env('AI_PRIORIZAR_CUSTO', 'false') === 'true' || ia().config.priorizar_custo) {
    const preco = (id) => { const p = precoDe(modeloPara(id, req)); return p.in + p.out; };
    ids = [...ids].sort((a, b) => preco(a) - preco(b));
  }
  return ids;
}

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));
const RETRIES = () => Math.max(0, Number(env('AI_RETRIES', 2)));
const BACKOFF = () => Number(env('AI_BACKOFF_MS', 1000));

/**
 * Gera uma resposta. req: { model?, complexidade?, system:[estavel, volatil], tools?, messages, max_tokens, effort?, buscaFerramentas?, cache? }
 * ctx: { origem, cliente, tenantId }
 * Devolve a resposta no formato canônico + { provedor, modelo, fallback }.
 */
export async function gerar(req, { origem = 'chat', cliente, tenantId } = {}) {
  const tid = tenantId || (cliente ? projetoDoCliente(cliente) : null) || TENANT_PADRAO;
  conferirOrcamento(tid, cliente);
  let chave = null;
  if (req.cache && !req.tools?.length) {
    chave = chaveCache(tid, cliente, req);
    const h = cache.get(chave);
    if (h && h.ate > Date.now()) return { ...h.res, do_cache: true };
  }
  const ids = candidatos(req);
  if (!ids.length) throw new SemProvedorError([], 'Nenhum provedor de IA configurado e autorizado (ANTHROPIC_API_KEY, OPENAI_API_KEY ou GEMINI_API_KEY).');
  const tentativas = [];
  for (const id of ids) {
    if (!permite(id)) { const c = circ(id); tentativas.push({ provedor: id, tipo: c.tipo || 'aberto', erro: `indisponível até ${c.ate}: ${c.motivo || ''}`, pulado: true }); continue; }
    const meioAberto = circ(id).estado !== 'fechado';
    if (meioAberto) sondando.add(id);
    const modelo = modeloPara(id, req);
    try {
      for (let n = 0; ; n++) {
        const t0 = Date.now();
        try {
          const res = await PROVEDORES[id].gerar({ ...req, modelo });
          medir(id, Date.now() - t0, true);
          fechar(id);
          registrarUso({ tenantId: tid, modelo, usage: res.usage, origem, cliente, provedor: id });
          const fallback = id !== ids[0] || tentativas.length > 0;
          if (fallback) evento({ tipo: 'fallback', de: tentativas.map((t) => `${t.provedor}:${t.tipo}`).join(','), para: id, origem, cliente: cliente || null });
          const out = { ...res, provedor: id, modelo, fallback };
          if (chave) { cache.set(chave, { res: out, ate: Date.now() + CACHE_TTL() }); if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value); }
          return out;
        } catch (e) {
          const cl = classificar(e);
          medir(id, Date.now() - t0, false, cl.tipo);
          if (cl.retry && n < RETRIES() && !meioAberto) {
            const espera = cl.esperaMs ?? Math.min(15_000, BACKOFF() * 2 ** n + Math.floor(Math.random() * 250));
            await dormir(espera); continue;
          }
          throw Object.assign(e, { _cl: cl });
        }
      }
    } catch (e) {
      const cl = e._cl || classificar(e);
      tentativas.push({ provedor: id, tipo: cl.tipo, erro: String(e.message || e).slice(0, 240) });
      if (['credito', 'auth', 'rate_limit', 'modelo'].includes(cl.tipo) || meioAberto) abrir(id, cl.tipo, e.message, cl.esperaMs);
      else if (['sobrecarga', 'servidor', 'timeout', 'rede'].includes(cl.tipo)) { const c = circ(id); c.falhas_seguidas = (c.falhas_seguidas || 0) + 1; c.ultimo_erro = String(e.message).slice(0, 240); if (c.falhas_seguidas >= 3) abrir(id, cl.tipo, e.message); else store.touch(); }
      if (!cl.fallback) break;
    } finally { sondando.delete(id); }
  }
  evento({ tipo: 'sem_provedor', origem, cliente: cliente || null, tentativas: tentativas.map((t) => `${t.provedor}:${t.tipo}`).join(',') });
  throw new SemProvedorError(tentativas, `Nenhum provedor de IA respondeu: ${tentativas.map((t) => `${PROVEDORES[t.provedor]?.nome || t.provedor} (${rotuloErro(t.tipo)})`).join('; ')}.`);
}

/* ------------------------------------------------------------------ consultas para o resto do sistema */
export const algumConfigurado = () => candidatos().length > 0;
// "Disponível" = configurado, autorizado e com o disjuntor permitindo (ou prestes a testar de novo).
export const algumDisponivel = () => candidatos().some(permite);
export function motivoIndisponivel() {
  const ids = ordemAutorizada();
  if (!candidatos().length) return 'Nenhum provedor de IA configurado (ANTHROPIC_API_KEY, OPENAI_API_KEY ou GEMINI_API_KEY).';
  return ids.filter((id) => configurado(id) && !desabilitado(id)).map((id) => { const c = circ(id); return `${PROVEDORES[id].nome}: ${c.estado === 'fechado' ? 'ok' : `${rotuloErro(c.tipo)} (nova tentativa após ${new Date(c.ate).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Recife' })})`}`; }).join('; ');
}
// Próximo momento em que algum provedor volta a ser testável (para a fila reagendar a tarefa).
export function proximaDisponibilidade() {
  const ts = candidatos().map((id) => (permite(id) ? Date.now() : Date.parse(circ(id).ate || 0) || Date.now() + 5 * MIN));
  return ts.length ? Math.min(...ts) : Date.now() + 30 * MIN;
}

export function estado() {
  const ordem = ordemAutorizada();
  return {
    ordem, preferido: ia().config.preferido || null, desabilitados: ia().config.desabilitados || [],
    priorizar_custo: env('AI_PRIORIZAR_CUSTO', 'false') === 'true' || !!ia().config.priorizar_custo,
    teto_cliente_usd: Number(ia().config.teto_cliente_usd ?? env('AI_CLIENT_MONTHLY_CAP_USD', 0)) || 0,
    teto_global_usd: Number(ia().config.teto_global_usd ?? env('AI_GLOBAL_MONTHLY_CAP_USD', 0)) || 0,
    recursos_anthropic: recursosAnthropic(),
    provedores: IDS.map((id) => {
      const c = circ(id); const m = met(id);
      const autorizado = ordem.includes(id) && !desabilitado(id);
      const situacao = !configurado(id) ? 'aguardando_configuracao' : !autorizado ? 'desabilitado' : c.estado === 'fechado' ? (c.falhas_seguidas ? 'instavel' : 'operacional') : permite(id) ? 'em_teste' : 'indisponivel';
      return {
        id, nome: PROVEDORES[id].nome, configurado: configurado(id), autorizado, situacao, modelos: PROVEDORES[id].modelos(),
        disjuntor: { estado: c.estado, tipo: c.tipo || null, motivo: c.motivo || '', ate: c.ate || null, falhas_seguidas: c.falhas_seguidas || 0 },
        chamadas: m.chamadas, sucessos: m.sucessos, erros: m.erros, erros_por_tipo: m.por_tipo,
        latencia_media_ms: m.latencias.length ? Math.round(m.latencias.reduce((a, b) => a + b, 0) / m.latencias.length) : null,
        latencia_p95_ms: pct(m.latencias, 0.95), ultimo_sucesso: c.ultimo_sucesso || m.ultimo_sucesso || null, ultimo_erro: m.ultimo_erro || null,
        saldo: 'desconhecido (os provedores não oferecem API confiável de saldo; o sistema usa o consumo estimado e os erros reais de faturamento)',
      };
    }),
    eventos: ia().eventos.slice(0, 50),
  };
}

export async function testar(id) {
  if (!PROVEDORES[id]) return { ok: false, erro: 'Provedor desconhecido.' };
  if (!configurado(id)) return { ok: false, erro: 'Sem chave configurada no servidor.' };
  const t0 = Date.now();
  try { await PROVEDORES[id].testar(); medir(id, Date.now() - t0, true); fechar(id); evento({ tipo: 'teste_ok', provedor: id }); return { ok: true, ms: Date.now() - t0 }; }
  catch (e) { const cl = classificar(e); medir(id, Date.now() - t0, false, cl.tipo); if (['credito', 'auth'].includes(cl.tipo)) abrir(id, cl.tipo, e.message); evento({ tipo: 'teste_falhou', provedor: id, erro: cl.tipo }); return { ok: false, tipo: cl.tipo, erro: `${rotuloErro(cl.tipo)}: ${String(e.message).slice(0, 200)}` }; }
}
export function resetar(id) { if (!PROVEDORES[id]) return { error: 'Provedor desconhecido.' }; fechar(id); circ(id).aberturas = 0; evento({ tipo: 'disjuntor_resetado', provedor: id }); return { ok: true }; }

export function configurar(p = {}, by = 'admin') {
  const c = ia().config;
  if (p.preferido !== undefined) { if (p.preferido && !PROVEDORES[p.preferido]) return { error: 'Provedor preferido inválido.' }; c.preferido = p.preferido || null; }
  if (p.ordem !== undefined) { const o = (Array.isArray(p.ordem) ? p.ordem : []).filter((x) => PROVEDORES[x]); if (!o.length) return { error: 'Informe pelo menos um provedor autorizado.' }; c.ordem = [...new Set(o)]; }
  if (p.desabilitados !== undefined) c.desabilitados = (Array.isArray(p.desabilitados) ? p.desabilitados : []).filter((x) => PROVEDORES[x]);
  if (p.priorizar_custo !== undefined) c.priorizar_custo = !!p.priorizar_custo;
  for (const k of ['teto_cliente_usd', 'teto_global_usd']) if (p[k] !== undefined) { const n = Number(p[k]); if (!(n >= 0)) return { error: `${k} inválido.` }; c[k] = n; }
  evento({ tipo: 'config_ia', by, config: { ...c } });
  store.log({ type: 'ia_config', by, config: { ...c } });
  return { ok: true, config: { ...c } };
}

// Mensagem em português para mostrar ao usuário a partir de um erro de IA.
export function mensagemErro(e) {
  if (e?.code === 'sem_ia' || e?.code === 'orcamento') return e.message;
  const cl = classificar(e);
  if (cl.tipo === 'credito') return 'A conta do provedor de IA está sem crédito. Enquanto isso, o sistema usa outro provedor configurado ou guarda a tarefa para quando a IA voltar.';
  if (cl.tipo === 'auth') return 'A chave do provedor de IA foi recusada (inválida ou revogada). Gere outra e atualize no Render.';
  if (cl.tipo === 'rate_limit' || cl.tipo === 'sobrecarga') return 'O provedor de IA está limitando as chamadas agora. Tente de novo em instantes.';
  return String(e?.message || e).slice(0, 200);
}
