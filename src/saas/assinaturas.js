// Assinaturas dos clientes (packs). Cada cliente da agência assina um pack, ganha login próprio (papel "cliente")
// e só enxerga a área dele. A administradora gerencia packs, assinantes, pagamentos e limites pelo painel.
// Cobrança: por enquanto manual (a administradora registra o pagamento); o gateway entra depois sem mudar este formato.
import crypto from 'node:crypto';
import { store } from '../store.js';
import { ehVideo, kitCompleto } from '../content.js';

// Packs vendidos (pauta de dezembro do Gestor Agent). Os limites são ponto de partida: a administradora ajusta no painel.
// posts_mes: peças por mês (imagem, carrossel e vídeo); videos_mes: quantas dessas podem ser vídeo; 0 = módulo sem conteúdo.
export const PACKS_PADRAO = {
  conteudo: { nome: 'Conteúdo', preco_brl: 550, modulos: ['conteudo'], posts_mes: 12, videos_mes: 4, usuarios: 2, descricao: 'Pauta, artes, vídeos e publicação nas redes, com aprovação.' },
  trafego: { nome: 'Tráfego', preco_brl: 700, modulos: ['trafego'], posts_mes: 0, videos_mes: 0, usuarios: 2, descricao: 'Campanhas no Meta e no Google; nada gasta sem aprovação.' },
  vendas: { nome: 'Vendas', preco_brl: 300, modulos: ['vendas'], posts_mes: 0, videos_mes: 0, usuarios: 2, descricao: 'Atendimento no WhatsApp, Direct e e-mail, com lead qualificado.' },
  pack360: { nome: 'Pack 360', preco_brl: 1350, modulos: ['conteudo', 'trafego', 'vendas'], posts_mes: 12, videos_mes: 4, usuarios: 3, descricao: 'Conteúdo, tráfego pago e vendas numa assinatura só.' },
};
export const MODULOS = { conteudo: 'Conteúdo', trafego: 'Tráfego pago', vendas: 'Vendas' };
export const STATUS_ASSINATURA = { teste: 'Em teste', ativa: 'Ativa', pausada: 'Pausada', cancelada: 'Cancelada' };
export const TOLERANCIA_DIAS = 7; // depois do vencimento: até 7 dias segue funcionando com aviso; depois suspende

