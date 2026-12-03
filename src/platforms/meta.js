import { config } from '../config.js';
import { httpJson, NotConfigured } from '../http.js';
import { contasDe } from './social.js';
import fs from 'node:fs';
import { store } from '../store.js';
import { videoExiste, videoCaminho, videoTamanho, apagarVideo } from '../videos.js';
import { chaveDe, clienteAtual, comCliente, usaChavesDoServidor } from '../chaves.js';

// Só o token é obrigatório. A conta de anúncio pode vir de META_AD_ACCOUNT_ID ou ser informada em cada chamada.
// Com um cliente em contexto (parâmetro "cliente" das ferramentas), usa as chaves dele (aba Chaves); senão, as do Render.
function requireMeta() {
  const cl = clienteAtual(); const srv = usaChavesDoServidor(cl);
  const m = { ...config.meta, token: chaveDe(cl, 'meta_token') || (srv ? config.meta.token : ''), adAccountId: chaveDe(cl, 'meta_ad_account_id') || (srv ? config.meta.adAccountId : ''), pixelId: chaveDe(cl, 'meta_pixel_id') || (srv ? config.meta.pixelId : '') };
  if (!m.token) throw new NotConfigured('Meta Ads', ['META_ACCESS_TOKEN (ou o token da Meta na aba Chaves do cliente)']);
  return m;
}

const base = () => `https://graph.facebook.com/${config.meta.version}`;
const acct = (id) => {
  const v = String(id || chaveDe(clienteAtual(), 'meta_ad_account_id') || (usaChavesDoServidor(clienteAtual()) ? config.meta.adAccountId : '') || '').trim();
  if (!v) throw new NotConfigured('Meta Ads', ['META_AD_ACCOUNT_ID (ou informe ad_account_id; use meta_listar_contas para descobrir)']);
  return v.startsWith('act_') ? v : `act_${v}`;
};

async function get(path, params = {}) {
  const m = requireMeta();
  const qs = new URLSearchParams({ ...params, access_token: m.token }).toString();
  return httpJson(`${base()}/${path}?${qs}`);
}
async function post(path, params = {}) {
  const m = requireMeta();
  return httpJson(`${base()}/${path}`, { method: 'POST', form: { ...params, access_token: m.token } });
}

