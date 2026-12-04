import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { store } from './store.js';
import { httpJson } from './http.js';
import { parseCsv } from './planilha.js';
import * as wa from './platforms/whatsapp.js';
import * as dm from './platforms/metaDm.js';
import * as email from './platforms/email.js';
import { agentePausado } from './fila.js';

// Modelo do Felipe: o principal por padrão; AI_MODEL_FELIPE=claude-haiku-5-5 corta o custo das conversas (mensagens curtas).
const MODEL_FELIPE = () => process.env.AI_MODEL_FELIPE || config.model;

// Felipe Macedo — SDR (pré-vendas) com IA. Modelo: SDR conversacional BANT/SPIN (como 11x Alice, Artisan Ava, HubSpot Breeze, salesbots do Kommo):
// recebe lead de campanha → primeiro contato (template aprovado) → conversa curta e uma pergunta por vez → qualifica → entrega ao humano.
// Regras fixas: só fala com quem tem consentimento, respeita "PARAR", nunca inventa preço/promessa, avisa que é assistente virtual se perguntado,
// mensagens ativas só em horário comercial, disparos em massa só depois de aprovação de administrador.

const here = path.dirname(fileURLToPath(import.meta.url));
const prompt = () => { try { return fs.readFileSync(path.join(here, '..', 'prompts', 'felipe.md'), 'utf8'); } catch { return ''; } };
// Base de conhecimento por produto (padrão por cliente; o painel pode substituir).
let BASE = null;
const baseProdutos = () => { if (!BASE) { try { BASE = JSON.parse(fs.readFileSync(path.join(here, 'vendasProdutos.json'), 'utf8')); } catch { BASE = {}; } } return BASE; };
const agora = () => new Date().toISOString();
const uid = () => crypto.randomBytes(6).toString('hex');
const trunc = (s, n) => String(s ?? '').slice(0, n);
const HORAS = (n) => n * 3600e3;
export const STATUS = { novo: 'Novo', contatado: 'Contatado', em_conversa: 'Em conversa', qualificado: 'Qualificado', desqualificado: 'Desqualificado', humano: 'Com humano', sem_resposta: 'Sem resposta', optout: 'Pediu para parar' };
const OPTOUT = /^\s*(parar|pare|sair|stop|cancelar|descadastrar|remover|n[aã]o quero( mais)?( receber)?( mensagens?)?|me (tire|remova|exclua)|chega)\W*$/i;
const FIM_OK = ['qualificado', 'desqualificado', 'optout'];

// ---------- Utilidades ----------
export function normalizarTelefone(raw) {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (!d) return null;
  d = d.replace(/^00/, '').replace(/^0+(?=\d{10,11}$)/, '');
  if (d.length === 10 || d.length === 11) d = '55' + d;
  if (d.startsWith('55') && (d.length < 12 || d.length > 13)) return null;
  return d.length >= 11 && d.length <= 15 ? d : null;
}
const primeiroNome = (n) => trunc(String(n || '').trim().split(/\s+/)[0], 40) || '';
const dentroDoHorario = (cfg, d = new Date()) => {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'America/Recife' }).format(d));
  const dow = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'America/Recife' }).format(d);
  if (dow === 'Sun') return false;
  return h >= cfg.horario_inicio && h < cfg.horario_fim;
};
const hojeRecife = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

// ---------- Configuração por cliente ----------
const PADRAO = {
  ativo: false, empresa: '', oferta: '', apresentacao: '', publico: '', criterios: '',
  perguntas: ['Qual é o principal desafio que você quer resolver hoje?', 'Para quando você pretende resolver isso?', 'Você é quem decide ou mais alguém participa da decisão?'],
  horario_inicio: 8, horario_fim: 20, template: '', max_respostas_dia: 30, followup_horas: [4, 20], proximo_passo: 'Um especialista da nossa equipe vai continuar com você por aqui.',
  // Comentários no Instagram/Facebook: desligado | palavras (só comentários com as palavras-chave) | todos.
  comentarios: 'desligado', comentarios_palavras: ['quero', 'preço', 'preco', 'valor', 'quanto', 'como funciona', 'info', 'interesse', 'orçamento', 'eu', 'link'], comentarios_mensagem: '',
  email_followup_dias: [3, 7],
};
export const MODOS_COMENTARIO = ['desligado', 'palavras', 'todos'];
export function getConfig(clienteRef) {
  const c = store.cliente(clienteRef) || store.cliente();
  const salvo = store.vendas().config[c.id] || {};
  const produtos = Array.isArray(salvo.produtos) ? salvo.produtos : (baseProdutos()[c.id] || []);
  return { ...PADRAO, empresa: c.nome, ...salvo, produtos, produtos_origem: Array.isArray(salvo.produtos) ? 'painel' : 'base', cliente_id: c.id, cliente: c.nome };
}
const LISTA = (v, n, max = 300) => (Array.isArray(v) ? v : String(v || '').split('\n')).map((x) => trunc(String(x).trim(), max)).filter(Boolean).slice(0, n);
const slug = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
export function limparProduto(p = {}) {
  const nome = trunc(String(p.nome || '').trim(), 80); if (!nome) return null;
  const pares = (arr, a, b) => (Array.isArray(arr) ? arr : []).map((x) => ({ [a]: trunc(x?.[a], 300), [b]: trunc(x?.[b], 800) })).filter((x) => x[a] && x[b]).slice(0, 15);
  return {
    id: slug(p.id || nome), nome, resumo: trunc(p.resumo, 800), para_quem: trunc(p.para_quem, 600), dores: LISTA(p.dores, 10), beneficios: LISTA(p.beneficios, 10), diferenciais: LISTA(p.diferenciais, 10, 500),
    preco: trunc(p.preco, 800), faq: pares(p.faq, 'p', 'r'), objecoes: pares(p.objecoes, 'o', 'r'), qualifica: trunc(p.qualifica, 500), desqualifica: trunc(p.desqualifica, 500),
    perguntas: LISTA(p.perguntas, 6), proximo_passo: trunc(p.proximo_passo, 300), palavras_chave: LISTA(p.palavras_chave, 30, 60).map((x) => x.toLowerCase()),
  };
}
export const produtosDe = (clienteRef) => getConfig(clienteRef).produtos;
const sem = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// Acha o produto por id, nome ou palavra-chave (campanha, coluna "produto" do CRM, texto do lead).
export function acharProduto(clienteRef, texto) {
  const t = sem(texto); if (!t) return null;
  const ps = produtosDe(clienteRef);
  const direto = ps.find((p) => p.id === t || sem(p.nome) === t) || ps.find((p) => t.includes(sem(p.nome)) || t.includes(p.id));
  if (direto) return direto;
  // Por palavra-chave: vence o produto com mais termos encontrados (empate: o primeiro da lista).
  let melhor = null, max = 0;
  const tem = (k) => (` ${t.replace(/[^a-z0-9]+/g, ' ')} `).includes(` ${k.replace(/[^a-z0-9]+/g, ' ').trim()} `); // palavra inteira ("ads" não casa com "leads")
  for (const p of ps) { const n = new Set((p.palavras_chave || []).map(sem).filter((k) => k && tem(k))).size; if (n > max) { max = n; melhor = p; } }
  return melhor;
}
export function salvarConfig(clienteRef, patch = {}) {
  const c = store.cliente(clienteRef); if (!c) return { error: 'Cliente não encontrado.' };
  const at = store.vendas().config[c.id] || {};
  const n = { ...at };
  for (const k of ['empresa', 'oferta', 'apresentacao', 'publico', 'criterios', 'template', 'proximo_passo']) if (patch[k] !== undefined) n[k] = trunc(patch[k], 1500);
  if (patch.ativo !== undefined) n.ativo = !!patch.ativo;
  if (Array.isArray(patch.perguntas)) n.perguntas = patch.perguntas.map((x) => trunc(x, 300).trim()).filter(Boolean).slice(0, 6);
  for (const k of ['horario_inicio', 'horario_fim']) if (patch[k] !== undefined) n[k] = Math.min(Math.max(parseInt(patch[k], 10) || 0, 0), 24);
  if (patch.max_respostas_dia !== undefined) n.max_respostas_dia = Math.min(Math.max(parseInt(patch.max_respostas_dia, 10) || 30, 1), 200);
  if (Array.isArray(patch.followup_horas)) n.followup_horas = patch.followup_horas.map(Number).filter((x) => x > 0 && x < 24).slice(0, 2);
  if (patch.comentarios !== undefined) { if (!MODOS_COMENTARIO.includes(patch.comentarios)) return { error: 'Comentários: use desligado, palavras ou todos.' }; n.comentarios = patch.comentarios; }
  if (patch.comentarios_palavras !== undefined) n.comentarios_palavras = LISTA(patch.comentarios_palavras, 40, 60).map((x) => x.toLowerCase());
  if (patch.comentarios_mensagem !== undefined) n.comentarios_mensagem = trunc(patch.comentarios_mensagem, 900);
  if (patch.email_followup_dias !== undefined) n.email_followup_dias = (Array.isArray(patch.email_followup_dias) ? patch.email_followup_dias : String(patch.email_followup_dias).split(/[,;\s]+/)).map(Number).filter((x) => x > 0 && x <= 30).slice(0, 3);
  if (patch.produtos === null) delete n.produtos; // volta para a base padrão
  else if (Array.isArray(patch.produtos)) {
    const ps = patch.produtos.slice(0, 20).map(limparProduto).filter(Boolean);
    if (patch.produtos.length && !ps.length) return { error: 'Nenhum produto válido: cada produto precisa ao menos de "nome".' };
    const ids = new Set(); for (const p of ps) { while (ids.has(p.id)) p.id += '-2'; ids.add(p.id); }
    n.produtos = ps;
  }
  store.vendas().config[c.id] = n; store.saveVendas();
  return { config: getConfig(c.id) };
}
const clientePadraoVendas = () => {
  const ref = config.vendas.clientePadrao;
  return store.cliente(ref) || store.clientes().find((c) => store.vendas().config[c.id]?.ativo) || store.cliente();
};