const agora = () => new Date().toISOString();
export const hojeRecife = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const DATA_RE = /^\d{4}-\d{2}-\d{2}$/;
const dataValida = (d) => DATA_RE.test(String(d || '')) && !Number.isNaN(Date.parse(d + 'T12:00:00Z'));
const diasEntre = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400e3);
export function somarDias(d, n) { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
// Próximo mês no mesmo dia (31/01 → 28/02): o vencimento não "anda" para o mês seguinte.
export function somarMes(d) {
  const [y, m, dd] = d.split('-').map(Number);
  const ny = m === 12 ? y + 1 : y; const nm = m === 12 ? 1 : m + 1;
  const ult = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(dd, ult)).padStart(2, '0')}`;
}
const brl = (v) => Math.round(Math.max(0, Number(v) || 0) * 100) / 100;
const inteiro = (v, max = 999) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0; };

// ---- packs (padrão + ajustes da administradora) ----
const ajustesPacks = () => store.bag('packs');
export function packs() {
  const aj = ajustesPacks(); const out = {};
  for (const [id, p] of Object.entries(PACKS_PADRAO)) out[id] = { id, ...p, ...(aj[id] || {}) };
  for (const [id, p] of Object.entries(aj)) if (!out[id] && p?.nome) out[id] = { id, ...p };
  return out;
}
export const pack = (id) => packs()[id] || null;
export function salvarPack(id, b = {}, by) {
  const pid = String(id || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30);
  if (!pid) return { error: 'Informe o identificador do pack.' };
  const atual = pack(pid);
  const nome = String(b.nome ?? atual?.nome ?? '').trim().slice(0, 60);
  if (!nome) return { error: 'Informe o nome do pack.' };
  const modulos = (Array.isArray(b.modulos) ? b.modulos : atual?.modulos || []).filter((m) => MODULOS[m]);
  if (!modulos.length) return { error: 'Escolha ao menos um módulo (conteúdo, tráfego ou vendas).' };
  const p = {
    nome, modulos,
    preco_brl: brl(b.preco_brl ?? atual?.preco_brl),
    posts_mes: modulos.includes('conteudo') ? inteiro(b.posts_mes ?? atual?.posts_mes) : 0,
    videos_mes: modulos.includes('conteudo') ? inteiro(b.videos_mes ?? atual?.videos_mes) : 0,
    usuarios: Math.max(1, inteiro(b.usuarios ?? atual?.usuarios ?? 2, 50)),
    descricao: String(b.descricao ?? atual?.descricao ?? '').slice(0, 300),
    ativo: b.ativo === undefined ? atual?.ativo !== false : b.ativo !== false,
  };
  if (p.videos_mes > p.posts_mes) return { error: 'Vídeos por mês não pode passar do total de peças por mês.' };
  ajustesPacks()[pid] = p; store.touch();
  store.log({ type: 'pack_salvo', id: pid, by });
  return { pack: { id: pid, ...p } };
}

// ---- assinaturas ----
const lista = () => store.bag('assinaturas');
export const assinaturas = () => lista();
const porId = (id) => lista().find((a) => a.id === id);
// A assinatura vigente do cliente (a mais recente que não foi cancelada; se todas foram, a mais recente).
export function assinaturaDoCliente(clienteId) {
  const doCliente = lista().filter((a) => a.cliente_id === clienteId);
  return doCliente.find((a) => a.status !== 'cancelada') || doCliente[0] || null;
}
const hist = (a, by, texto) => { (a.historico ||= []).push({ at: agora(), by, texto }); if (a.historico.length > 100) a.historico.shift(); };

export function situacao(a, hoje = hojeRecife()) {
  if (!a) return { codigo: 'sem_assinatura', rotulo: 'Sem assinatura', bloqueia: true, aviso: 'Este cliente não tem assinatura.' };
  if (a.status === 'cancelada') return { codigo: 'cancelada', rotulo: 'Cancelada', bloqueia: true, aviso: 'Assinatura cancelada.' };
  if (a.status === 'pausada') return { codigo: 'pausada', rotulo: 'Pausada', bloqueia: true, aviso: 'Assinatura pausada pela administradora.' };
  if (a.status === 'teste') {
    const resta = diasEntre(hoje, a.fim_teste);
    return resta >= 0
      ? { codigo: 'teste', rotulo: 'Em teste', bloqueia: false, dias_restantes: resta, aviso: `Período de teste até ${a.fim_teste.split('-').reverse().join('/')}.` }
      : { codigo: 'teste_vencido', rotulo: 'Teste encerrado', bloqueia: true, aviso: 'O período de teste terminou. Fale com a agência para ativar a assinatura.' };
  }
  const atraso = diasEntre(a.proximo_vencimento, hoje);
  if (atraso <= 0) return { codigo: 'em_dia', rotulo: 'Em dia', bloqueia: false, dias_para_vencer: -atraso };
  if (atraso <= TOLERANCIA_DIAS) return { codigo: 'atrasada', rotulo: 'Pagamento atrasado', bloqueia: false, dias_atraso: atraso, aviso: `Pagamento vencido há ${atraso} dia(s). O acesso é suspenso depois de ${TOLERANCIA_DIAS} dias.` };
  return { codigo: 'suspensa', rotulo: 'Suspensa por falta de pagamento', bloqueia: true, dias_atraso: atraso, aviso: `Pagamento vencido há ${atraso} dias. Regularize com a agência para voltar a usar.` };
}

// Peças do mês: conteúdos criados no mês + pedidos ainda abertos (que viram peça em seguida).
export function usoDoMesCliente(clienteId, mes = hojeRecife().slice(0, 7)) {
  const doMes = (iso) => String(iso || '').slice(0, 7) === mes;
  const itens = store.content().filter((c) => c.cliente_id === clienteId && doMes(c.createdAt));
  const abertos = store.pedidos().filter((p) => p.cliente_id === clienteId && p.status === 'aberto' && doMes(p.em));
  return { mes, pecas: itens.length + abertos.length, videos: itens.filter(ehVideo).length + abertos.filter(ehVideo).length };
}

export function moduloLiberado(clienteId, modulo) {
  const a = assinaturaDoCliente(clienteId);
  return !!a && !situacao(a).bloqueia && !!pack(a.pack)?.modulos.includes(modulo);
}

// Antes de aceitar um pedido do próprio cliente: assinatura em dia, módulo de conteúdo e saldo do mês.
export function podePedir(clienteId, formato_midia) {
  const a = assinaturaDoCliente(clienteId);
  const s = situacao(a);
  if (s.bloqueia) return { error: `Não dá para fazer pedidos agora: ${s.aviso}` };
  const p = pack(a.pack);
  if (!p?.modulos.includes('conteudo')) return { error: `O pack ${p?.nome || a.pack} não inclui conteúdo. Fale com a agência para mudar de pack.` };
  const limite = a.limites?.posts_mes ?? p.posts_mes; const limVid = a.limites?.videos_mes ?? p.videos_mes;
  const u = usoDoMesCliente(clienteId);
  if (u.pecas >= limite) return { error: `Você já usou as ${limite} peças do mês no pack ${p.nome}. O saldo renova no dia 1º; para mais peças, fale com a agência.` };
  if (ehVideo({ formato_midia }) && u.videos >= limVid) return { error: `Você já usou os ${limVid} vídeos do mês no pack ${p.nome}. Peça uma peça de imagem ou fale com a agência.` };
  return { ok: true };
}

// Rotina automática (07h): clientes com assinatura bloqueada ou sem saldo no mês ficam de fora. Cliente sem assinatura (da casa) segue normal.
export function rotinaLiberada(clienteId) {
  const a = assinaturaDoCliente(clienteId);
  if (!a) return true;
  if (situacao(a).bloqueia) return false;
  const p = pack(a.pack);
  if (!p?.modulos.includes('conteudo')) return false;
  return usoDoMesCliente(clienteId).pecas < (a.limites?.posts_mes ?? p.posts_mes);
}

const metaDoPack = (p) => Math.min(21, Math.max(1, Math.round((p?.posts_mes || 4) / 4.3)));

export function criarAssinatura(b = {}, by) {
  const cl = store.clientes().find((c) => c.id === b.cliente_id);
  if (!cl) return { error: 'Cliente não encontrado.' };
  const p = pack(b.pack);
  if (!p) return { error: 'Escolha um pack válido.' };
  const atual = assinaturaDoCliente(cl.id);
  if (atual && atual.status !== 'cancelada') return { error: `${cl.nome} já tem assinatura no pack ${pack(atual.pack)?.nome || atual.pack}. Troque o pack na assinatura existente.` };
  const hoje = hojeRecife();
  const teste = inteiro(b.dias_teste, 60);
  const venc = b.vencimento ? String(b.vencimento) : somarDias(hoje, teste || 0);
  if (!dataValida(venc)) return { error: 'Data de vencimento inválida (use AAAA-MM-DD).' };
  const a = {
    id: crypto.randomBytes(5).toString('hex'), cliente_id: cl.id, pack: p.id,
    valor_brl: b.valor_brl !== undefined && b.valor_brl !== '' ? brl(b.valor_brl) : p.preco_brl,
    status: teste ? 'teste' : 'ativa', inicio: hoje, fim_teste: teste ? somarDias(hoje, teste) : null,
    proximo_vencimento: venc, obs: String(b.obs || '').slice(0, 500),
    pagamentos: [], historico: [], criado_em: agora(), criado_por: by,
  };
  hist(a, by, `Assinatura criada no pack ${p.nome}${teste ? ` com ${teste} dias de teste` : ''}.`);
  lista().unshift(a);
  if (p.modulos.includes('conteudo')) { cl.meta_semanal = metaDoPack(p); store.saveClientes(); }
  store.touch(); store.log({ type: 'assinatura_criada', id: a.id, cliente: cl.id, pack: p.id, by });
  return { assinatura: a };
}

export function editarAssinatura(id, b = {}, by) {
  const a = porId(id);
  if (!a) return { error: 'Assinatura não encontrada.' };
  const mud = [];
  if (b.pack !== undefined && b.pack !== a.pack) {
    const p = pack(b.pack); if (!p) return { error: 'Pack inválido.' };
    mud.push(`pack ${pack(a.pack)?.nome || a.pack} → ${p.nome}`); a.pack = p.id;
    if (b.valor_brl === undefined) a.valor_brl = p.preco_brl;
    const cl = store.clientes().find((c) => c.id === a.cliente_id);
    if (cl && p.modulos.includes('conteudo')) { cl.meta_semanal = metaDoPack(p); store.saveClientes(); }
  }
  if (b.valor_brl !== undefined) { const v = brl(b.valor_brl); if (v !== a.valor_brl) { mud.push(`valor R$ ${a.valor_brl} → R$ ${v}`); a.valor_brl = v; } }
  if (b.status !== undefined && b.status !== a.status) {
    if (!STATUS_ASSINATURA[b.status]) return { error: 'Status inválido.' };
    if (b.status === 'teste' && !a.fim_teste) return { error: 'Esta assinatura não tem período de teste.' };
    mud.push(`status ${STATUS_ASSINATURA[a.status]} → ${STATUS_ASSINATURA[b.status]}`); a.status = b.status;
    if (b.status === 'cancelada') a.cancelada_em = agora();
  }
  if (b.proximo_vencimento !== undefined && b.proximo_vencimento !== a.proximo_vencimento) {
    if (!dataValida(b.proximo_vencimento)) return { error: 'Data de vencimento inválida (use AAAA-MM-DD).' };
    mud.push(`vencimento ${a.proximo_vencimento} → ${b.proximo_vencimento}`); a.proximo_vencimento = b.proximo_vencimento;
  }
  if (b.limites !== undefined) {
    const l = b.limites || {}; const novo = {};
    if (l.posts_mes !== undefined && l.posts_mes !== '') novo.posts_mes = inteiro(l.posts_mes);
    if (l.videos_mes !== undefined && l.videos_mes !== '') novo.videos_mes = inteiro(l.videos_mes);
    a.limites = Object.keys(novo).length ? novo : undefined; mud.push(a.limites ? `limites próprios ${JSON.stringify(novo)}` : 'limites do pack');
  }
  if (b.obs !== undefined) a.obs = String(b.obs).slice(0, 500);
  if (mud.length) hist(a, by, `Alterado: ${mud.join('; ')}.`);
  store.touch(); store.log({ type: 'assinatura_editada', id: a.id, by, mud });
  return { assinatura: a };
}

// Pagamento recebido: registra e empurra o vencimento um mês. Assinatura em teste vira ativa.
export function registrarPagamento(id, b = {}, by) {
  const a = porId(id);
  if (!a) return { error: 'Assinatura não encontrada.' };
  if (a.status === 'cancelada') return { error: 'Assinatura cancelada: reative antes de registrar pagamento.' };
  const data = b.data ? String(b.data) : hojeRecife();
  if (!dataValida(data)) return { error: 'Data do pagamento inválida (use AAAA-MM-DD).' };
  const valor = b.valor !== undefined && b.valor !== '' ? brl(b.valor) : a.valor_brl;
  const referente = a.proximo_vencimento;
  a.pagamentos.unshift({ id: crypto.randomBytes(4).toString('hex'), data, valor, referente, forma: String(b.forma || '').slice(0, 40), registrado_por: by, em: agora() });
  // Se o pagamento chega antes do fim do teste, o 1º vencimento pago passa a valer a partir do fim do teste.
  a.proximo_vencimento = somarMes(a.status === 'teste' && a.fim_teste && a.fim_teste > referente ? a.fim_teste : referente);
  if (a.status === 'teste' || a.status === 'pausada') a.status = 'ativa';
  hist(a, by, `Pagamento de R$ ${valor} (vencimento ${referente}). Próximo vencimento: ${a.proximo_vencimento}.`);
  store.touch(); store.log({ type: 'assinatura_pagamento', id: a.id, valor, by });
  return { assinatura: a };
}

export const usuariosDoCliente = (clienteId) => store.users().filter((u) => u.role === 'cliente' && u.cliente_id === clienteId && u.status !== 'pendente')
  .map((u) => ({ email: u.email, nome: u.nome || '', ultimo_acesso: u.lastLoginAt || null }));
export const convitesDoCliente = (clienteId) => store.invites().filter((i) => i.status === 'pending' && i.cliente_id === clienteId && Date.now() <= Date.parse(i.expiresAt))
  .map((i) => ({ id: i.id, email: i.email, expira: i.expiresAt }));

export function viewAssinatura(a, { admin = true } = {}) {
  const cl = store.clientes().find((c) => c.id === a.cliente_id);
  const p = pack(a.pack);
  const s = situacao(a);
  const v = {
    id: a.id, cliente_id: a.cliente_id, cliente: cl?.nome || a.cliente_id,
    pack: p ? { id: p.id, nome: p.nome, modulos: p.modulos, descricao: p.descricao } : { id: a.pack, nome: a.pack, modulos: [] },
    valor_brl: a.valor_brl, status: a.status, situacao: s, inicio: a.inicio, fim_teste: a.fim_teste, proximo_vencimento: a.proximo_vencimento,
    limites: { posts_mes: a.limites?.posts_mes ?? p?.posts_mes ?? 0, videos_mes: a.limites?.videos_mes ?? p?.videos_mes ?? 0, usuarios: p?.usuarios ?? 1, proprios: !!a.limites },
    uso: usoDoMesCliente(a.cliente_id),
    pagamentos: a.pagamentos.slice(0, admin ? 24 : 12).map(({ registrado_por, ...x }) => (admin ? { ...x, registrado_por } : x)),
  };
  if (admin) Object.assign(v, { obs: a.obs, historico: (a.historico || []).slice(-20).reverse(), usuarios: usuariosDoCliente(a.cliente_id), convites: convitesDoCliente(a.cliente_id), kit_completo: !!cl && kitCompleto(cl.marca) });
  return v;
}

// Números do painel de assinantes. MRR = soma das mensalidades das assinaturas ativas (teste e canceladas fora).
export function resumoAssinaturas() {
  const r = { mrr: 0, ativas: 0, em_teste: 0, atrasadas: 0, suspensas: 0, pausadas: 0, canceladas: 0, total: lista().length, a_receber_7d: 0 };
  const hoje = hojeRecife(); const em7 = somarDias(hoje, 7);
  for (const a of lista()) {
    const s = situacao(a);
    if (a.status === 'ativa') { r.mrr += a.valor_brl; r.ativas++; if (a.proximo_vencimento <= em7 && s.codigo === 'em_dia') r.a_receber_7d += a.valor_brl; }
    if (s.codigo === 'teste') r.em_teste++;
    if (s.codigo === 'atrasada') r.atrasadas++;
    if (s.codigo === 'suspensa' || s.codigo === 'teste_vencido') r.suspensas++;
    if (a.status === 'pausada') r.pausadas++;
    if (a.status === 'cancelada') r.canceladas++;
  }
  r.mrr = brl(r.mrr); r.a_receber_7d = brl(r.a_receber_7d);
  return r;
}