const PRESETS = ['today', 'yesterday', 'last_3d', 'last_7d', 'last_14d', 'last_30d', 'this_month', 'last_month'];
// Moedas sem centavos na API de anúncios do Meta (menor unidade = 1 unidade da moeda).
const ZERO_DEC = new Set(['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);
const fromMinor = (v, cur) => (v === undefined || v === null || v === '' ? 0 : Number(v) / (ZERO_DEC.has(String(cur).toUpperCase()) ? 1 : 100));
// Segue a paginação do Graph API (até 10 páginas) para não cortar campanhas.
async function getAll(path, params = {}) {
  let r = await get(path, params); const out = [...(r.data || [])];
  for (let i = 0; i < 10 && r.paging?.next; i++) {
    const m = requireMeta(); const u = new URL(r.paging.next);
    if (u.hostname !== 'graph.facebook.com') break;
    r = await httpJson(r.paging.next.replace(/access_token=[^&]+/, `access_token=${encodeURIComponent(m.token)}`)); out.push(...(r.data || []));
  }
  return out;
}
const cents = (brl) => String(Math.round(Number(brl) * 100)); // BRL → centavos (menor unidade)

async function currentDailyBudget(objectId) {
  const r = await get(objectId, { fields: 'daily_budget,name' });
  return { brl: r.daily_budget ? Number(r.daily_budget) / 100 : 0, name: r.name };
}

const metaToolsBase = [
  {
    name: 'meta_listar_contas',
    platform: 'meta',
    risk: 'read',
    description: 'Lista as contas de anúncio do Meta que o token enxerga (id no formato act_..., nome, moeda, status e total gasto). Use para descobrir o ID da conta antes das demais ferramentas.',
    params: {},
    handler: async () => {
      const r = { data: await getAll('me/adaccounts', { fields: 'id,name,account_status,currency,amount_spent,business{name}', limit: '100' }) };
      const status = { 1: 'ATIVA', 2: 'DESATIVADA', 3: 'COM PENDÊNCIA DE PAGAMENTO', 7: 'EM ANÁLISE', 9: 'EM PERÍODO DE CARÊNCIA', 100: 'ENCERRAMENTO PENDENTE', 101: 'ENCERRADA' };
      return (r.data || []).map((a) => ({
        id: a.id, nome: a.name, empresa: a.business?.name || null, moeda: a.currency,
        status: status[a.account_status] || String(a.account_status),
        gasto_vitalicio: fromMinor(a.amount_spent, a.currency), // total desde a criação da conta, NÃO é o gasto do período
      }));
    },
  },
  {
    name: 'meta_buscar_interesses',
    platform: 'meta',
    risk: 'read',
    description: 'Busca interesses de segmentação no Meta a partir de um termo (ex.: "estética facial", "harmonização"). Devolve id, nome e tamanho estimado. Use para ligar o perfil do público que o usuário descreveu aos interesses reais do Meta.',
    params: { busca: { type: 'string', desc: 'Termo do interesse', required: true } },
    handler: async ({ busca }) => buscarInteresses(busca),
  },
  {
    name: 'meta_listar_publicos',
    platform: 'meta',
    risk: 'read',
    description: 'Lista os públicos personalizados da conta de anúncio do Meta (id, nome, tipo e tamanho estimado) para incluir ou excluir na segmentação.',
    params: { ad_account_id: { type: 'string', desc: 'Conta de anúncio (act_...). Padrão: a configurada.' } },
    handler: async ({ ad_account_id }) => listarPublicos(ad_account_id),
  },
  {
    name: 'meta_buscar_localizacoes',
    platform: 'meta',
    risk: 'read',
    description: 'Busca cidades e estados no Meta para segmentar o público com localização exata (ex.: "Recife", "João Pessoa", "Pernambuco"). Devolve tipo (city/region), chave, nome e estado. Use antes de montar o público de uma campanha.',
    params: { busca: { type: 'string', desc: 'Nome da cidade ou do estado', required: true }, pais: { type: 'string', desc: 'Código do país (padrão BR)' } },
    handler: async ({ busca, pais = 'BR' }) => buscarLocal(busca, String(pais).toUpperCase()),
  },
  {
    name: 'meta_listar_campanhas',
    platform: 'meta',
    risk: 'read',
    description: 'Lista campanhas do Meta Ads (id, nome, objetivo, status e orçamento diário quando definido na campanha).',
    params: { ad_account_id: { type: 'string', desc: 'Conta de anúncio (act_...). Padrão: a configurada.' } },
    handler: async ({ ad_account_id }) => {
      const r = { data: await getAll(`${acct(ad_account_id)}/campaigns`, { fields: 'id,name,objective,status,effective_status,daily_budget', limit: '100' }) };
      return (r.data || []).map((c) => ({ id: c.id, nome: c.name, objetivo: c.objective, status: c.status, situacao: c.effective_status, orcamento_dia_brl: c.daily_budget ? Number(c.daily_budget) / 100 : null }));
    },
  },
  {
    name: 'meta_desempenho',
    platform: 'meta',
    risk: 'read',
    description: 'Desempenho do Meta Ads por campanha, conjunto ou anúncio: gasto, impressões, cliques, CTR, CPC, frequência e custo por resultado.',
    params: {
      nivel: { type: 'string', enum: ['campaign', 'adset', 'ad'], desc: 'Nível do relatório (padrão campaign)' },
      periodo: { type: 'string', enum: PRESETS, desc: 'Período (padrão last_7d)' },
      ad_account_id: { type: 'string', desc: 'Conta de anúncio (act_...). Padrão: a configurada.' },
      de: { type: 'string', desc: 'Data inicial AAAA-MM-DD (opcional; use com "ate" no lugar de periodo)' },
      ate: { type: 'string', desc: 'Data final AAAA-MM-DD (opcional)' },
    },
    handler: async ({ nivel = 'campaign', periodo = 'last_7d', ad_account_id, de, ate }) => {
      const range = de && ate ? { time_range: JSON.stringify({ since: de, until: ate }) } : { date_preset: periodo };
      const rows = await getAll(`${acct(ad_account_id)}/insights`, {
        level: nivel, ...range, limit: '100',
        fields: 'account_currency,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,ctr,cpc,frequency,actions,cost_per_action_type,date_start,date_stop',
      });
      // spend já vem em unidades da moeda da conta (ex.: "123.45"); não dividir por 100.
      return rows.map((x) => ({ ...x, moeda: x.account_currency, periodo_inicio: x.date_start, periodo_fim: x.date_stop }));
    },
  },
  {
    name: 'meta_pausar_ativar',
    platform: 'meta',
    risk: 'write',
    description: 'Pausa ou ativa uma campanha, conjunto de anúncios ou anúncio do Meta Ads. Nunca exclui.',
    params: {
      id: { type: 'string', desc: 'ID da campanha, conjunto ou anúncio', required: true },
      status: { type: 'string', enum: ['PAUSED', 'ACTIVE'], desc: 'Novo status', required: true },
    },
    isActivation: (a) => a.status === 'ACTIVE',
    summarize: (a) => `Meta: ${a.status === 'ACTIVE' ? 'ATIVAR' : 'PAUSAR'} objeto ${a.id}`,
    handler: async ({ id, status }) => post(id, { status }),
  },
  {
    name: 'meta_ajustar_orcamento',
    platform: 'meta',
    risk: 'write',
    description: 'Altera o orçamento diário de uma campanha (CBO) ou conjunto de anúncios do Meta. Aumentos acima do teto percentual são bloqueados.',
    params: {
      id: { type: 'string', desc: 'ID da campanha ou do conjunto', required: true },
      novo_orcamento_brl: { type: 'number', desc: 'Novo orçamento diário em reais', required: true },
    },
    budgetBRL: (a) => a.novo_orcamento_brl,
    summarize: (a) => `Meta: orçamento diário do objeto ${a.id} → R$ ${a.novo_orcamento_brl}`,
    precheck: async (a) => {
      const cur = await currentDailyBudget(a.id);
      const max = config.caps.maxBudgetIncreasePct;
      if (cur.brl > 0 && a.novo_orcamento_brl > cur.brl * (1 + max / 100)) {
        return { error: `Aumento de R$ ${cur.brl} para R$ ${a.novo_orcamento_brl} passa do teto de +${max}% por ação. Máximo: R$ ${(cur.brl * (1 + max / 100)).toFixed(2)}.` };
      }
      return { warn: `Orçamento atual: R$ ${cur.brl}.` };
    },
    handler: async ({ id, novo_orcamento_brl }) => post(id, { daily_budget: cents(novo_orcamento_brl) }),
  },
  {
    name: 'meta_listar_conjuntos',
    platform: 'meta',
    risk: 'read',
    description: 'Lista conjuntos de anúncios (id, nome, campanha, status, orçamento diário, público: idade, gêneros e países). Use para achar o conjunto antes de ajustar público ou orçamento.',
    params: { ad_account_id: { type: 'string', desc: 'Conta de anúncio (act_...). Padrão: a configurada.' }, campanha_id: { type: 'string', desc: 'Filtrar por campanha (opcional)' } },
    handler: async ({ ad_account_id, campanha_id }) => {
      const rows = await getAll(`${acct(ad_account_id)}/adsets`, { fields: 'id,name,campaign_id,status,effective_status,daily_budget,end_time,targeting{age_min,age_max,genders,geo_locations{countries}}', limit: '100' });
      return rows.filter((x) => !campanha_id || x.campaign_id === campanha_id).map((x) => ({ id: x.id, nome: x.name, campanha_id: x.campaign_id, status: x.status, situacao: x.effective_status, orcamento_dia_brl: x.daily_budget ? Number(x.daily_budget) / 100 : null, termina_em: x.end_time || null, idade_min: x.targeting?.age_min, idade_max: x.targeting?.age_max, generos: x.targeting?.genders, paises: x.targeting?.geo_locations?.countries }));
    },
  },
  {
    name: 'meta_ajustar_publico',
    platform: 'meta',
    risk: 'write',
    description: 'Ajusta o público de um CONJUNTO de anúncios do Meta: faixa de idade, gênero e/ou países. Só altera o que for informado e mantém o resto do público. Passa por aprovação humana.',
    params: {
      id: { type: 'string', desc: 'ID do conjunto de anúncios', required: true },
      idade_min: { type: 'number', desc: 'Idade mínima (13 a 65)' },
      idade_max: { type: 'number', desc: 'Idade máxima (13 a 65)' },
      genero: { type: 'string', enum: ['todos', 'masculino', 'feminino'], desc: 'Gênero do público' },
      paises: { type: 'string[]', desc: 'Códigos de país (ex.: BR, PT)' },
      localizacoes: { type: 'string[]', desc: 'Cidades/estados exatos (ex.: ["Recife", "João Pessoa, Paraíba"]). Substitui o público geográfico atual.' },
      raio_km: { type: 'number', desc: 'Raio em km ao redor das cidades (17 a 80, padrão 17)' },
    },
    summarize: (a) => `Meta: público do conjunto ${a.id} →${a.idade_min ? ` idade mín. ${a.idade_min}` : ''}${a.idade_max ? ` idade máx. ${a.idade_max}` : ''}${a.genero ? ` gênero ${a.genero}` : ''}${a.localizacoes?.length ? ` locais ${a.localizacoes.map(nomeDoToken).join('; ')}` : a.paises?.length ? ` países ${a.paises.join(',')}` : ''}`,
    precheck: async (a) => {
      if (a.raio_km !== undefined && (a.raio_km < 17 || a.raio_km > 80)) return { error: 'O raio das cidades vai de 17 a 80 km.' };
      if (a.idade_min !== undefined && (a.idade_min < 13 || a.idade_min > 65)) return { error: 'Idade mínima deve ficar entre 13 e 65.' };
      if (a.idade_max !== undefined && (a.idade_max < 13 || a.idade_max > 65)) return { error: 'Idade máxima deve ficar entre 13 e 65.' };
      if (a.idade_min !== undefined && a.idade_max !== undefined && a.idade_min > a.idade_max) return { error: 'Idade mínima maior que a máxima.' };
      if (a.paises?.some((c) => !/^[A-Za-z]{2}$/.test(c))) return { error: 'Países devem ser códigos de 2 letras (ex.: BR).' };
      if (a.idade_min === undefined && a.idade_max === undefined && !a.genero && !a.paises?.length && !a.localizacoes?.length) return { error: 'Informe ao menos um ajuste de público.' };
      if (a.localizacoes?.length) { try { const g = await resolverGeo(a); return { warn: `Novo local: ${g.resumo.join('; ')} (substitui o local atual).` }; } catch (e) { return { error: e.message }; } }
      const cur = await get(a.id, { fields: 'name,targeting{age_min,age_max,genders,geo_locations{countries}}' });
      const t = cur.targeting || {};
      return { warn: `Público atual de "${cur.name}": idade ${t.age_min || '?'}–${t.age_max || '?'}, gêneros ${t.genders ? t.genders.join(',') : 'todos'}, países ${(t.geo_locations?.countries || []).join(',') || '—'}.` };
    },
    handler: async (a) => {
      const cur = await get(a.id, { fields: 'targeting' });
      const t = { ...(cur.targeting || {}) };
      if (a.idade_min !== undefined) t.age_min = a.idade_min;
      if (a.idade_max !== undefined) t.age_max = a.idade_max;
      if (a.genero) { if (a.genero === 'todos') delete t.genders; else t.genders = [a.genero === 'masculino' ? 1 : 2]; }
      if (a.localizacoes?.length) t.geo_locations = (await resolverGeo(a)).geo;
      else if (a.paises?.length) t.geo_locations = { ...(t.geo_locations || {}), countries: a.paises.map((c) => c.toUpperCase()) };
      return post(a.id, { targeting: JSON.stringify(t) });
    },
  },
  {
    name: 'meta_ajustar_datas',
    platform: 'meta',
    risk: 'write',
    description: 'Define a data/hora de término de uma campanha ou conjunto do Meta (ex.: encerrar numa data). Não exclui nada.',
    params: {
      id: { type: 'string', desc: 'ID da campanha ou do conjunto', required: true },
      termina_em: { type: 'string', desc: 'Data/hora de término ISO (ex.: 2026-11-30T23:59:00-03:00)', required: true },
    },
    summarize: (a) => `Meta: encerrar o objeto ${a.id} em ${a.termina_em}`,
    precheck: async (a) => { const d = new Date(a.termina_em); if (Number.isNaN(d.getTime())) return { error: 'Data de término inválida.' }; if (d.getTime() < Date.now()) return { error: 'A data de término já passou.' }; return {}; },
    handler: async (a) => post(a.id, { end_time: new Date(a.termina_em).toISOString() }),
  },
  {
    name: 'meta_criar_campanha',
    platform: 'meta',
    risk: 'write',
    description: 'Cria uma campanha no Meta Ads SEMPRE PAUSADA. Conjuntos e anúncios devem ser criados em seguida e revisados antes de ativar.',
    params: {
      nome: { type: 'string', desc: 'Nome da campanha', required: true },
      objetivo: { type: 'string', enum: ['OUTCOME_LEADS', 'OUTCOME_SALES', 'OUTCOME_TRAFFIC', 'OUTCOME_ENGAGEMENT', 'OUTCOME_AWARENESS', 'OUTCOME_APP_PROMOTION'], desc: 'Objetivo da campanha', required: true },
      orcamento_diario_brl: { type: 'number', desc: 'Orçamento diário (CBO) em reais. Omita para definir nos conjuntos.' },
      ad_account_id: { type: 'string', desc: 'Conta de anúncio (act_...). Padrão: a configurada.' },
    },
    budgetBRL: (a) => a.orcamento_diario_brl,
    summarize: (a) => `Meta: CRIAR campanha "${a.nome}" (pausada), objetivo ${a.objetivo}${a.orcamento_diario_brl ? `, R$ ${a.orcamento_diario_brl}/dia` : ''}`,
    handler: async (a) =>
      post(`${acct(a.ad_account_id)}/campaigns`, {
        name: a.nome,
        objective: a.objetivo,
        status: 'PAUSED',
        special_ad_categories: '[]',
        ...(a.orcamento_diario_brl ? { daily_budget: cents(a.orcamento_diario_brl), bid_strategy: 'LOWEST_COST_WITHOUT_CAP' } : {}),
      }),
  },
];

// ---------- Localização exata (cidades e estados) ----------
// Formato de cada item de "localizacoes": um nome ("Recife", "João Pessoa, Paraíba") que o servidor resolve no Meta,
// ou o item já escolhido no painel: "city|<chave>|<raio_km>|<nome>" / "region|<chave>||<nome>".
const geoMemo = new Map();
async function buscarLocal(q, pais = 'BR') {
  const k = `${pais}|${String(q).toLowerCase()}`; if (geoMemo.has(k)) return geoMemo.get(k);
  const r = await get('search', { type: 'adgeolocation', q: String(q), location_types: JSON.stringify(['city', 'region']), country_code: pais, limit: '10' });
  const out = (r.data || []).filter((x) => x.type === 'city' || x.type === 'region').map((x) => ({ tipo: x.type, chave: String(x.key), nome: x.name, regiao: x.region || null, pais: x.country_code }));
  if (geoMemo.size > 200) geoMemo.clear(); geoMemo.set(k, out); return out;
}
const semAcento = (x) => String(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const nomeDoToken = (t) => (/^(city|region)\|/.test(t) ? t.split('|').slice(3).join('|') || t : String(t));
const rotuloLoc = (l) => (l.tipo === 'city' ? `${l.nome}${l.regiao ? `, ${l.regiao}` : ''} (cidade + ${l.raio} km)` : `${l.nome} (estado)`);
async function resolverGeo(a) {
  const toks = (a.localizacoes || []).map((t) => String(t).trim()).filter(Boolean);
  if (!toks.length) return null;
  const raioPadrao = Number(a.raio_km) || 17; const locs = [];
  for (const t of toks) {
    const m = /^(city|region)\|(\d+)\|(\d*)\|(.*)$/.exec(t);
    if (m) { locs.push({ tipo: m[1], chave: m[2], nome: m[4] || m[2], raio: Number(m[3]) || raioPadrao }); continue; }
    const [nome, dica] = t.split(',').map((x) => x.trim());
    const achados = await buscarLocal(nome, (a.paises?.[0] || 'BR').toUpperCase());
    const alvo = (dica && achados.find((x) => semAcento(x.regiao || '').includes(semAcento(dica)))) || achados[0];
    if (!alvo) throw new Error(`Não encontrei a localização "${t}" no Meta. Use meta_buscar_localizacoes para ver as opções.`);
    locs.push({ ...alvo, raio: raioPadrao });
  }
  const cities = locs.filter((l) => l.tipo === 'city').map((l) => ({ key: l.chave, radius: l.raio, distance_unit: 'kilometer' }));
  const regions = locs.filter((l) => l.tipo === 'region').map((l) => ({ key: l.chave }));
  return { geo: { ...(cities.length ? { cities } : {}), ...(regions.length ? { regions } : {}) }, resumo: locs.map(rotuloLoc) };
}

// ---------- Segmentação por interesses e públicos personalizados ----------
export async function buscarInteresses(q) {
  const r = await get('search', { type: 'adinterest', q: String(q), limit: '6', locale: 'pt_BR' });
  return (r.data || []).map((x) => ({ id: String(x.id), nome: x.name, tamanho_min: x.audience_size_lower_bound ?? null, tamanho_max: x.audience_size_upper_bound ?? null, topico: x.topic || null }));
}
export async function listarPublicos(adAccountId) {
  const rows = await getAll(`${acct(adAccountId)}/customaudiences`, { fields: 'id,name,subtype,approximate_count_lower_bound,approximate_count_upper_bound', limit: '100' });
  return rows.map((x) => ({ id: String(x.id), nome: x.name, tipo: x.subtype || null, tamanho_min: x.approximate_count_lower_bound ?? null, tamanho_max: x.approximate_count_upper_bound ?? null }));
}
// Cada item é um nome ("estética facial") que o servidor resolve no Meta, ou "<id>|<nome>" já escolhido no painel.
const tokId = (t) => { const m = /^(\d+)(?:\|(.*))?$/.exec(String(t).trim()); return m ? { id: m[1], nome: m[2] || '' } : null; };
async function resolverPublico(a) {
  const interests = []; const vistos = new Set();
  for (const t of a.interesses || []) {
    const k = tokId(t); let it;
    if (k) it = { id: k.id, name: k.nome || k.id };
    else { const r = await buscarInteresses(t); if (!r[0]) throw new Error(`Não encontrei o interesse "${t}" no Meta. Use meta_buscar_interesses para ver as opções.`); it = { id: r[0].id, name: r[0].nome }; }
    if (!vistos.has(it.id)) { vistos.add(it.id); interests.push(it); }
  }
  let todos;
  const pubs = async (lista) => {
    const out = [];
    for (const t of lista || []) {
      const k = tokId(t); if (k) { out.push({ id: k.id, name: k.nome || k.id }); continue; }
      todos ||= await listarPublicos(a.ad_account_id);
      const x = todos.find((p) => semAcento(p.nome) === semAcento(t)) || todos.find((p) => semAcento(p.nome).includes(semAcento(t)));
      if (!x) throw new Error(`Não achei o público personalizado "${t}" nesta conta. Use meta_listar_publicos para ver os nomes.`);
      out.push({ id: x.id, name: x.nome });
    }
    return out;
  };
  const inc = await pubs(a.publicos_personalizados); const exc = await pubs(a.publicos_excluidos);
  if (inc.some((x) => exc.some((y) => y.id === x.id))) throw new Error('Um mesmo público não pode estar incluído e excluído ao mesmo tempo.');
  const resumo = [];
  if (interests.length) resumo.push(`Interesses: ${interests.map((i) => i.name).join(', ')}`);
  if (inc.length) resumo.push(`Públicos personalizados: ${inc.map((i) => i.name).join(', ')}`);
  if (exc.length) resumo.push(`Exclui: ${exc.map((i) => i.name).join(', ')}`);
  return { interests, inc, exc, resumo };
}

// Envio resumível de vídeo ao Meta (início → blocos → fim), lendo o arquivo temporário em pedaços.
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
async function subirVideo(conta, ref, titulo) {
  const m = requireMeta(); const url = `${base()}/${conta}/advideos`;
  const ini = await httpJson(url, { method: 'POST', form: { upload_phase: 'start', file_size: String(videoTamanho(ref)), access_token: m.token } });
  const sessao = ini.upload_session_id, videoId = ini.video_id;
  if (!sessao || !videoId) throw new Error('O Meta não abriu a sessão de envio do vídeo');
  let ini_ = Number(ini.start_offset), fim = Number(ini.end_offset);
  const fd = await fs.promises.open(videoCaminho(ref), 'r');
  try {
    for (let i = 0; ini_ < fim && i < 5000; i++) {
      const buf = Buffer.alloc(fim - ini_); await fd.read(buf, 0, buf.length, ini_);
      const f = new FormData();
      f.append('upload_phase', 'transfer'); f.append('upload_session_id', String(sessao)); f.append('start_offset', String(ini_)); f.append('access_token', m.token);
      f.append('video_file_chunk', new Blob([buf]), 'bloco.mp4');
      const r = await httpJson(url, { method: 'POST', formData: f });
      const prox = Number(r.start_offset); if (!(prox > ini_) && prox !== Number(r.end_offset)) throw new Error('O Meta não avançou no recebimento do vídeo');
      ini_ = prox; fim = Number(r.end_offset);
    }
  } finally { await fd.close(); }
  await httpJson(url, { method: 'POST', form: { upload_phase: 'finish', upload_session_id: String(sessao), title: String(titulo || 'Vídeo'), access_token: m.token } });
  for (let i = 0; i < 20; i++) { // espera o processamento (até ~1 min); se demorar, segue: o anúncio só entra no ar depois
    const st = await get(videoId, { fields: 'status' }); const v = st.status?.video_status;
    if (v === 'ready') break; if (v === 'error') throw new Error('O Meta não conseguiu processar o vídeo (formato ou codec não aceito)');
    await dormir(3000);
  }
  return videoId;
}

// ---------- Fluxo completo: campanha → conjunto → criativo → anúncio (tudo PAUSADO, uma única aprovação) ----------
const OBJ_FLUXO = {
  OUTCOME_TRAFFIC: { goal: 'LINK_CLICKS', rotulo: 'Tráfego' },
  OUTCOME_AWARENESS: { goal: 'REACH', rotulo: 'Reconhecimento' },
  OUTCOME_LEADS: { goal: 'OFFSITE_CONVERSIONS', evento: 'LEAD', rotulo: 'Leads' },
  OUTCOME_SALES: { goal: 'OFFSITE_CONVERSIONS', evento: 'PURCHASE', rotulo: 'Vendas' },
  OUTCOME_ENGAGEMENT: { goal: 'POST_ENGAGEMENT', rotulo: 'Engajamento' },
};
// Destinos do fluxo. Engajamento: post (curtidas/comentários), messenger (Facebook) ou instagram_direct. Leads: site ou whatsapp. Demais: site.
const DESTINOS = ['site', 'whatsapp', 'post', 'messenger', 'instagram_direct', 'instagram_facebook'];
const MSG = {
  messenger: { destination_type: 'MESSENGER', cta: 'MESSAGE_PAGE', app: 'MESSENGER', rotulo: 'mensagens no Messenger (Facebook)' },
  instagram_direct: { destination_type: 'INSTAGRAM_DIRECT', cta: 'INSTAGRAM_MESSAGE', app: 'INSTAGRAM_DIRECT', rotulo: 'mensagens no Instagram Direct' },
  instagram_facebook: { destination_type: 'MESSAGING_INSTAGRAM_DIRECT_MESSENGER', cta: 'MESSAGE_PAGE', app: 'MESSENGER', rotulo: 'mensagens no Instagram e no Facebook' },
};
const OBJ_MSG = ['OUTCOME_ENGAGEMENT', 'OUTCOME_LEADS', 'OUTCOME_SALES']; // objetivos que aceitam destino de mensagens
const MSG_LINK = 'https://fb.com/messenger_doc/';
const destinoDe = (a) => a.destino || (a.objetivo === 'OUTCOME_ENGAGEMENT' ? 'post' : 'site');
// Criativo enviado pelo painel (guardado no nosso servidor): devolve { id, temp }; os bytes saem de store.mediaData(id) na hora de subir ao Meta.
const midiaLocal = (url) => {
  const o = config.publicUrl; if (!o || !String(url || '').startsWith(`${o}/media/`)) return null;
  const id = String(url).slice(o.length + 7); if (!/^[a-f0-9]{32}$/.test(id)) return null;
  const m = store.media(id); return m ? { id, temp: !!m.temp } : null;
};
const CTAS = ['LEARN_MORE', 'SIGN_UP', 'SHOP_NOW', 'CONTACT_US', 'GET_QUOTE', 'SUBSCRIBE', 'DOWNLOAD', 'APPLY_NOW', 'BOOK_TRAVEL'];
const httpsUrl = (u) => /^https:\/\/[^\s]+$/i.test(String(u || ''));
const pixelDe = (a) => a.pixel_id || chaveDe(clienteAtual() || a.cliente, 'meta_pixel_id') || config.meta.pixelId || '';
const criativoDe = (a) => (a.video_ref ? 'video' : (a.imagens_urls || []).length ? 'carrossel' : 'imagem');
const paginaDe = (a) => { const c = contasDe(a.cliente); return { page: a.page_id || c.fbPageId || '', ig: c.igUserId || '' }; };

function validarFluxo(a) {
  const o = OBJ_FLUXO[a.objetivo];
  if (!String(a.nome || '').trim()) return 'Informe o nome da campanha.';
  if (!o) return `Objetivo "${a.objetivo}" não é suportado no fluxo completo. Use: ${Object.keys(OBJ_FLUXO).join(', ')}.`;
  if (!(Number(a.orcamento_diario_brl) > 0)) return 'Informe o orçamento diário em reais.';
  if (!String(a.texto_principal || '').trim()) return 'Informe o texto principal do anúncio.';
  const tipo = criativoDe(a);
  if (tipo === 'video') {
    if (!videoExiste(a.video_ref)) return 'O vídeo enviado não está mais no servidor (expira em 48 h ou foi usado). Envie o vídeo de novo.';
    if (!httpsUrl(a.video_miniatura_url)) return 'Falta a capa (miniatura) do vídeo, em link https.';
  } else if (tipo === 'carrossel') {
    const n = a.imagens_urls.length;
    if (n < 2 || n > 10) return 'O carrossel precisa de 2 a 10 imagens.';
    if (!a.imagens_urls.every(httpsUrl)) return 'Todas as imagens do carrossel precisam ser links https públicos (JPG/PNG).';
  } else if (!httpsUrl(a.imagem_url)) return 'A imagem do anúncio precisa ser um link https público (JPG/PNG).';
  if ((a.interesses || []).length > 25) return 'No máximo 25 interesses por campanha.';
  if ((a.publicos_personalizados || []).length > 20 || (a.publicos_excluidos || []).length > 20) return 'No máximo 20 públicos personalizados por lista.';
  const dest = destinoDe(a);
  if (!DESTINOS.includes(dest)) return `Destino "${dest}" inválido. Use: ${DESTINOS.join(', ')}.`;
  const whats = dest === 'whatsapp', msg = !!MSG[dest], site = dest === 'site';
  if (whats && a.objetivo !== 'OUTCOME_LEADS') return 'Destino WhatsApp só funciona com o objetivo Leads.';
  if (msg && !OBJ_MSG.includes(a.objetivo)) return 'Mensagens no Instagram/Facebook funcionam com os objetivos Engajamento, Leads ou Vendas.';
  if (dest === 'post' && a.objetivo !== 'OUTCOME_ENGAGEMENT') return 'Engajamento no anúncio (curtidas e comentários) usa o objetivo Engajamento.';
  if (a.objetivo === 'OUTCOME_ENGAGEMENT' && !(msg || dest === 'post')) return 'O objetivo Engajamento usa o destino post, messenger, instagram_direct ou instagram_facebook.';
  if (site && !httpsUrl(a.url_destino)) return 'Informe o link de destino (https://) do anúncio.';
  if (site && o.evento && !pixelDe(a)) return `O objetivo ${o.rotulo} para site precisa do pixel do Meta (informe pixel_id ou configure META_PIXEL_ID). Sem pixel, use Tráfego ou o destino WhatsApp.`;
  const imin = a.idade_min ?? 18, imax = a.idade_max ?? 65;
  if (imin < 13 || imax > 65 || imin > imax) return 'Faixa de idade inválida (13 a 65, mínima menor que a máxima).';
  if ((a.paises || []).some((c) => !/^[A-Za-z]{2}$/.test(c))) return 'Países devem ser códigos de 2 letras (ex.: BR).';
  if (a.raio_km !== undefined && !(a.raio_km >= 17 && a.raio_km <= 80)) return 'O raio das cidades vai de 17 a 80 km.';
  if ((a.localizacoes || []).length > 25) return 'No máximo 25 localizações por campanha.';
  if (a.cta && !CTAS.includes(a.cta)) return `CTA inválido. Use: ${CTAS.join(', ')}.`;
  for (const [k, v] of [['inicio', a.inicio], ['termina_em', a.termina_em]]) if (v && Number.isNaN(new Date(v).getTime())) return `Data inválida em ${k}.`;
  if (a.termina_em && new Date(a.termina_em).getTime() < Date.now()) return 'A data de término já passou.';
  if (!paginaDe(a).page) return 'Não achei a página do Facebook para anunciar: cadastre-a na aba Marca do cliente (ou informe page_id).';
  if (['instagram_direct', 'instagram_facebook'].includes(dest) && !paginaDe(a).ig) return 'Para anunciar mensagens no Instagram Direct cadastre o Instagram profissional do cliente na aba Marca (INSTAGRAM_USER_ID).';
  return '';
}

metaToolsBase.push(
  {
    name: 'meta_subir_campanha_completa',
    platform: 'meta',
    risk: 'write',
    description: 'FLUXO COMPLETO de campanha no Meta Ads: cria a campanha (orçamento diário na campanha), o conjunto (público, idade, gênero, países, datas), o criativo (imagem, texto, título, CTA, link) e o anúncio. TUDO nasce PAUSADO e só vai ao ar depois de ativado (meta_ativar_estrutura). Uma única aprovação humana cobre a criação inteira. Objetivos: OUTCOME_TRAFFIC, OUTCOME_AWARENESS, OUTCOME_LEADS, OUTCOME_SALES (os dois últimos para site exigem pixel; Leads também aceita destino whatsapp) e OUTCOME_ENGAGEMENT (destino post = curtidas/comentários). Mensagens: destino messenger (Facebook), instagram_direct ou instagram_facebook (os dois), válidos em Engajamento, Leads e Vendas. A imagem pode ser um link https ou um criativo enviado pelo painel: neste caso a imagem sobe direto ao Meta e é APAGADA do nosso servidor depois.',
    params: {
      nome: { type: 'string', desc: 'Nome da campanha', required: true },
      objetivo: { type: 'string', enum: Object.keys(OBJ_FLUXO), desc: 'Objetivo', required: true },
      orcamento_diario_brl: { type: 'number', desc: 'Orçamento diário em reais', required: true },
      texto_principal: { type: 'string', desc: 'Texto principal do anúncio (legenda)', required: true },
      imagem_url: { type: 'string', desc: 'Criativo em IMAGEM: link https público (JPG/PNG) ou o link devolvido pelo envio do painel; de preferência 1080x1350 ou 1080x1080. Não use junto com imagens_urls ou video_ref.' },
      imagens_urls: { type: 'string[]', desc: 'Criativo em CARROSSEL: de 2 a 10 links https de imagens (ou links devolvidos pelo envio do painel), na ordem dos cartões.' },
      video_ref: { type: 'string', desc: 'Criativo em VÍDEO: código devolvido pelo envio de vídeo do painel (MP4/MOV até 100 MB). Exige video_miniatura_url.' },
      video_miniatura_url: { type: 'string', desc: 'Capa do vídeo: link https de uma imagem (o painel gera sozinho a partir do vídeo).' },
      interesses: { type: 'string[]', desc: 'Interesses do público (segmentação detalhada), ex.: ["Estética facial", "Harmonização facial"]. O servidor resolve cada nome no Meta; use meta_buscar_interesses para conferir as opções e passe também "id|nome".' },
      publicos_personalizados: { type: 'string[]', desc: 'Públicos personalizados da conta a INCLUIR (nome ou id). Use meta_listar_publicos para ver os disponíveis.' },
      publicos_excluidos: { type: 'string[]', desc: 'Públicos personalizados da conta a EXCLUIR (nome ou id).' },
      destino: { type: 'string', enum: DESTINOS, desc: 'Para onde o clique leva (padrão site; padrão post no objetivo Engajamento). Mensagens (messenger, instagram_direct, instagram_facebook) valem para Engajamento, Leads e Vendas.' },
      url_destino: { type: 'string', desc: 'Link https de destino (obrigatório só quando destino = site)' },
      titulo: { type: 'string', desc: 'Título do anúncio (opcional)' },
      descricao: { type: 'string', desc: 'Descrição curta (opcional)' },
      cta: { type: 'string', enum: CTAS, desc: 'Botão de chamada (padrão LEARN_MORE)' },
      localizacoes: { type: 'string[]', desc: 'Localização EXATA do público: cidades e/ou estados, ex.: ["Recife", "João Pessoa, Paraíba"]. Quando informada, a campanha NÃO vai para o país inteiro. Pergunte ao usuário onde anunciar e use meta_buscar_localizacoes se precisar conferir.' },
      raio_km: { type: 'number', desc: 'Raio em km ao redor de cada cidade, 17 a 80 (padrão 17)' },
      paises: { type: 'string[]', desc: 'Códigos de país, ex.: BR (padrão BR). Só vale quando não há localizacoes.' },
      idade_min: { type: 'number', desc: 'Idade mínima 13 a 65 (padrão 18)' },
      idade_max: { type: 'number', desc: 'Idade máxima 13 a 65 (padrão 65)' },
      genero: { type: 'string', enum: ['todos', 'masculino', 'feminino'], desc: 'Gênero (padrão todos)' },
      inicio: { type: 'string', desc: 'Início ISO (opcional; ao ativar começa na hora)' },
      termina_em: { type: 'string', desc: 'Término ISO (opcional)' },
      pixel_id: { type: 'string', desc: 'Pixel do Meta (obrigatório para Leads/Vendas no site)' },
      cliente: { type: 'string', desc: 'Cliente (para achar a página do Facebook e o Instagram)' },
      page_id: { type: 'string', desc: 'Página do Facebook (opcional; padrão a do cliente)' },
      ad_account_id: { type: 'string', desc: 'Conta de anúncio (act_...). Padrão: a configurada.' },
    },
    budgetBRL: (a) => Number(a.orcamento_diario_brl),
    summarize: (a) => `Meta: SUBIR campanha completa "${a.nome}" (${OBJ_FLUXO[a.objetivo]?.rotulo || a.objetivo}, R$ ${a.orcamento_diario_brl}/dia, ${({ whatsapp: 'WhatsApp', post: 'engajamento no anúncio', messenger: 'Messenger', instagram_direct: 'Instagram Direct', instagram_facebook: 'Instagram e Facebook' })[destinoDe(a)] || 'site'}, criativo ${criativoDe(a) === 'carrossel' ? `carrossel de ${a.imagens_urls.length} imagens` : criativoDe(a)}; público ${a.localizacoes?.length ? a.localizacoes.map(nomeDoToken).join('; ') : (a.paises?.length ? a.paises : ['BR']).join(',')} ${a.idade_min ?? 18}–${a.idade_max ?? 65}${a.genero && a.genero !== 'todos' ? ' ' + a.genero : ''}). Cria campanha + conjunto + anúncio, tudo PAUSADO`,
    precheck: async (a) => {
      const erro = validarFluxo(a); if (erro) return { error: erro };
      const { page, ig } = paginaDe(a);
      const pg = await get(page, { fields: 'name' });
      acct(a.ad_account_id);
      let local = 'Local: país inteiro (' + (a.paises?.length ? a.paises : ['BR']).join(',') + '), nenhuma cidade ou estado escolhido';
      if (a.localizacoes?.length) { try { local = `Local: ${(await resolverGeo(a)).resumo.join('; ')}`; } catch (e) { return { error: e.message }; } }
      const aviso = [local, `Página: ${pg.name || page}`, ig ? 'Instagram vinculado' : 'sem Instagram vinculado (só Facebook)', `conta ${acct(a.ad_account_id)}`];
      const dest = destinoDe(a);
      if (MSG[dest]) aviso.push(`Mensagens: exige que a página${dest !== 'messenger' ? ' e o Instagram' : ''} aceitem conversas (fluxo ainda não validado em conta real)`);
      const tipo = criativoDe(a);
      if (tipo !== 'imagem') aviso.push(`criativo em ${tipo === 'video' ? 'vídeo' : 'carrossel'} (ainda não validado em conta real)`);
      if ([a.imagem_url, ...(a.imagens_urls || []), a.video_miniatura_url].some((u) => midiaLocal(u)?.temp) || tipo === 'video') aviso.push('o criativo enviado sobe direto ao Meta e é apagado do nosso servidor depois');
      try { const pub = await resolverPublico(a); if (pub.resumo.length) aviso.push(pub.resumo.join(' · ')); } catch (e) { return { error: e.message }; }
      if (dest === 'whatsapp') aviso.push('WhatsApp: exige número do WhatsApp Business conectado à página (fluxo ainda não validado em conta real)');
      return { warn: aviso.join(' · ') + '. Tudo será criado PAUSADO.' };
    },
    handler: async (a) => {
      const conta = acct(a.ad_account_id); const o = OBJ_FLUXO[a.objetivo]; const { page, ig } = paginaDe(a);
      const dest = destinoDe(a); const whats = dest === 'whatsapp'; const msg = MSG[dest]; const criado = {}; const tipo = criativoDe(a);
      const etapa = async (nome, fn) => { try { return await fn(); } catch (e) { const feito = Object.entries(criado).filter(([k]) => !['imagem', 'video', 'criativo'].includes(k)); throw new Error(`Falhou na etapa "${nome}": ${e.message}.${feito.length ? ` Já criado (PAUSADO): ${feito.map(([k, v]) => `${k} ${v}`).join(', ')}. Corrija e tente de novo; nada foi ativado.` : ' Nada foi criado nesta campanha; pode tentar de novo.'}`); } };
      // 1) Local e público: falha cedo, antes de enviar qualquer mídia
      const geoLoc = await etapa('localização do público', () => resolverGeo(a));
      const pub = await etapa('segmentação por interesses e públicos', () => resolverPublico(a));
      // 2) Mídia enviada pelo painel: sobe direto ao Meta (image_hash / video_id) e a cópia no nosso servidor é apagada ao final.
      const urls = tipo === 'carrossel' ? a.imagens_urls : tipo === 'video' ? [a.video_miniatura_url] : [a.imagem_url];
      const imgs = [];
      for (const [i, u] of urls.entries()) {
        const l = midiaLocal(u);
        if (!l) { imgs.push({ picture: u, local: null }); continue; }
        const up = await etapa(`envio da imagem${urls.length > 1 ? ` ${i + 1}` : ''} ao Meta`, async () => {
          const bytes = await store.mediaData(l.id);
          if (!bytes) throw new Error('a imagem enviada não foi encontrada no servidor; envie de novo');
          return post(`${conta}/adimages`, { bytes: bytes.toString('base64') });
        });
        const hash = Object.values(up.images || {})[0]?.hash;
        if (!hash) throw new Error('Falhou na etapa "envio da imagem ao Meta": o Meta não devolveu o código (hash) da imagem.');
        criado.imagem = hash; imgs.push({ image_hash: hash, local: l });
      }
      const midia = (i) => (i.image_hash ? { image_hash: i.image_hash } : { picture: i.picture });
      let videoId = null;
      if (tipo === 'video') { videoId = await etapa('envio do vídeo ao Meta', () => subirVideo(conta, a.video_ref, a.nome)); criado.video = videoId; }
      // 3) Criativo ANTES da campanha: se o Meta recusar, nada fica pela metade na conta.
      const linkPag = `https://www.facebook.com/${page}`;
      const link = whats ? 'https://api.whatsapp.com/send' : msg ? MSG_LINK : dest === 'post' ? linkPag : a.url_destino;
      const cta = whats ? { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP' } } : msg ? { type: msg.cta, value: { app_destination: msg.app } } : { type: dest === 'post' ? 'LEARN_MORE' : (a.cta || 'LEARN_MORE'), value: { link } };
      let spec;
      if (tipo === 'imagem' && dest === 'post') spec = { page_id: page, photo_data: { caption: a.texto_principal, ...(imgs[0].image_hash ? { image_hash: imgs[0].image_hash } : { url: imgs[0].picture }) } };
      else if (tipo === 'carrossel') spec = { page_id: page, link_data: { message: a.texto_principal, link, child_attachments: imgs.map((i) => ({ link, ...midia(i), ...(a.titulo ? { name: a.titulo } : {}), ...(a.descricao ? { description: a.descricao } : {}) })), multi_share_optimized: true, call_to_action: cta } };
      else if (tipo === 'video') spec = { page_id: page, video_data: { video_id: videoId, message: a.texto_principal, ...(imgs[0].image_hash ? { image_hash: imgs[0].image_hash } : { image_url: imgs[0].picture }), ...(a.titulo ? { title: a.titulo } : {}), ...(a.descricao ? { link_description: a.descricao } : {}), call_to_action: cta } };
      else { const ld = { message: a.texto_principal, link, ...midia(imgs[0]), call_to_action: cta }; if (a.titulo) ld.name = a.titulo; if (a.descricao) ld.description = a.descricao; spec = { page_id: page, link_data: ld }; }
      const criar = (sp) => post(`${conta}/adcreatives`, { name: `${a.nome} | Criativo`, object_story_spec: JSON.stringify(sp) });
      let igUsado = !!ig;
      const cri = await etapa('criativo', async () => {
        if (!ig) return criar(spec);
        try { return await criar({ ...spec, instagram_user_id: ig }); }
        catch (e1) {
          if (MSG[dest] && dest !== 'messenger') throw e1; // mensagens no Instagram exigem a conta vinculada
          igUsado = false; // sem a conta do Instagram liberada para esta conta de anúncio, o anúncio roda no Instagram com a identidade da página
          try { return await criar(spec); } catch (e2) { throw new Error(`${e2.message} (com o Instagram vinculado deu: ${e1.message})`); }
        }
      });
      criado.criativo = cri.id;
      // 4) Campanha → conjunto → anúncio
      const camp = await etapa('campanha', () => post(`${conta}/campaigns`, { name: a.nome, objective: a.objetivo, status: 'PAUSED', special_ad_categories: '[]', daily_budget: cents(a.orcamento_diario_brl), bid_strategy: 'LOWEST_COST_WITHOUT_CAP' }));
      criado.campanha = camp.id;
      const targeting = { geo_locations: geoLoc ? geoLoc.geo : { countries: (a.paises?.length ? a.paises : ['BR']).map((c) => c.toUpperCase()) }, age_min: a.idade_min ?? 18, age_max: a.idade_max ?? 65, targeting_automation: { advantage_audience: 0 } };
      if (a.genero && a.genero !== 'todos') targeting.genders = [a.genero === 'masculino' ? 1 : 2];
      if (pub.interests.length) targeting.flexible_spec = [{ interests: pub.interests }];
      if (pub.inc.length) targeting.custom_audiences = pub.inc.map(({ id }) => ({ id }));
      if (pub.exc.length) targeting.excluded_custom_audiences = pub.exc.map(({ id }) => ({ id }));
      const conj = { name: `${a.nome} | Conjunto`, campaign_id: camp.id, status: 'PAUSED', billing_event: 'IMPRESSIONS', targeting: JSON.stringify(targeting), optimization_goal: whats || msg ? 'CONVERSATIONS' : o.goal };
      if (whats) { conj.destination_type = 'WHATSAPP'; conj.promoted_object = JSON.stringify({ page_id: page }); }
      else if (msg) { conj.destination_type = msg.destination_type; conj.promoted_object = JSON.stringify({ page_id: page }); }
      else if (dest === 'post') conj.destination_type = 'ON_POST';
      else if (o.evento) conj.promoted_object = JSON.stringify({ pixel_id: pixelDe(a), custom_event_type: o.evento });
      if (a.inicio) conj.start_time = new Date(a.inicio).toISOString();
      if (a.termina_em) conj.end_time = new Date(a.termina_em).toISOString();
      const set = await etapa('conjunto de anúncios', () => post(`${conta}/adsets`, conj));
      criado.conjunto = set.id;
      const ad = await etapa('anúncio', () => post(`${conta}/ads`, { name: `${a.nome} | Anúncio 1`, adset_id: set.id, creative: JSON.stringify({ creative_id: cri.id }), status: 'PAUSED' }));
      criado.anuncio = ad.id;
      // Tudo criado: o Meta já tem as mídias, então as cópias temporárias saem do nosso servidor.
      let apagadas = 0; for (const i of imgs) if (i.local?.temp && store.delMedia(i.local.id)) apagadas++;
      const videoApagado = tipo === 'video' ? apagarVideo(a.video_ref) : false;
      return { status: 'criada_pausada', tipo_criativo: tipo, instagram_vinculado: igUsado, imagem_apagada_do_servidor: apagadas > 0, video_apagado_do_servidor: videoApagado, campanha_id: camp.id, conjunto_id: set.id, criativo_id: cri.id, anuncio_id: ad.id, proximo_passo: 'Revise no Gerenciador de Anúncios (a revisão do Meta pode levar algumas horas) e ative com meta_ativar_estrutura.' };
    },
  },
  {
    name: 'meta_ativar_estrutura',
    platform: 'meta',
    risk: 'write',
    description: 'ATIVA uma campanha criada pelo fluxo completo: a campanha e os conjuntos e anúncios que estiverem pausados dentro dela. Passa por aprovação humana e conta no limite diário de ativações. Nunca exclui nada.',
    params: { id: { type: 'string', desc: 'ID da campanha', required: true } },
    isActivation: () => true,
    summarize: (a) => `Meta: ATIVAR a campanha ${a.id} com seus conjuntos e anúncios pausados (começa a gastar)`,
    precheck: async (a) => {
      const c = await get(a.id, { fields: 'name,status,daily_budget' });
      const sets = await get(`${a.id}/adsets`, { fields: 'id,status', limit: '50' }); const ads = await get(`${a.id}/ads`, { fields: 'id,status', limit: '100' });
      if (!(ads.data || []).length) return { error: `A campanha "${c.name}" não tem nenhum anúncio (o criativo falhou?). Ativar só gastaria sem entregar nada. Crie o anúncio antes.` };
      const n = (l) => (l.data || []).filter((x) => x.status === 'PAUSED').length;
      return { warn: `"${c.name}" (${c.status}${c.daily_budget ? `, R$ ${Number(c.daily_budget) / 100}/dia` : ''}): serão ativados ${n(sets)} conjunto(s) e ${n(ads)} anúncio(s) pausados. O gasto começa após a revisão do Meta.` };
    },
    handler: async ({ id }) => {
      const ativados = { conjuntos: [], anuncios: [] };
      await post(id, { status: 'ACTIVE' });
      const sets = await get(`${id}/adsets`, { fields: 'id,status', limit: '50' });
      for (const x of (sets.data || []).filter((x) => x.status === 'PAUSED')) { await post(x.id, { status: 'ACTIVE' }); ativados.conjuntos.push(x.id); }
      const ads = await get(`${id}/ads`, { fields: 'id,status', limit: '100' });
      for (const x of (ads.data || []).filter((x) => x.status === 'PAUSED')) { await post(x.id, { status: 'ACTIVE' }); ativados.anuncios.push(x.id); }
      return { status: 'ativada', campanha_id: id, ...ativados };
    },
  }
);

// Toda ferramenta de anúncios aceita "cliente": roda com o token, a conta de anúncios e o pixel daquele cliente (aba Chaves).
export const metaTools = metaToolsBase.map((t) => ({
  ...t,
  params: { ...(t.params || {}), cliente: t.params?.cliente || { type: 'string', desc: 'Cliente (nome ou id): usa o token e a conta de anúncios cadastrados na aba Chaves dele' } },
  handler: (a = {}) => comCliente(a.cliente, () => t.handler(a)),
}));