// ---------- Leads ----------
export const listarLeads = (f = {}) => store.vendas().leads
  .filter((l) => (!f.cliente || l.cliente_id === store.cliente(f.cliente)?.id) && (!f.status || l.status === f.status) && (!f.origem || l.origem === f.origem))
  .sort((a, b) => String(b.atualizado_em).localeCompare(String(a.atualizado_em)));
export const getLead = (id) => store.vendas().leads.find((l) => l.id === id);
const resumo = (l) => ({ id: l.id, canal: l.canal || 'whatsapp', cliente_id: l.cliente_id, produto: l.produto || '', produto_nome: (l.produto && produtosDe(l.cliente_id).find((p) => p.id === l.produto)?.nome) || '', crm_id: l.crm_id || '', nome: l.nome, telefone: l.telefone, email: l.email, origem: l.origem, campanha: l.campanha, status: l.status, status_texto: STATUS[l.status], score: l.score, consentimento: l.consentimento, humano: !!l.humano, qualificacao: l.qualificacao, resumo: l.resumo, comentario: l.comentario || null, criado_em: l.criado_em, atualizado_em: l.atualizado_em, ultima: l.mensagens.at(-1) ? { de: l.mensagens.at(-1).de, texto: trunc(l.mensagens.at(-1).texto, 120), at: l.mensagens.at(-1).at } : null, total_mensagens: l.mensagens.length });
export const viewLead = resumo;

export function addLead(d = {}, by = 'sistema') {
  const cli = store.cliente(d.cliente) || clientePadraoVendas();
  // Sem telefone válido mas com e-mail: o lead é de e-mail.
  let canal = ['instagram', 'facebook', 'email'].includes(d.canal) ? d.canal : 'whatsapp';
  if (canal === 'whatsapp' && !d.canal && !normalizarTelefone(d.telefone) && email.normalizarEmail(d.email)) canal = 'email';
  const tel = canal === 'whatsapp' ? normalizarTelefone(d.telefone) : canal === 'email' ? email.normalizarEmail(d.email || d.contato_id) : trunc(d.contato_id, 60);
  if (!tel) return { error: canal === 'whatsapp' ? 'Telefone inválido (use DDD + número).' : canal === 'email' ? 'E-mail inválido.' : 'Sem identificador da conta.' };
  if (canal === 'email') d = { ...d, email: tel };
  const existente = store.vendas().leads.find((l) => l.cliente_id === cli.id && (l.canal || 'whatsapp') === canal && l.telefone === tel);
  const prod = acharProduto(cli.id, d.produto) || acharProduto(cli.id, d.campanha);
  if (existente) {
    for (const k of ['nome', 'email', 'campanha']) if (!existente[k] && d[k]) existente[k] = trunc(d[k], 120);
    if (!existente.produto && prod) existente.produto = prod.id;
    if (d.crm_id && !existente.crm_id) existente.crm_id = trunc(d.crm_id, 80);
    if (d.consentimento === true) existente.consentimento = true;
    store.saveVendas();
    return { lead: existente, duplicado: true };
  }
  const l = {
    id: uid(), canal, cliente_id: cli.id, nome: trunc(d.nome, 120), telefone: tel, email: trunc(d.email, 160), origem: trunc(d.origem || 'manual', 40), campanha: trunc(d.campanha, 160),
    produto: prod?.id || '', crm_id: trunc(d.crm_id, 80), consentimento: d.consentimento === true, status: 'novo', score: 0, qualificacao: {}, resumo: '', humano: false, etapa: 0, followups: 0,
    mensagens: [], criado_em: agora(), atualizado_em: agora(), por: by, respostas_dia: { dia: '', n: 0 },
  };
  store.vendas().leads.push(l);
  store.saveVendas();
  store.log({ type: 'lead_novo', cliente: cli.nome, origem: l.origem, by });
  return { lead: l };
}

// CSV de uma lista do CRM. Colunas aceitas: nome, telefone/celular/whatsapp, email, campanha. Só entra com consentimento declarado.
// canal "email": todos viram leads de e-mail; sem canal: WhatsApp quando há telefone válido, senão e-mail.
export function importarCsv(clienteRef, csv, { consentimento = false, origem = 'crm', by = 'painel', canal = '' } = {}) {
  const rows = parseCsv(csv).filter((r) => r.some((c) => String(c).trim()));
  if (rows.length < 2) return { error: 'O CSV precisa ter cabeçalho e ao menos uma linha.' };
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  const cab = rows[0].map(norm);
  const idx = (...nomes) => cab.findIndex((c) => nomes.some((n) => c === n || c.includes(n)));
  const iN = idx('nome', 'name'), iT = idx('telefone', 'celular', 'whatsapp', 'phone', 'fone'), iE = idx('email', 'e-mail'), iC = idx('campanha'), iP = idx('produto', 'interesse', 'servico'), iId = cab.findIndex((c) => ['crm_id', 'id_crm', 'id', 'id do lead', 'lead_id'].includes(c));
  if (canal === 'email' ? iE < 0 : iT < 0 && iE < 0) return { error: canal === 'email' ? 'Não achei a coluna de e-mail.' : 'Não achei a coluna de telefone (telefone, celular ou whatsapp) nem de e-mail.' };
  let novos = 0, duplicados = 0, invalidos = 0;
  for (const r of rows.slice(1)) {
    const res = addLead({ cliente: clienteRef, canal: canal === 'email' ? 'email' : undefined, nome: r[iN], telefone: iT >= 0 ? r[iT] : '', email: iE >= 0 ? r[iE] : '', campanha: iC >= 0 ? r[iC] : '', produto: iP >= 0 ? r[iP] : '', crm_id: iId >= 0 && iId !== iT ? r[iId] : '', origem, consentimento: !!consentimento }, by);
    if (res.error) invalidos++; else if (res.duplicado) duplicados++; else novos++;
  }
  return { novos, duplicados, invalidos, consentimento: !!consentimento };
}

