import { store } from '../store.js';
import { tenant, tetoIA, TENANT_PADRAO } from './tenants.js';

// Medição do consumo de IA por empresa e por mês (base da cobrança e dos tetos do SaaS).
// Preço em US$ por milhão de tokens. cache_w = gravação no cache (5 min, 1,25× a entrada); cache_r = leitura do cache.
// Os preços de OpenAI e Gemini são ESTIMATIVAS (tabela pública vigente quando o código foi escrito). Para corrigir sem
// deploy de código, defina AI_PRICES_JSON, ex.: {"gpt-5":{"in":1.25,"out":10,"cache_r":0.125,"cache_w":0}}.
const PRECOS_BASE = {
  'claude-sonnet-5-5': { in: 2, out: 10, cache_r: 0.1, cache_w: 2.5 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cache_r: 0.01, cache_w: 0.125 },
  'claude-opus-5-5': { in: 4, out: 20, cache_r: 0.2, cache_w: 5 },
  'gpt-5': { in: 1.25, out: 10, cache_r: 0.125, cache_w: 0 },
  'gpt-5-mini': { in: 0.25, out: 2, cache_r: 0.025, cache_w: 0 },
  'gemini-2.5-pro': { in: 1.25, out: 10, cache_r: 0.31, cache_w: 0 },
  'gemini-2.5-flash': { in: 0.3, out: 2.5, cache_r: 0.075, cache_w: 0 },
};
let PRECOS = PRECOS_BASE;
try { if (process.env.AI_PRICES_JSON) PRECOS = { ...PRECOS_BASE, ...JSON.parse(process.env.AI_PRICES_JSON) }; } catch { console.error('[uso] AI_PRICES_JSON inválido; usando a tabela padrão'); }
export const precoDe = (modelo) => PRECOS[modelo] || PRECOS['claude-sonnet-5-5'];
export const precoConhecido = (modelo) => !!PRECOS[modelo];
const mes = (d = new Date()) => d.toISOString().slice(0, 7);
const dia = (d = new Date()) => d.toISOString().slice(0, 10);

export function custoUSD(modelo, u = {}) {
  const p = precoDe(modelo);
  return ((u.input_tokens || 0) * p.in + (u.output_tokens || 0) * p.out + (u.cache_read_input_tokens || 0) * p.cache_r + (u.cache_creation_input_tokens || 0) * p.cache_w) / 1e6;
}

const vazio = () => ({ chamadas: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, custo_usd: 0, por_origem: {}, por_cliente: {}, por_provedor: {}, por_dia: {} });
const soma = (o, k, c) => { o[k] = +((o[k] || 0) + c).toFixed(6); };

export function registrarUso({ tenantId = TENANT_PADRAO, modelo, usage, origem = 'chat', cliente, provedor = 'anthropic' } = {}) {
  if (!usage) return 0;
  const uso = store.bag('uso');
  const t = (uso[tenantId] ||= {});
  const m = (t[mes()] ||= vazio());
  m.por_provedor ||= {}; m.por_dia ||= {};
  const c = custoUSD(modelo, usage);
  m.chamadas++;
  m.input += usage.input_tokens || 0;
  m.output += usage.output_tokens || 0;
  m.cache_read += usage.cache_read_input_tokens || 0;
  m.cache_write += usage.cache_creation_input_tokens || 0;
  m.custo_usd = +(m.custo_usd + c).toFixed(6);
  soma(m.por_origem, origem, c);
  if (cliente) soma(m.por_cliente, cliente, c);
  soma(m.por_provedor, provedor, c);
  soma(m.por_dia, dia(), c);
  store.touch();
  return c;
}

export function usoDoMes(tenantId = TENANT_PADRAO, quando = mes()) {
  const m = { ...vazio(), ...(store.bag('uso')[tenantId]?.[quando] || {}) };
  const entrada = m.input + m.cache_read + m.cache_write;
  return { mes: quando, ...m, aproveitamento_cache: entrada ? +(m.cache_read / entrada).toFixed(3) : 0, teto_usd: tetoIA(tenant(tenantId)), custo_estimado: true };
}

// Gasto da plataforma inteira no mês (todos os projetos): base do teto global AI_GLOBAL_MONTHLY_CAP_USD.
export function usoGlobalDoMes(quando = mes()) {
  let custo = 0, chamadas = 0; const por_projeto = {};
  for (const [tid, meses] of Object.entries(store.bag('uso') || {})) {
    const m = meses?.[quando]; if (!m) continue;
    custo += m.custo_usd || 0; chamadas += m.chamadas || 0; por_projeto[tid] = m.custo_usd || 0;
  }
  return { mes: quando, custo_usd: +custo.toFixed(6), chamadas, por_projeto };
}

// { ok, usado_usd, teto_usd }: teto 0 = sem limite.
export function limiteIA(tenantId = TENANT_PADRAO) {
  const u = usoDoMes(tenantId);
  return { ok: !u.teto_usd || u.custo_usd < u.teto_usd, usado_usd: u.custo_usd, teto_usd: u.teto_usd };
}
