import { store } from '../store.js';
import { tenant, tetoIA, TENANT_PADRAO } from './tenants.js';

// Medição do consumo de IA por empresa e por mês (base da cobrança e dos tetos do SaaS).
// Preço em US$ por milhão de tokens. cache_w = gravação no cache (5 min, 1,25× a entrada); cache_r = leitura do cache.
const PRECOS = {
  'claude-sonnet-5-5': { in: 2, out: 10, cache_r: 0.1, cache_w: 2.5 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cache_r: 0.01, cache_w: 0.125 },
  'claude-opus-5-5': { in: 4, out: 20, cache_r: 0.2, cache_w: 5 },
};
const precoDe = (modelo) => PRECOS[modelo] || PRECOS['claude-sonnet-5-5'];
const mes = (d = new Date()) => d.toISOString().slice(0, 7);

export function custoUSD(modelo, u = {}) {
  const p = precoDe(modelo);
  return ((u.input_tokens || 0) * p.in + (u.output_tokens || 0) * p.out + (u.cache_read_input_tokens || 0) * p.cache_r + (u.cache_creation_input_tokens || 0) * p.cache_w) / 1e6;
}

export function registrarUso({ tenantId = TENANT_PADRAO, modelo, usage, origem = 'chat', cliente } = {}) {
  if (!usage) return 0;
  const uso = store.bag('uso');
  const t = (uso[tenantId] ||= {});
  const m = (t[mes()] ||= { chamadas: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, custo_usd: 0, por_origem: {}, por_cliente: {} });
  const c = custoUSD(modelo, usage);
  m.chamadas++;
  m.input += usage.input_tokens || 0;
  m.output += usage.output_tokens || 0;
  m.cache_read += usage.cache_read_input_tokens || 0;
  m.cache_write += usage.cache_creation_input_tokens || 0;
  m.custo_usd = +(m.custo_usd + c).toFixed(6);
  m.por_origem[origem] = +((m.por_origem[origem] || 0) + c).toFixed(6);
  if (cliente) m.por_cliente[cliente] = +((m.por_cliente[cliente] || 0) + c).toFixed(6);
  store.touch();
  return c;
}

export function usoDoMes(tenantId = TENANT_PADRAO, quando = mes()) {
  const m = store.bag('uso')[tenantId]?.[quando] || { chamadas: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, custo_usd: 0, por_origem: {}, por_cliente: {} };
  const entrada = m.input + m.cache_read + m.cache_write;
  return { mes: quando, ...m, aproveitamento_cache: entrada ? +(m.cache_read / entrada).toFixed(3) : 0, teto_usd: tetoIA(tenant(tenantId)) };
}

// { ok, usado_usd, teto_usd }: teto 0 = sem limite.
export function limiteIA(tenantId = TENANT_PADRAO) {
  const u = usoDoMes(tenantId);
  return { ok: !u.teto_usd || u.custo_usd < u.teto_usd, usado_usd: u.custo_usd, teto_usd: u.teto_usd };
}