// ---------- Envio ----------
function registrar(l, de, texto, extra = {}) {
  l.mensagens.push({ de, texto: trunc(texto, 4000), at: agora(), ...extra });
  if (l.mensagens.length > 100) l.mensagens.splice(0, l.mensagens.length - 100);
  l.atualizado_em = agora();
}
// E-mail não tem janela de 24h; WhatsApp e Direct/Messenger só respondem quem escreveu nas últimas 24h.
const dentroDaJanela = (l) => (l.canal === 'email') || (!!l.ultima_entrada && Date.now() - new Date(l.ultima_entrada).getTime() < HORAS(24));
const assuntoResposta = (l) => { const a = l.email_assunto || `Contato da ${getConfig(l.cliente_id).empresa}`; return /^re:/i.test(a) ? a : `Re: ${a}`; };

async function enviarTexto(l, texto, de = 'felipe', { assunto } = {}) {
  if (l.status === 'optout') return { error: 'Lead pediu para parar.' };
  const canal = l.canal || 'whatsapp';
  if (!dentroDaJanela(l)) return { error: canal === 'whatsapp' ? 'Fora da janela de 24h do WhatsApp: só é possível enviar um template aprovado.' : 'Fora da janela de 24h do Instagram/Messenger: só dá para responder quem escreveu há menos de 24h.' };
  const extra = canal === 'email' ? { assunto: assunto || assuntoResposta(l) } : {};
  if (config.dryRun) { registrar(l, de, texto, { ...extra, simulado: true }); store.saveVendas(); return { ok: true, simulado: true }; }
  try {
    let r;
    if (canal === 'email') r = await email.enviar({ para: l.telefone, assunto: extra.assunto, texto, empresa: getConfig(l.cliente_id).empresa, leadId: l.id, emResposta: l.email_ultimo_id });
    else r = canal === 'whatsapp' ? await wa.enviarTexto(l.telefone, texto) : await dm.enviarTexto(l.telefone, texto);
    registrar(l, de, texto, { ...extra, wa_id: r?.messages?.[0]?.id || r?.message_id || r?.id }); store.saveVendas(); return { ok: true };
  } catch (e) { registrar(l, 'sistema', `Falha ao enviar: ${trunc(e.message, 200)}`, { erro: true }); store.saveVendas(); return { error: e.message }; }
}
// Contadores diários de abordagens ativas, um por tipo (WhatsApp por template, e-mail, resposta a comentário).
const LIMITES = { template: () => config.vendas.maxDisparosDia, email: () => config.vendas.maxEmailsDia, comentario: () => config.vendas.maxComentariosDia };
function contaHoje(tipo = 'template') {
  const v = store.vendas(); const hoje = hojeRecife(); const k = tipo === 'template' ? 'contador' : `contador_${tipo}`;
  v[k] ||= { dia: '', n: 0 };
  if (v[k].dia !== hoje) v[k] = { dia: hoje, n: 0 };
  return v[k];
}
const contaTemplatesHoje = () => contaHoje('template');
export const limiteDisparosRestante = (tipo = 'template') => Math.max(0, LIMITES[tipo]() - contaHoje(tipo).n);

// Primeiro contato pelo canal do lead.
export async function enviarPrimeiroContato(l, opts = {}) {
  const canal = l.canal || 'whatsapp';
  if (canal === 'email') return enviarEmailInicial(l, opts);
  if (canal !== 'whatsapp') return l.comentario ? responderComentario(l) : { error: 'No Instagram/Messenger o Felipe só aborda quem comentou num post ou anúncio, ou quem escreveu primeiro.' };
  return enviarTemplateLead(l, opts);
}

// ---------- E-mail ativo ----------
function perguntaInicial(l, cfg) {
  const prod = l.produto && cfg.produtos.find((p) => p.id === l.produto);
  return (prod?.perguntas?.length ? prod.perguntas : cfg.perguntas)[0] || 'Qual é o principal desafio que você quer resolver hoje?';
}
function emailInicialRoteiro(l, cfg) {
  const prod = l.produto && cfg.produtos.find((p) => p.id === l.produto);
  const nome = primeiroNome(l.nome);
  const assunto = prod ? `${nome ? nome + ', ' : ''}sobre ${prod.nome}` : `${nome ? nome + ', ' : ''}uma pergunta rápida`;
  const contexto = prod ? `Estou entrando em contato por causa do seu interesse em ${prod.nome}${prod.resumo ? `: ${trunc(prod.resumo, 220)}` : '.'}` : (cfg.oferta ? `Estou entrando em contato porque trabalhamos com ${trunc(cfg.oferta, 220)}` : 'Estou entrando em contato para entender se podemos ajudar você.');
  const texto = [`Olá${nome ? ', ' + nome : ''}!`, `Aqui é o Felipe, assistente virtual da ${cfg.empresa}. ${cfg.apresentacao || ''}`.trim(), contexto, `Para eu entender se faz sentido para você: ${perguntaInicial(l, cfg)}`, 'É só responder este e-mail.'].join('\n\n');
  return { assunto, texto };
}
async function emailInicialIA(l, cfg) {
  if (!config.anthropicKey) return null;
  const { chamarIA, iaComProblema, marcarIA } = await import('./agent.js');
  if (iaComProblema()) return null;
  const sys = `${prompt()}\n\n---\nCANAL: e-mail. Você vai escrever o PRIMEIRO e-mail para este lead.\nDados do lead: nome="${trunc(l.nome, 60)}", origem=${l.origem}${l.campanha ? `, campanha="${trunc(l.campanha, 80)}"` : ''}${l.produto ? `, produto de interesse=${l.produto}` : ''}.\n\n${contextoMarca(cfg, l)}`;
  const pedido = `Escreva o primeiro e-mail: apresente-se como Felipe, assistente virtual da empresa; conecte com a dor que o produto resolve; termine com UMA pergunta de qualificação (sugestão: "${perguntaInicial(l, cfg)}"). Até 90 palavras no corpo, sem emoji, sem promessas, sem assinatura nem link de descadastro (são adicionados automaticamente).\nFormato exato: primeira linha "Assunto: ..." (até 60 caracteres), uma linha em branco e o corpo.`;
  try {
    const res = await chamarIA({ model: MODEL_FELIPE(), max_tokens: 3000, effort: 'low', system: [sys], messages: [{ role: 'user', content: pedido }] }, { origem: 'felipe', cliente: l.cliente_id });
    marcarIA(null);
    const t = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    const m = t.match(/^\s*Assunto:\s*(.+)\n+([\s\S]+)$/i);
    return m ? { assunto: trunc(m[1].trim(), 80), texto: trunc(m[2].replace(/\*\*/g, '').trim(), 2000) } : null;
  } catch (e) { marcarIA(e); return null; }
}
export async function enviarEmailInicial(l, { motivo = 'primeiro_contato' } = {}) {
  if (l.canal !== 'email') return { error: 'Este lead não é de e-mail.' };
  if (!config.dryRun && !email.configurado()) return { error: 'E-mail não configurado (RESEND_API_KEY e VENDAS_EMAIL_FROM ou MAIL_FROM).' };
  if (l.consentimento !== true) return { error: 'Lead sem consentimento registrado.' };
  if (['optout', 'humano'].includes(l.status)) return { error: `Lead está como "${STATUS[l.status]}".` };
  const c = contaHoje('email');
  if (c.n >= config.vendas.maxEmailsDia) return { error: `Limite diário de ${config.vendas.maxEmailsDia} e-mails atingido.` };
  const cfg = getConfig(l.cliente_id);
  const msg = (await emailInicialIA(l, cfg)) || emailInicialRoteiro(l, cfg);
  l.email_assunto = msg.assunto;
  const r = await enviarTexto(l, msg.texto, 'felipe', { assunto: msg.assunto });
  if (r.error) { l.falhas = (l.falhas || 0) + 1; store.saveVendas(); return r; }
  c.n++;
  l.mensagens.at(-1).motivo = motivo;
  if (!l.etapa) l.etapa = 1; // o roteiro sem IA continua da 2ª pergunta
  if (l.status === 'novo') l.status = 'contatado';
  l.contatado_em = agora(); l.followups = 0;
  store.saveVendas();
  return { ok: true };
}
export function sairEmail(leadId, token) {
  const l = getLead(leadId);
  if (!l || !email.tokenSairValido(leadId, token)) return { error: 'Link inválido.' };
  if (l.status !== 'optout') { l.status = 'optout'; l.humano = false; registrar(l, 'sistema', 'Descadastrou-se pelo link do e-mail.'); store.saveVendas(); store.log({ type: 'lead_optout', lead: l.id, canal: 'email' }); notificarCrm(l, 'optout').catch(() => {}); }
  return { ok: true, empresa: getConfig(l.cliente_id).empresa };
}

// ---------- Comentários no Instagram/Facebook (resposta privada oficial da Meta) ----------
const COMENTARIO_VALIDADE = HORAS(24 * 7) - HORAS(6); // a Meta aceita até 7 dias; margem de 6h
function comentarioInteressa(cfg, texto) {
  if (cfg.comentarios === 'todos') return true;
  if (cfg.comentarios !== 'palavras') return false;
  const t = ` ${sem(texto).replace(/[^a-z0-9]+/g, ' ')} `;
  return (cfg.comentarios_palavras || []).some((k) => { const p = sem(k).replace(/[^a-z0-9]+/g, ' ').trim(); return p && t.includes(` ${p} `); });
}
export async function receberComentario({ canal, comment_id, autor_id, nome, texto, post_id, at } = {}) {
  if (!comment_id || !autor_id || !['instagram', 'facebook'].includes(canal)) return { ignorado: true };
  const v = store.vendas(); v.vistos ||= [];
  const chave = 'c:' + comment_id; if (v.vistos.includes(chave)) return { duplicado: true };
  const cli = clientePadraoVendas(); const cfg = getConfig(cli.id);
  if (!cfg.ativo || cfg.comentarios === 'desligado') return { ignorado: 'comentários desligados' };
  if (!comentarioInteressa(cfg, texto)) return { ignorado: 'sem palavra-chave' };
  v.vistos.push(chave); if (v.vistos.length > 500) v.vistos.splice(0, v.vistos.length - 500);
  const existente = v.leads.find((l) => l.cliente_id === cli.id && l.canal === canal && (l.telefone === autor_id || l.comentario_autor === autor_id));
  if (existente && existente.status !== 'novo') { store.saveVendas(); return { ignorado: 'já em contato', lead: existente }; }
  const r = existente ? { lead: existente } : addLead({ cliente: cli.id, canal, contato_id: autor_id, nome, origem: 'comentario', produto: texto, consentimento: true }, canal);
  if (r.error) return r;
  const l = r.lead;
  l.comentario = { id: trunc(comment_id, 120), texto: trunc(texto, 500), post_id: trunc(post_id, 120), at: at || agora() }; l.comentario_autor = autor_id;
  if (!l.produto) { const p = acharProduto(cli.id, texto); if (p) l.produto = p.id; }
  registrar(l, 'lead', `(comentário público) ${texto || ''}`.trim(), { comentario: true });
  store.saveVendas();
  if (dentroDoHorario(cfg)) await responderComentario(l);
  return { lead: l };
}
function mensagemComentario(l, cfg) {
  const nome = primeiroNome(l.nome); const pergunta = perguntaInicial(l, cfg);
  if (cfg.comentarios_mensagem) return cfg.comentarios_mensagem.replace(/\{nome\}/g, nome).replace(/\{empresa\}/g, cfg.empresa).replace(/\{pergunta\}/g, pergunta).replace(/\{comentario\}/g, trunc(l.comentario?.texto, 120)).replace(/\s+([,!.?])/g, '$1').trim();
  return `Oi${nome ? ', ' + nome : ''}! Aqui é o Felipe, assistente virtual da ${cfg.empresa}. Vi seu comentário e vim te responder por aqui. ${pergunta}`;
}
export async function responderComentario(l) {
  if (!l.comentario?.id || l.comentario.respondido) return { error: 'Sem comentário pendente para responder.' };
  if (['optout', 'humano'].includes(l.status)) return { error: `Lead está como "${STATUS[l.status]}".` };
  if (Date.now() - new Date(l.comentario.at).getTime() > COMENTARIO_VALIDADE) { l.status = 'sem_resposta'; l.comentario.respondido = 'expirado'; registrar(l, 'sistema', 'Comentário com mais de 7 dias: a Meta não permite mais a resposta privada.'); store.saveVendas(); return { error: 'Comentário expirado (mais de 7 dias).' }; }
  const c = contaHoje('comentario'); if (c.n >= config.vendas.maxComentariosDia) return { error: `Limite diário de ${config.vendas.maxComentariosDia} respostas a comentários atingido.` };
  const cfg = getConfig(l.cliente_id); const texto = mensagemComentario(l, cfg);
  try {
    let r = {};
    if (!config.dryRun) r = await dm.enviarRespostaPrivada(l.comentario.id, texto);
    // A Meta devolve o id da pessoa na conversa (PSID/IGSID): é por ele que a resposta dela chega.
    if (r?.recipient_id && r.recipient_id !== l.telefone) l.telefone = trunc(r.recipient_id, 60);
    c.n++; l.comentario.respondido = agora();
    registrar(l, 'felipe', texto, { motivo: 'comentario', wa_id: r?.message_id, simulado: config.dryRun || undefined });
    if (l.status === 'novo') l.status = 'contatado';
    if (!l.etapa) l.etapa = 1;
    l.contatado_em = agora(); store.saveVendas();
    return { ok: true };
  } catch (e) { l.falhas = (l.falhas || 0) + 1; registrar(l, 'sistema', `Falha na resposta privada: ${trunc(e.message, 200)}`, { erro: true }); if (l.falhas >= 3) l.comentario.respondido = 'falhou'; store.saveVendas(); return { error: e.message }; }
}

// Primeiro contato (ou disparo): template aprovado pela Meta, que é o único formato permitido fora da janela de 24h.
export async function enviarTemplateLead(l, { template, motivo = 'primeiro_contato' } = {}) {
  const cfg = getConfig(l.cliente_id);
  const nome = template || cfg.template || config.whatsapp.template;
  if (!nome) return { error: 'Nenhum template aprovado configurado (WHATSAPP_TEMPLATE ou o campo Template no painel).' };
  if ((l.canal || 'whatsapp') !== 'whatsapp') return { error: 'Primeiro contato ativo só existe no WhatsApp; no Instagram/Messenger o Felipe responde quem escreve primeiro.' };
  if (l.consentimento !== true) return { error: 'Lead sem consentimento registrado.' };
  if (['optout', 'humano'].includes(l.status)) return { error: `Lead está como "${STATUS[l.status]}".` };
  const c = contaTemplatesHoje();
  if (c.n >= config.vendas.maxDisparosDia) return { error: `Limite diário de ${config.vendas.maxDisparosDia} templates atingido.` };
  const params = [primeiroNome(l.nome) || 'tudo bem', cfg.empresa];
  try {
    if (!config.dryRun) await wa.enviarTemplate(l.telefone, nome, params, config.whatsapp.templateLang);
    c.n++;
    registrar(l, 'felipe', `[template ${nome}] Olá ${params[0]}, aqui é o Felipe da ${cfg.empresa}.`, { template: nome, motivo, simulado: config.dryRun || undefined });
    if (l.status === 'novo') l.status = 'contatado';
    l.contatado_em = agora();
    store.saveVendas();
    return { ok: true };
  } catch (e) { registrar(l, 'sistema', `Falha no template: ${trunc(e.message, 200)}`, { erro: true }); l.falhas = (l.falhas || 0) + 1; store.saveVendas(); return { error: e.message }; }
}

// ---------- Conversa ----------
const emFila = new Map();
const serializar = (id, fn) => { const p = (emFila.get(id) || Promise.resolve()).catch(() => {}).then(fn); emFila.set(id, p); p.finally(() => { if (emFila.get(id) === p) emFila.delete(id); }).catch(() => {}); return p; };

export function receberMensagem({ canal = 'whatsapp', id, de, nome, texto, tipo = 'text', at, assunto, message_id } = {}) {
  const tel = canal === 'whatsapp' ? normalizarTelefone(de) : canal === 'email' ? email.normalizarEmail(de) : trunc(de, 60);
  if (!tel) return Promise.resolve({ ignorado: true });
  const v = store.vendas(); v.vistos ||= [];
  if (id) { if (v.vistos.includes(id)) return Promise.resolve({ duplicada: true }); v.vistos.push(id); if (v.vistos.length > 500) v.vistos.splice(0, v.vistos.length - 500); }
  let l = v.leads.filter((x) => x.telefone === tel && (x.canal || 'whatsapp') === canal).sort((a, b) => String(b.contatado_em || b.criado_em).localeCompare(String(a.contatado_em || a.criado_em)))[0];
  if (!l) {
    const r = addLead({ canal, telefone: tel, contato_id: tel, email: canal === 'email' ? tel : '', nome, origem: canal, consentimento: true }, canal); // quem escreve primeiro está iniciando a conversa
    l = r.lead;
  }
  if (!l.nome && nome) l.nome = trunc(nome, 120);
  if (canal === 'email') { if (message_id) l.email_ultimo_id = trunc(message_id, 300); if (!l.email_assunto && assunto) l.email_assunto = trunc(assunto, 200); }
  return serializar(l.id, () => processarEntrada(l, { id, texto: texto || '', tipo, at }));
}

async function processarEntrada(l, { id, texto, tipo, at }) {
  l.ultima_entrada = at || agora(); l.followups = 0; l.consentimento = true;
  registrar(l, 'lead', texto || `[${tipo}]`, { wa_id: id });
  if (id && !config.dryRun && (l.canal || 'whatsapp') === 'whatsapp' && wa.configurado()) wa.marcarLida(id);
  if (OPTOUT.test(texto)) {
    l.status = 'optout'; store.saveVendas();
    store.log({ type: 'lead_optout', lead: l.id }); notificarCrm(l, 'optout').catch(() => {});
    await enviarTexto(l, 'Pronto, não envio mais mensagens. Se mudar de ideia, é só escrever por aqui. 🙂');
    return { optout: true };
  }
  if (l.status === 'optout') l.status = 'em_conversa'; // voltou a escrever por conta própria
  if (l.humano || l.status === 'humano') { store.saveVendas(); return { humano: true }; }
  const cfg = getConfig(l.cliente_id);
  const hoje = hojeRecife(); if (l.respostas_dia?.dia !== hoje) l.respostas_dia = { dia: hoje, n: 0 };
  if (l.respostas_dia.n >= cfg.max_respostas_dia) { passarAoHumano(l, 'limite diário de respostas atingido'); return { limite: true }; }
  if (tipo !== 'text' && tipo !== 'button' && tipo !== 'interactive') {
    store.saveVendas();
    await enviarTexto(l, 'Por aqui consigo ler só mensagens de texto. Pode me escrever em texto, por favor? 🙂');
    return { midia: true };
  }
  l.respostas_dia.n++;
  if (l.status === 'novo' || l.status === 'contatado' || l.status === 'sem_resposta') l.status = 'em_conversa';
  let resp;
  try { resp = await responderComIA(l, cfg); } catch (e) { resp = null; l.ia_erro = trunc(e.message, 200); }
  if (!resp) resp = responderRoteiro(l, cfg);
  if (resp.texto) await enviarTexto(l, resp.texto);
  store.saveVendas();
  return { respondido: !!resp.texto, status: l.status };
}

// Integração com o CRM: avisa o CRM (VENDAS_CRM_WEBHOOK) quando o lead muda de situação.
export async function notificarCrm(l, evento) {
  const url = config.vendas.crmWebhook; if (!url || !l) return { ignorado: true };
  try {
    const r = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'content-type': 'application/json', ...(config.vendas.hookKey ? { 'x-hook-key': config.vendas.hookKey } : {}) },
      body: JSON.stringify({ evento, lead: { ...resumo(l), qualificacao: l.qualificacao, cliente: store.cliente(l.cliente_id)?.nome || '' }, at: agora() }) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return { ok: true };
  } catch (e) { store.log({ type: 'crm_webhook_erro', lead: l.id, evento, erro: trunc(e.message, 200) }); return { error: e.message }; }
}
function passarAoHumano(l, motivo) {
  l.status = 'humano'; l.humano = true; l.motivo_humano = trunc(motivo, 200);
  registrar(l, 'sistema', `Felipe passou para um humano: ${motivo}`);
  store.log({ type: 'lead_humano', lead: l.id, motivo });
  store.saveVendas();
  notificarCrm(l, 'humano').catch(() => {});
}
function qualificar(l, status, score, resumo, produto) {
  const antes = l.status;
  if (produto) { const p = acharProduto(l.cliente_id, produto); if (p) l.produto = p.id; }
  if (status && STATUS[status]) l.status = status;
  if (Number.isFinite(score)) l.score = Math.min(100, Math.max(0, Math.round(score)));
  if (resumo) l.resumo = trunc(resumo, 600);
  if (status === 'qualificado') { l.qualificado_em = agora(); store.log({ type: 'lead_qualificado', lead: l.id, score: l.score }); }
  if (['qualificado', 'desqualificado'].includes(l.status) && l.status !== antes) notificarCrm(l, l.status).catch(() => {});
}

// Roteiro de reserva (sem IA ou sem crédito): faz as perguntas configuradas, uma por vez, e entrega ao humano.
function responderRoteiro(l, cfg) {
  const prod = l.produto && cfg.produtos.find((p) => p.id === l.produto);
  if (prod?.perguntas?.length) cfg = { ...cfg, perguntas: prod.perguntas, proximo_passo: prod.proximo_passo || cfg.proximo_passo };
  const perguntas = cfg.perguntas;
  const ult = l.mensagens.filter((m) => m.de === 'lead').at(-1)?.texto || '';
  l.qualificacao.respostas ||= [];
  if (l.etapa > 0 && l.etapa <= perguntas.length) l.qualificacao.respostas.push({ pergunta: perguntas[l.etapa - 1], resposta: trunc(ult, 300) });
  if (l.etapa === 0) {
    l.etapa = 1;
    const ola = `Olá${primeiroNome(l.nome) ? ', ' + primeiroNome(l.nome) : ''}! Aqui é o Felipe, assistente virtual da ${cfg.empresa}. ${cfg.apresentacao ? cfg.apresentacao + ' ' : ''}Posso te fazer ${perguntas.length === 1 ? 'uma pergunta rápida' : perguntas.length + ' perguntas rápidas'} para entender como ajudar?\n\n${perguntas[0]}`;
    return { texto: ola };
  }
  if (l.etapa < perguntas.length) { const p = perguntas[l.etapa]; l.etapa++; return { texto: p }; }
  if (l.etapa === perguntas.length) {
    l.etapa++;
    qualificar(l, 'qualificado', 60, l.qualificacao.respostas.map((r) => `${r.pergunta} → ${r.resposta}`).join(' | '));
    return { texto: `Obrigado pelas respostas! ${cfg.proximo_passo}` };
  }
  if (!l.humano) l.humano = false;
  return { texto: 'Anotado! Nossa equipe já tem suas informações e continua com você por aqui.' };
}

// IA: conversa com autonomia, uma pergunta por vez, com ferramentas para registrar a qualificação e transferir.
const ferramentas = (cfg) => [
  { name: 'atualizar_lead', description: 'Registra o que você descobriu sobre o lead. Chame sempre que aprender algo novo. status: em_conversa, qualificado (tem necessidade real, prazo e quem decide, ou pediu falar com a equipe) ou desqualificado (sem fit claro). Informe "produto" assim que souber em qual produto o lead tem interesse: a resposta traz a ficha completa dele.',
    input_schema: { type: 'object', properties: { produto: cfg.produtos.length ? { type: 'string', enum: cfg.produtos.map((p) => p.id), description: 'Produto de interesse' } : { type: 'string' }, necessidade: { type: 'string' }, orcamento: { type: 'string' }, prazo: { type: 'string' }, decisor: { type: 'string' }, interesse: { type: 'string' }, score: { type: 'number', description: '0 a 100: chance de virar cliente' }, status: { type: 'string', enum: ['em_conversa', 'qualificado', 'desqualificado'] }, resumo: { type: 'string', description: 'Resumo de 1-3 frases para o vendedor humano' } } } },
  { name: 'transferir_humano', description: 'Passa a conversa para uma pessoa (pedido de falar com humano, reclamação, assunto jurídico/financeiro sensível, lead irritado ou pergunta que você não pode responder).',
    input_schema: { type: 'object', properties: { motivo: { type: 'string' } }, required: ['motivo'] } },
];
const lista = (t, arr) => (arr?.length ? `${t}: ${arr.join('; ')}` : '');
export function fichaProduto(p) {
  return [`### ${p.nome} [id: ${p.id}]`, p.resumo, p.para_quem && `Para quem: ${p.para_quem}`, lista('Dores que resolve', p.dores), lista('Benefícios', p.beneficios), lista('Diferenciais', p.diferenciais),
    p.preco && `Preço e condições (só isto pode ser dito): ${p.preco}`, p.faq?.length && `Dúvidas frequentes (respostas aprovadas):\n${p.faq.map((f) => `- ${f.p} → ${f.r}`).join('\n')}`,
    p.objecoes?.length && `Objeções e como conduzir:\n${p.objecoes.map((o) => `- "${o.o}" → ${o.r}`).join('\n')}`,
    p.qualifica && `Qualifica quando: ${p.qualifica}`, p.desqualifica && `Desqualifica quando: ${p.desqualifica}`, lista('Perguntas de pré-qualificação', p.perguntas), p.proximo_passo && `Próximo passo: ${p.proximo_passo}`].filter(Boolean).join('\n');
}
function contextoMarca(cfg, lead) {
  const m = store.cliente(cfg.cliente_id)?.marca || {};
  const base = [`Empresa: ${cfg.empresa}`, cfg.oferta && `O que vendemos: ${cfg.oferta}`, cfg.publico && `Público: ${cfg.publico}`, cfg.criterios && `Critérios para qualificar: ${cfg.criterios}`, cfg.apresentacao && `Apresentação: ${cfg.apresentacao}`, m.tom_de_voz && `Tom de voz da marca: ${trunc(m.tom_de_voz, 500)}`, m.proibido && `Nunca diga: ${trunc(m.proibido, 300)}`, `Perguntas de qualificação sugeridas: ${cfg.perguntas.join(' / ')}`, `Próximo passo quando qualificado: ${cfg.proximo_passo}`].filter(Boolean).join('\n');
  const ps = cfg.produtos || []; if (!ps.length) return base;
  const atual = lead?.produto && ps.find((p) => p.id === lead.produto);
  // Produto conhecido (ou um só): ficha completa. Vários sem produto definido: catálogo curto para descobrir o interesse.
  const fichas = atual ? [atual] : ps.length === 1 ? ps : [];
  const outros = ps.filter((p) => !fichas.includes(p));
  return [base, '\n## Produtos (base de conhecimento)', ...fichas.map(fichaProduto),
    outros.length && `${fichas.length ? 'Outros produtos da empresa' : 'Catálogo (descubra qual interessa e registre com atualizar_lead.produto para receber a ficha completa)'}:\n${outros.map((p) => `- ${p.nome} [id: ${p.id}]: ${trunc(p.resumo, 220)}${p.para_quem ? ` Para: ${trunc(p.para_quem, 160)}` : ''}`).join('\n')}`].filter(Boolean).join('\n\n');
}
async function responderComIA(l, cfg) {
  if (!config.anthropicKey) return null;
  const { chamarIA, iaComProblema, marcarIA } = await import('./agent.js');
  if (iaComProblema()) return null;
  const hist = l.mensagens.filter((m) => ['lead', 'felipe', 'humano'].includes(m.de) && !m.erro).slice(-24).map((m) => ({ role: m.de === 'lead' ? 'user' : 'assistant', content: trunc(m.texto, 1200) }));
  const msgs = []; // alterna papéis e começa com 'user'
  for (const m of hist) { const u = msgs.at(-1); if (u && u.role === m.role) u.content += '\n' + m.content; else msgs.push({ ...m }); }
  // A conversa começou pelo Felipe (template, e-mail ou resposta a comentário): mantém o que ele disse como contexto.
  if (msgs.length && msgs[0].role !== 'user') msgs.unshift({ role: 'user', content: '(Início do histórico: o Felipe fez o primeiro contato abaixo.)' });
  if (!msgs.some((m) => m.role === 'user' && !m.content.startsWith('(Início do histórico'))) return null;
  const CANAL = { whatsapp: 'WhatsApp', instagram: 'Direct do Instagram', facebook: 'Messenger (Facebook)', email: 'e-mail (pode usar 2 a 5 frases em parágrafos curtos, sem emoji; não escreva saudação de despedida, assinatura nem link de descadastro: são adicionados automaticamente)' };
  const sys = `${prompt()}\n\n---\nCanal desta conversa: ${CANAL[l.canal || 'whatsapp'] || 'WhatsApp'}.${l.comentario ? ` O lead chegou por um comentário público: "${trunc(l.comentario.texto, 200)}".` : ''}\nHoje é ${new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Recife', dateStyle: 'full' })}.\nDados do lead: nome="${trunc(l.nome, 60)}", origem=${l.origem}${l.campanha ? `, campanha="${trunc(l.campanha, 80)}"` : ''}. ${l.produto ? `, produto de interesse=${l.produto}` : ''}. Já sabemos: ${JSON.stringify(l.qualificacao)}.\n\n${contextoMarca(cfg, l)}`;
  const tools = ferramentas(cfg);
  let texto = '';
  try {
    for (let t = 0; t < 4; t++) {
      const res = await chamarIA({ model: MODEL_FELIPE(), max_tokens: 4000, effort: 'low', system: [sys], tools, messages: msgs }, { origem: 'felipe', cliente: l.cliente_id });
      if (res.stop_reason === 'pause_turn') { msgs.push({ role: 'assistant', content: res.content }); continue; }
      const uso = res.content.filter((b) => b.type === 'tool_use');
      texto = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim() || texto;
      if (res.stop_reason !== 'tool_use' || !uso.length) break;
      msgs.push({ role: 'assistant', content: res.content });
      const results = [];
      for (const u of uso) {
        const i = u.input || {};
        if (u.name === 'atualizar_lead') {
          for (const k of ['necessidade', 'orcamento', 'prazo', 'decisor', 'interesse']) if (i[k]) l.qualificacao[k] = trunc(i[k], 300);
          const antes = l.produto;
          qualificar(l, i.status, Number(i.score), i.resumo, i.produto);
          const novo = l.produto && l.produto !== antes ? cfg.produtos.find((p) => p.id === l.produto) : null;
          results.push({ type: 'tool_result', tool_use_id: u.id, content: novo ? `Registrado. Ficha do produto para usar daqui em diante:\n${fichaProduto(novo)}` : 'Registrado.' });
        } else if (u.name === 'transferir_humano') {
          passarAoHumano(l, i.motivo || 'solicitado'); results.push({ type: 'tool_result', tool_use_id: u.id, content: 'Transferido. Despeça-se em uma frase.' });
        } else results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: 'Ferramenta desconhecida.' });
      }
      msgs.push({ role: 'user', content: results });
    }
    marcarIA(null);
  } catch (e) { marcarIA(e); throw e; }
  texto = trunc(texto.replace(/\*\*/g, l.canal === 'email' ? '' : '*'), l.canal === 'email' ? 1800 : 900);
  if (!texto) return null;
  return { texto };
}

// ---------- Ações do painel ----------
export async function responderManual(id, texto, by) {
  const l = getLead(id); if (!l) return { error: 'Lead não encontrado.' };
  if (!String(texto || '').trim()) return { error: 'Escreva a mensagem.' };
  if (l.status !== 'humano') { l.humano = true; l.status = 'humano'; }
  const r = await enviarTexto(l, trunc(texto, 1500), 'humano');
  return r.error ? r : { lead: l };
}
export function definirHumano(id, humano, by) {
  const l = getLead(id); if (!l) return { error: 'Lead não encontrado.' };
  l.humano = !!humano;
  l.status = humano ? 'humano' : (l.qualificado_em ? 'qualificado' : l.mensagens.some((m) => m.de === 'lead') ? 'em_conversa' : 'contatado');
  registrar(l, 'sistema', humano ? `${by} assumiu a conversa.` : `${by} devolveu a conversa ao Felipe.`);
  store.saveVendas(); return { lead: l };
}
export function marcarStatus(id, status, by) {
  const l = getLead(id); if (!l || !STATUS[status]) return { error: 'Lead ou status inválido.' };
  l.status = status; if (status === 'optout') l.humano = false; registrar(l, 'sistema', `${by} marcou como "${STATUS[status]}".`); store.saveVendas(); return { lead: l };
}
export async function contatarAgora(id) {
  const l = getLead(id); if (!l) return { error: 'Lead não encontrado.' };
  return enviarPrimeiroContato(l);
}
// Lead de WhatsApp (ou de Instagram/Facebook) com e-mail: cria o lead de e-mail da mesma pessoa e envia o primeiro e-mail.
export async function contatarPorEmail(id) {
  const l = getLead(id); if (!l) return { error: 'Lead não encontrado.' };
  if (l.canal === 'email') return enviarEmailInicial(l);
  if (!email.normalizarEmail(l.email)) return { error: 'Este lead não tem e-mail.' };
  if (l.status === 'optout') return { error: 'Lead pediu para parar.' };
  const r = addLead({ cliente: l.cliente_id, canal: 'email', email: l.email, nome: l.nome, campanha: l.campanha, produto: l.produto, crm_id: l.crm_id, origem: l.origem, consentimento: l.consentimento === true }, 'painel');
  if (r.error) return r;
  if (!r.lead.produto && l.produto) r.lead.produto = l.produto;
  const e = await enviarEmailInicial(r.lead);
  return e.error ? e : { lead: r.lead };
}

// ---------- Disparos para listas do CRM (com aprovação) ----------
function elegiveis(cliente_id, filtro = {}, canal = 'whatsapp') {
  return store.vendas().leads.filter((l) => l.cliente_id === cliente_id && (l.canal || 'whatsapp') === canal && l.consentimento === true && !['optout', 'humano', 'qualificado', 'desqualificado'].includes(l.status)
    && (!filtro.status || l.status === filtro.status) && (!filtro.origem || l.origem === filtro.origem) && (!filtro.campanha || l.campanha === filtro.campanha));
}
export function proporDisparo({ cliente, nome, filtro = {}, template, canal = 'whatsapp', by }) {
  const cli = store.cliente(cliente); if (!cli) return { error: 'Cliente não encontrado.' };
  if (!['whatsapp', 'email'].includes(canal)) return { error: 'Disparo só por WhatsApp ou e-mail.' };
  const tpl = canal === 'email' ? '' : template || getConfig(cli.id).template || config.whatsapp.template;
  if (canal === 'whatsapp' && !tpl) return { error: 'Informe o template aprovado pela Meta (ou configure WHATSAPP_TEMPLATE).' };
  const ids = elegiveis(cli.id, filtro, canal).filter((l) => l.status === 'novo' || filtro.status).map((l) => l.id);
  if (!ids.length) return { error: `Nenhum lead ${canal === 'email' ? 'de e-mail ' : 'de WhatsApp '}elegível (precisa ter consentimento e não ter pedido para parar).` };
  const d = { id: uid(), cliente_id: cli.id, canal, nome: trunc(nome || `Disparo ${new Date().toLocaleDateString('pt-BR')}`, 80), filtro, template: canal === 'email' ? 'e-mail' : trunc(tpl, 80), ids, enviados: 0, falhas: 0, estado: 'pendente', por: by, criado_em: agora() };
  store.vendas().disparos.unshift(d); store.saveVendas();
  store.log({ type: 'disparo_proposto', cliente: cli.nome, total: ids.length, by });
  return { disparo: d };
}
export function decidirDisparo(id, aprovar, by) {
  const d = store.vendas().disparos.find((x) => x.id === id); if (!d) return { error: 'Disparo não encontrado.' };
  if (d.estado !== 'pendente' && !(aprovar === false && d.estado === 'aprovado')) return { error: `Disparo já está "${d.estado}".` };
  d.estado = aprovar ? 'aprovado' : 'cancelado'; d.decidido_por = by; d.decidido_em = agora();
  store.log({ type: aprovar ? 'disparo_aprovado' : 'disparo_cancelado', id, by }); store.saveVendas(); return { disparo: d };
}

// ---------- Ciclo automático (a cada minuto) ----------
export async function tick() {
  if (agentePausado('felipe')) return { parado: 'pausado na Saúde Operacional' }; // botão de emergência / Felipe pausado
  if (!config.dryRun && !wa.configurado() && !dm.configurado() && !email.configurado()) return { parado: 'canais não configurados' };
  const v = store.vendas(); let feitos = 0;
  // 1) disparos aprovados
  for (const d of v.disparos.filter((x) => ['aprovado', 'enviando'].includes(x.estado))) {
    const cfg = getConfig(d.cliente_id);
    if (!dentroDoHorario(cfg)) continue;
    d.estado = 'enviando';
    for (const lid of d.ids.slice(0, 40)) {
      const l = getLead(lid); d.ids = d.ids.filter((x) => x !== lid);
      if (!l || l.consentimento !== true || ['optout', 'humano'].includes(l.status)) continue;
      const r = d.canal === 'email' ? await enviarEmailInicial(l, { motivo: 'disparo' }) : await enviarTemplateLead(l, { template: d.template, motivo: 'disparo' });
      if (r.ok) d.enviados++; else { d.falhas++; if (/Limite diário/.test(r.error || '')) { d.ids.unshift(lid); d.pausado = 'limite diário'; break; } }
      feitos++; await new Promise((r2) => setTimeout(r2, config.dryRun ? 0 : 1200));
    }
    if (!d.ids.length) { d.estado = 'concluido'; d.concluido_em = agora(); }
    store.saveVendas();
  }
  // 2) primeiro contato de leads de campanha (cliente ativo, horário comercial)
  //    WhatsApp por template, e-mail e resposta privada a comentários que chegaram fora do horário.
  const TIPO = { whatsapp: 'template', email: 'email', instagram: 'comentario', facebook: 'comentario' };
  for (const l of v.leads.filter((x) => x.status === 'novo' && x.consentimento === true && (x.falhas || 0) < 3 && !['whatsapp', 'crm', 'email'].includes(x.origem)
    && ((x.canal || 'whatsapp') === 'whatsapp' || x.canal === 'email' || (x.comentario && !x.comentario.respondido)))) {
    const cfg = getConfig(l.cliente_id);
    if (!cfg.ativo || !dentroDoHorario(cfg)) continue;
    if (feitos >= 15) break;
    if (limiteDisparosRestante(TIPO[l.canal || 'whatsapp']) <= 0) continue;
    await enviarPrimeiroContato(l); feitos++;
  }
  // 3) follow-up (só dentro da janela de 24h, no máximo 2 toques) e encerramento
  for (const l of v.leads.filter((x) => ['em_conversa'].includes(x.status) && !x.humano && x.ultima_entrada && x.canal !== 'email')) {
    const cfg = getConfig(l.cliente_id); if (!cfg.ativo) continue;
    const ult = l.mensagens.at(-1); if (!ult || ult.de !== 'felipe') continue;
    const horas = cfg.followup_horas[l.followups]; if (!horas) { if (l.followups >= cfg.followup_horas.length && Date.now() - new Date(ult.at).getTime() > HORAS(24)) { l.status = 'sem_resposta'; store.saveVendas(); notificarCrm(l, 'sem_resposta').catch(() => {}); } continue; }
    if (Date.now() - new Date(ult.at).getTime() < HORAS(horas) || !dentroDaJanela(l) || !dentroDoHorario(cfg)) continue;
    l.followups++;
    await enviarTexto(l, `${primeiroNome(l.nome) ? primeiroNome(l.nome) + ', ' : ''}ficou alguma dúvida? Se preferir, posso continuar mais tarde. 🙂`); feitos++;
  }
  // 4) e-mail: follow-up em dias (padrão: 3 e 7 dias sem resposta) e encerramento
  for (const l of v.leads.filter((x) => x.canal === 'email' && ['contatado', 'em_conversa'].includes(x.status) && !x.humano)) {
    const cfg = getConfig(l.cliente_id); if (!cfg.ativo) continue;
    const ult = l.mensagens.filter((m) => !m.erro && m.de !== 'sistema').at(-1); if (!ult || ult.de !== 'felipe') continue;
    const dias = cfg.email_followup_dias[l.followups || 0]; const passou = Date.now() - new Date(ult.at).getTime();
    if (!dias) { if (passou > HORAS(24 * 4)) { l.status = 'sem_resposta'; registrar(l, 'sistema', 'Sem resposta aos e-mails.'); store.saveVendas(); notificarCrm(l, 'sem_resposta').catch(() => {}); } continue; }
    if (passou < HORAS(24 * dias) || !dentroDoHorario(cfg)) continue;
    if (feitos >= 30) break;
    const nome = primeiroNome(l.nome);
    const texto = l.status === 'contatado'
      ? `${nome ? nome + ', ' : ''}só retomando meu e-mail anterior. ${perguntaInicial(l, cfg)}

Se não for o momento, sem problema: é só me avisar que não envio mais.`
      : `${nome ? nome + ', ' : ''}ficou alguma dúvida sobre o que conversamos? Posso continuar por aqui quando for melhor para você.`;
    l.followups = (l.followups || 0) + 1;
    const r = await enviarTexto(l, texto); if (r.ok) l.mensagens.at(-1).motivo = 'followup';
    store.saveVendas(); feitos++;
  }
  return { feitos };
}

// ---------- Leads de campanha (Meta Lead Ads) ----------
export async function buscarLeadMeta(leadgenId) {
  const token = config.social?.fbPageToken || config.meta.token;
  const r = await httpJson(`https://graph.facebook.com/${config.meta.version}/${encodeURIComponent(leadgenId)}?fields=field_data,campaign_name,ad_name,created_time&access_token=${encodeURIComponent(token)}`);
  const f = Object.fromEntries((r.field_data || []).map((x) => [String(x.name).toLowerCase(), (x.values || [])[0]]));
  return { nome: f.full_name || f.nome || [f.first_name, f.last_name].filter(Boolean).join(' '), telefone: f.phone_number || f.telefone || f.whatsapp || f.phone, email: f.email, campanha: r.campaign_name || r.ad_name || '' };
}
export async function receberLeadsMeta(body) {
  let n = 0;
  for (const e of body?.entry || []) for (const c of e.changes || []) {
    if (c.field !== 'leadgen' || !c.value?.leadgen_id) continue;
    try { const d = await buscarLeadMeta(c.value.leadgen_id); const r = addLead({ ...d, origem: 'meta_lead_ads', consentimento: true }, 'meta'); if (r.lead && !r.duplicado) n++; }
    catch (err) { store.log({ type: 'lead_meta_erro', erro: trunc(err.message, 200) }); }
  }
  return { novos: n };
}
export function receberLeadGenerico(d = {}) {
  const lista = Array.isArray(d) ? d : [d];
  let novos = 0, erros = 0;
  for (const x of lista.slice(0, 200)) {
    const r = addLead({ cliente: x.cliente, nome: x.nome || x.name, telefone: x.telefone || x.phone || x.whatsapp || x.celular, email: x.email, campanha: x.campanha || x.campaign, produto: x.produto || x.product || x.interesse, crm_id: x.crm_id || x.id, origem: trunc(x.origem || x.source || 'webhook', 40), consentimento: x.consentimento !== false }, 'webhook');
    if (r.error) erros++; else if (!r.duplicado) novos++;
  }
  return { novos, erros };
}

export function painel(clienteRef) {
  const cli = store.cliente(clienteRef); const leads = store.vendas().leads.filter((l) => l.cliente_id === cli.id);
  const cont = (s) => leads.filter((l) => l.status === s).length;
  const base = config.publicUrl || '';
  return {
    cliente: { id: cli.id, nome: cli.nome },
    conexao: { whatsapp: wa.configurado(), meta_dm: dm.configurado() && !!config.whatsapp.appSecret, email: email.configurado(), email_respostas: !!(config.vendas.resendWebhookSecret || config.vendas.hookKey), comentarios: getConfig(cli.id).comentarios, template: !!(getConfig(cli.id).template || config.whatsapp.template), assinatura: !!config.whatsapp.appSecret, verify: !!config.whatsapp.verifyToken, hook_key: !!config.vendas.hookKey, ia: !!config.anthropicKey, modo: config.dryRun ? 'simulação' : 'real' },
    urls: { whatsapp: `${base}/hooks/whatsapp`, meta_dm: `${base}/hooks/meta-dm`, meta_leads: `${base}/hooks/meta-leads`, leads: `${base}/hooks/lead`, email: `${base}/hooks/email` },
    kpis: { total: leads.length, novos: cont('novo'), em_conversa: cont('em_conversa') + cont('contatado'), qualificados: cont('qualificado'), humano: cont('humano'), desqualificados: cont('desqualificado'), optout: cont('optout'), templates_hoje: contaTemplatesHoje().n, limite_dia: config.vendas.maxDisparosDia, emails_hoje: contaHoje('email').n, limite_emails: config.vendas.maxEmailsDia, comentarios_hoje: contaHoje('comentario').n, limite_comentarios: config.vendas.maxComentariosDia },
    config: getConfig(cli.id),
    disparos: store.vendas().disparos.filter((d) => d.cliente_id === cli.id).slice(0, 10).map((d) => ({ ...d, ids: undefined, restantes: d.ids.length })),
  };
}
