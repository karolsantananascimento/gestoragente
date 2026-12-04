import crypto from 'node:crypto';
import { lembrar } from './cerebro.js';
import { FORMATOS, formatoPorId, idDeLegado, tamanhosDe, especificacao, detectarFormato } from './formatos.js';
import { config } from './config.js';
import { store } from './store.js';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { adapters } from './platforms/social.js';
import { emailDoPedido } from './notificar.js';
import { agentePausado } from './fila.js';

const MAX_IMG = 4 * 1024 * 1024;
// Links de exportação (ex.: Canva) expiram. Guardamos uma cópia da imagem e servimos por um link nosso e estável.
async function cacheArt(url, origin) {
  if (origin && url.startsWith(origin + '/media/')) return { url };
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!/^image\/(png|jpe?g|webp)$/.test(type)) throw new Error(`não é uma imagem PNG/JPG (${type || 'tipo desconhecido'})`);
  let buf = Buffer.from(await r.arrayBuffer()); let outType = type;
  if (buf.length > 12 * 1024 * 1024) throw new Error('imagem maior que 12 MB');
  // O Instagram só aceita JPEG: converte PNG/WebP (e reduz o peso) antes de guardar.
  try { const sharp = (await import('sharp')).default; buf = await sharp(buf).flatten({ background: '#ffffff' }).jpeg({ quality: 92, mozjpeg: true }).toBuffer(); outType = 'image/jpeg'; } catch { /* sem conversão: segue com o original */ }
  if (buf.length > MAX_IMG) throw new Error('imagem maior que 4 MB depois de otimizar');
  const id = crypto.randomBytes(16).toString('hex');
  await store.setMedia(id, { type: outType, buf, at: new Date().toISOString() });
  return { url: `${origin}/media/${id}` };
}

export const CHANNELS = ['instagram', 'facebook', 'linkedin', 'tiktok', 'reddit', 'blog', 'youtube', 'google_ads'];
export const STATUS = {
  em_arte: 'Em arte (Luiz)',
  em_video: 'Em vídeo (Vítor)',
  aguardando_aprovacao: 'Aguardando aprovação',
  ajustes: 'Ajustes pedidos',
  aprovado: 'Aprovado (sem agendamento)',
  agendado: 'Agendado',
  publicado: 'Publicado',
  erro: 'Erro',
  cancelado: 'Cancelado',
};
const EDITABLE = ['em_arte', 'em_video', 'ajustes', 'aguardando_aprovacao'];
// Peça de vídeo (Reels, TikTok, Shorts, YouTube) vai para o editor de vídeo; o resto (feed, carrossel, story, Display) vai para o designer.
export const ehVideo = (x) => FORMATOS[x?.formato_midia]?.midia === 'video' || ['reels', 'tiktok', 'shorts', 'youtube'].includes(String(x?.formato || '').toLowerCase());
const etapaDe = (x) => (ehVideo(x) ? 'em_video' : 'em_arte');
const now = () => new Date().toISOString();

// Datas sem fuso são interpretadas em America/Recife (UTC-3, sem horário de verão).
export function parseWhen(v) {
  if (!v) return null;
  let s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += 'T09:00';
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) s += '-03:00';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function hist(item, by, text) {
  (item.historico ||= []).push({ at: now(), by, text });
  item.historico = item.historico.slice(-50);
  item.updatedAt = now();
}

function cleanChannels(c) {
  const list = (Array.isArray(c) ? c : String(c || '').split(',')).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  const bad = list.filter((x) => !CHANNELS.includes(x));
  if (bad.length) return { error: `Canal inválido: ${bad.join(', ')}. Use: ${CHANNELS.join(', ')}.` };
  if (!list.length) return { error: 'Informe ao menos um canal.' };
  return { list: [...new Set(list)] };
}

// Kit mínimo para o time produzir: sem identidade/tom/estilo definidos o Hugo e o Luiz não criam nada para o cliente.
export const kitCompleto = (m = {}) => !!((m.identidade || m.posicionamento) && m.tom_de_voz && (m.estilo_visual || m.regras_visuais) && (m.estilo_comunicacao || m.tom_de_voz));
export function getCliente(ref) {
  const c = store.cliente(ref);
  return c || null;
}

// Roteiro do carrossel: até 10 lâminas, cada uma com título e texto curto. Aceita lista de objetos, textos "Título | texto" ou um bloco com uma lâmina por linha.
export function cleanSlides(raw) {
  if (raw === undefined || raw === null || raw === '') return { list: [] };
  const arr = Array.isArray(raw) ? raw : String(raw).split(/\n+/);
  const list = arr.map((x) => {
    if (x && typeof x === 'object') return { titulo: String(x.titulo || '').trim().slice(0, 120), texto: String(x.texto || '').trim().slice(0, 600) };
    const [t, ...r] = String(x).replace(/^\s*(?:slide|lâmina|lamina)?\s*\d+\s*[:.)-]\s*/i, '').split('|');
    return { titulo: t.trim().slice(0, 120), texto: r.join('|').trim().slice(0, 600) };
  }).filter((x) => x.titulo || x.texto);
  if (list.length > 10) return { error: 'O Instagram aceita no máximo 10 lâminas por carrossel.' };
  return { list };
}

// Termos que TODA legenda do cliente precisa ter (ex.: o bairro da loja). Um por linha ou separados por ";" (vírgula faz parte do termo).
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ');
export const termosObrigatorios = (m = {}) => String(m.legenda_obrigatoria || '').split(/[;\n]+/).map((x) => x.trim()).filter((x) => x.length >= 2 && x.length <= 120);
export const termosFaltando = (legenda, m) => termosObrigatorios(m).filter((t) => !semAcento(legenda).includes(semAcento(t)));
// Acrescenta o que faltar numa linha própria, antes do bloco final de hashtags (se houver).
export function garantirTermos(legenda, m) {
  const falta = termosFaltando(legenda, m);
  if (!falta.length) return legenda;
  const linha = `📍 ${falta.join(' · ')}`;
  const ls = String(legenda).replace(/\s+$/, '').split('\n');
  let i = ls.length; while (i > 0 && /^\s*(#[\p{L}\p{N}_]+\s*)+$/u.test(ls[i - 1])) i--;
  if (i === ls.length) return `${ls.join('\n')}\n\n${linha}`;
  const antes = ls.slice(0, i).join('\n').replace(/\s+$/, ''); const tags = ls.slice(i).join('\n');
  return `${antes}\n\n${linha}\n\n${tags}`;
}

export function createItem(p, by) {
  const cliente = getCliente(p.cliente || p.cliente_id);
  if (!cliente) return { error: `Cliente não encontrado: "${p.cliente || p.cliente_id}". Clientes: ${store.clientes().map((c) => c.nome).join(', ')}.` };
  const titulo = String(p.titulo || '').trim();
  const bruta = String(p.legenda || '').trim();
  const legenda = bruta ? garantirTermos(bruta, cliente.marca) : '';
  const briefing = String(p.briefing_arte || '').trim();
  if (!titulo || !legenda || !briefing) return { error: 'Título, legenda e briefing da arte são obrigatórios.' };
  const ch = cleanChannels(p.canais);
  if (ch.error) return ch;
  let when = null;
  if (p.data_publicacao) {
    when = parseWhen(p.data_publicacao);
    if (!when) return { error: 'Data inválida. Use AAAA-MM-DD ou AAAA-MM-DDTHH:MM.' };
  }
  const sl = cleanSlides(p.slides);
  if (sl.error) return sl;
  let formato = String(p.formato || '').trim().toLowerCase();
  let fid = p.formato_midia ? String(p.formato_midia).trim() : '';
  if (fid && !formatoPorId(fid)) return { error: `Formato inválido: "${fid}". Use: ${Object.keys(FORMATOS).join(', ')}.` };
  if (fid) formato = FORMATOS[fid].legacy;
  else { if (!formato) formato = sl.list.length > 1 ? 'carrossel' : 'feed'; fid = idDeLegado(formato) || ''; }
  const video = ehVideo({ formato_midia: fid, formato });
  // Vídeo exige roteiro cena a cena; sem ele, o briefing serve de roteiro provisório.
  const roteiro = String(p.roteiro || '').trim().slice(0, 4000) || (video ? briefing : '');
  const item = {
    id: crypto.randomUUID().slice(0, 8),
    titulo, legenda, briefing_arte: briefing, roteiro,
    texto_arte: String(p.texto_arte || '').trim().slice(0, 400),
    slides: sl.list,
    cliente_id: cliente.id,
    marca: cliente.nome,
    formato: formato.slice(0, 40),
    formato_midia: fid, tamanhos: fid ? tamanhosDe(fid, p.tamanhos).map((t) => t.id) : [],
    objetivo: String(p.objetivo || '').slice(0, 300),
    canais: ch.list,
    data_publicacao: when ? when.toISOString() : null,
    arte_url: '', arte_nota: '',
    status: video ? 'em_video' : 'em_arte',
    canais_status: {},
    historico: [],
    createdBy: by, createdAt: now(), updatedAt: now(),
  };
  hist(item, by, video ? 'Pauta de vídeo criada (legenda + roteiro). Encaminhada ao editor de vídeo.' : 'Pauta criada (legenda + briefing). Encaminhada ao designer.');
  const repetidos = conteudosParecidos(cliente.id, `${titulo} ${legenda}`, { ignorar: item.id });
  store.addContent(item);
  store.log({ type: 'content_created', id: item.id, by });
  if (!repetidos.length) return { item };
  return { item, aviso: `Atenção: parece repetir peça(s) já feitas para ${cliente.nome}: ${repetidos.map((r) => `"${r.titulo}" (${Math.round(r.semelhanca * 100)}%)`).join('; ')}. Troque o ângulo, o gancho ou o recurso mostrado (veja a skill nao-repetir-conteudo).`, repetidos };
}

// Palavras de ligação não contam na comparação.
const VAZIAS = new Set('a o as os um uma uns umas de da do das dos e em no na nos nas por para pra pro com sem que se sua seu suas seus sua voce você nao não mais menos como ja já ou ao aos é ser ter tem isso esse essa este esta the and'.split(' '));
const palavras = (t) => new Set(String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/#[\w]+/g, ' ').match(/[a-z0-9]{3,}/g)?.filter((w) => !VAZIAS.has(w)) || []);

// Peças do mesmo cliente (não canceladas) cujo título + legenda se parecem com o texto dado (Jaccard nas palavras).
export function conteudosParecidos(clienteId, texto, { limite = 0.45, ignorar } = {}) {
  const alvo = palavras(texto); if (alvo.size < 4) return [];
  const out = [];
  for (const c of store.content()) {
    if (c.cliente_id !== clienteId || c.id === ignorar || c.status === 'cancelado') continue;
    const p = palavras(`${c.titulo} ${c.legenda}`); if (!p.size) continue;
    let inter = 0; for (const w of alvo) if (p.has(w)) inter++;
    const sem = inter / (alvo.size + p.size - inter);
    if (sem >= limite) out.push({ id: c.id, titulo: c.titulo, status: c.status, semelhanca: Number(sem.toFixed(2)) });
  }
  return out.sort((a, b) => b.semelhanca - a.semelhanca).slice(0, 3);
}

export const listItems = (status, cliente) => {
  const id = cliente ? getCliente(cliente)?.id : null;
  return store.content().filter((c) => (!status || c.status === status) && (!id || c.cliente_id === id));
};

export function editItem(id, patch, by) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (!EDITABLE.includes(it.status)) return { error: `Não dá para editar um conteúdo "${STATUS[it.status]}".` };
  for (const k of ['titulo', 'legenda', 'briefing_arte', 'texto_arte', 'formato', 'objetivo']) if (patch[k] !== undefined) it[k] = String(patch[k]).trim();
  for (const k of ['roteiro', 'plano_video']) if (patch[k] !== undefined) it[k] = String(patch[k]).trim().slice(0, 4000);
  if (patch.formato_midia !== undefined) {
    const f = formatoPorId(patch.formato_midia); if (patch.formato_midia && !f) return { error: `Formato inválido: "${patch.formato_midia}".` };
    it.formato_midia = f ? f.id : ''; if (f) it.formato = f.legacy; it.tamanhos = f ? tamanhosDe(f, patch.tamanhos).map((t) => t.id) : [];
  } else if (patch.tamanhos !== undefined && it.formato_midia) it.tamanhos = tamanhosDe(it.formato_midia, patch.tamanhos).map((t) => t.id);
  if (patch.slides !== undefined) { const sl = cleanSlides(patch.slides); if (sl.error) return sl; it.slides = sl.list; if (sl.list.length > 1 && !patch.formato) it.formato = 'carrossel'; }
  if (it.rascunho_auto && (patch.legenda !== undefined || patch.briefing_arte !== undefined)) it.rascunho_auto = false; // alguém revisou o texto
  if (patch.canais !== undefined) { const ch = cleanChannels(patch.canais); if (ch.error) return ch; it.canais = ch.list; }
  if (patch.data_publicacao !== undefined) {
    if (!patch.data_publicacao) it.data_publicacao = null;
    else { const w = parseWhen(patch.data_publicacao); if (!w) return { error: 'Data inválida.' }; it.data_publicacao = w.toISOString(); }
  }
  if (patch.arte_url !== undefined) {
    const u = String(patch.arte_url).trim();
    if (u && !/^https:\/\//i.test(u)) return { error: 'O link da arte precisa começar com https:// (e ser público para as redes conseguirem baixar).' };
    it.arte_url = u;
  }
  if (patch.canva_url !== undefined) { const c = cleanCanvaUrl(patch.canva_url); if (c.error) return c; it.canva_url = c.url; }
  // Mudou de feed para vídeo (ou o contrário) antes da entrega: o card troca de fila (designer ↔ editor de vídeo).
  if (['em_arte', 'em_video'].includes(it.status) && it.status !== etapaDe(it)) { it.status = etapaDe(it); if (it.status === 'em_video' && !it.roteiro) it.roteiro = it.briefing_arte; }
  hist(it, by, 'Conteúdo editado.');
  store.saveContent();
  return { item: it };
}

// Legenda editada à mão: vale também para o que já foi aprovado (ou deu erro), enquanto não foi agendado na rede.
const LEGENDA_FECHADA = ['agendado', 'publicado', 'cancelado'];
export function editarLegenda(id, legenda, by) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (LEGENDA_FECHADA.includes(it.status)) return { error: `Não dá para editar a legenda de um conteúdo "${STATUS[it.status]}".${it.status === 'agendado' ? ' Ele já está agendado na rede: edite lá.' : ''}` };
  const txt = String(legenda ?? '').trim();
  if (!txt) return { error: 'A legenda não pode ficar vazia.' };
  if (txt.length > 2200) return { error: 'A legenda passou de 2.200 caracteres (limite do Instagram).' };
  it.legenda = txt; it.rascunho_auto = false; it.updatedAt = now();
  hist(it, by, 'Legenda editada manualmente.');
  store.saveContent();
  return { item: it };
}

// Redistribui as datas: 1 post por dia, a partir de amanhã (horário de Recife), por cliente.
// Mantém o horário de cada post (12:00 quando não há). Agendados na rede não mudam e ocupam o dia deles.
export function redistribuirDatas({ cliente } = {}, by = 'sistema') {
  const R = 3 * 3600e3;
  const ymd = (t) => new Date(t - R).toISOString().slice(0, 10);
  const amanha = (() => { const d = new Date(`${ymd(Date.now())}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d; })();
  const cl = cliente ? getCliente(cliente) : null;
  if (cliente && !cl) return { error: 'Cliente não encontrado.' };
  const porCliente = new Map();
  for (const c of store.content()) {
    if (cl && c.cliente_id !== cl.id) continue;
    if (['publicado', 'cancelado'].includes(c.status)) continue;
    if (!porCliente.has(c.cliente_id)) porCliente.set(c.cliente_id, []);
    porCliente.get(c.cliente_id).push(c);
  }
  let movidos = 0; const resumo = [];
  for (const [cid, lista] of porCliente) {
    const fixos = new Set(lista.filter((c) => c.status === 'agendado' && c.data_publicacao).map((c) => ymd(Date.parse(c.data_publicacao))));
    const mover = lista.filter((c) => c.status !== 'agendado')
      .sort((a, b) => String(a.data_publicacao || '9').localeCompare(String(b.data_publicacao || '9')) || String(a.createdAt).localeCompare(String(b.createdAt)));
    const d = new Date(amanha);
    for (const c of mover) {
      while (fixos.has(d.toISOString().slice(0, 10))) d.setUTCDate(d.getUTCDate() + 1);
      const hora = c.data_publicacao ? new Date(Date.parse(c.data_publicacao) - R).toISOString().slice(11, 16) : '12:00';
      const novo = new Date(Date.parse(`${d.toISOString().slice(0, 10)}T${hora}:00Z`) + R).toISOString();
      if (novo !== c.data_publicacao) { hist(c, by, `Data ajustada: 1 post por dia (${d.toISOString().slice(0, 10)} ${hora}).`); c.data_publicacao = novo; movidos++; }
      d.setUTCDate(d.getUTCDate() + 1);
    }
    if (mover.length) resumo.push({ cliente: cid, posts: mover.length, de: ymd(Date.parse(mover[0].data_publicacao)), ate: ymd(Date.parse(mover.at(-1).data_publicacao)) });
  }
  if (movidos) store.saveContent();
  return { movidos, resumo };
}

// Luiz entrega a arte → sobe para aprovação humana.
// Link do design editável no Canva (só canva.com / canva.link por https). Vazio apaga.
export function cleanCanvaUrl(v) {
  const u = String(v ?? '').trim(); if (!u) return { url: '' };
  try { const x = new URL(u); if (x.protocol === 'https:' && /(^|\.)canva\.(com|link)$/i.test(x.hostname)) return { url: x.toString() }; } catch {}
  return { error: 'O link do Canva precisa ser https://www.canva.com/... (ou canva.link).' };
}
export async function submitArt(id, { arte_url, arte_urls, observacoes, canva_url }, by) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (!['em_arte', 'ajustes'].includes(it.status)) return { error: `Este conteúdo está "${STATUS[it.status]}"; só recebe arte quando está em arte ou com ajustes.` };
  const lista = (Array.isArray(arte_urls) ? arte_urls : String(arte_urls || '').split(/[\s,]+/)).map((x) => String(x).trim()).filter(Boolean);
  const u = String(arte_url || lista[0] || '').trim();
  if (!/^https:\/\//i.test(u)) return { error: 'Informe o link público (https://) da arte pronta.' };
  if (lista.length > 10 || lista.some((x) => !/^https:\/\//i.test(x))) return { error: 'Para carrossel, informe até 10 links https (um por slide).' };
  if (canva_url !== undefined) { const c = cleanCanvaUrl(canva_url); if (c.error) return c; it.canva_url = c.url; }
  it.arte_origem = u;
  it.arte_url = u;
  it.arte_aviso = '';
  const origin = config.publicUrl;
  if (origin) {
    try { it.arte_url = (await cacheArt(u, origin)).url; }
    catch (e) { it.arte_aviso = `Não consegui guardar uma cópia da imagem (${e.message}). Se o link expirar, as redes não conseguirão baixá-la.`; }
  }
  it.arte_urls = [];
  if (lista.length > 1) {
    for (const x of lista) { try { it.arte_urls.push(origin ? (await cacheArt(x, origin)).url : x); } catch { it.arte_urls.push(x); } }
    it.arte_url = it.arte_urls[0];
  }
  const nImg = it.arte_urls.length || 1;
  const variantes = !!FORMATOS[it.formato_midia]?.variantes;
  if (variantes) { const esp = tamanhosDe(it.formato_midia, it.tamanhos); if (nImg !== esp.length) it.arte_aviso = ((it.arte_aviso ? it.arte_aviso + ' ' : '') + `O formato pede uma arte por tamanho (${esp.length}: ${esp.map((t) => t.id).join(', ')}) e foram registradas ${nImg}.`).trim(); }
  else if (/carrossel/i.test(it.formato || '') && nImg < 2) it.arte_aviso = ((it.arte_aviso ? it.arte_aviso + ' ' : '') + 'Este conteúdo é um carrossel, mas só uma imagem foi registrada: será publicado como post de feed. Envie todas as lâminas para publicar o carrossel.').trim();
  else if (nImg > 1 && it.slides?.length && it.slides.length !== nImg) it.arte_aviso = ((it.arte_aviso ? it.arte_aviso + ' ' : '') + `O roteiro tem ${it.slides.length} lâminas e foram registradas ${nImg} imagens. Confira a ordem e a quantidade.`).trim();
  if (nImg > 1 && it.formato !== 'carrossel' && !variantes && !['reels', 'tiktok', 'shorts', 'youtube'].includes(it.formato)) it.formato = 'carrossel';
  it.arte_nota = String(observacoes || '').slice(0, 500);
  it.status = 'aguardando_aprovacao';
  hist(it, by, 'Arte entregue. Aguardando aprovação humana.');
  store.saveContent();
  store.log({ type: 'content_art', id, by });
  return { item: it };
}

// Vídeo editado no OpenScreen (ou em qualquer editor): registra o arquivo/link e leva o card para aprovação humana.
export function submitVideo(id, { video_url, video_arquivo, capa_url, observacoes } = {}, by) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (!['em_video', 'em_arte', 'ajustes'].includes(it.status)) return { error: `Este conteúdo está "${STATUS[it.status]}"; só recebe vídeo quando está em vídeo, em arte ou com ajustes.` };
  const url = String(video_url || '').trim();
  const arquivo = String(video_arquivo || '').trim().slice(0, 200);
  if (!url && !arquivo) return { error: 'Informe o link (https://) do vídeo ou o nome do arquivo exportado.' };
  const proprio = config.publicUrl && url.startsWith(`${config.publicUrl}/video/`); // vídeo guardado aqui mesmo (envio do arquivo)
  if (url && !proprio && !/^https:\/\/\S+$/i.test(url)) return { error: 'O link do vídeo precisa começar com https://.' };
  const capa = String(capa_url || '').trim();
  if (capa && !/^https:\/\/\S+$/i.test(capa) && !(config.publicUrl && capa.startsWith(`${config.publicUrl}/media/`))) return { error: 'O link da capa precisa começar com https://.' };
  it.video_url = url; it.video_arquivo = arquivo;
  if (capa) it.arte_url = capa;
  it.arte_nota = String(observacoes || '').slice(0, 500) || it.arte_nota || '';
  it.status = 'aguardando_aprovacao';
  hist(it, by, `Vídeo entregue${arquivo ? ` (${arquivo})` : ''}${url ? ' com link' : ''}. Aguardando aprovação humana.`);
  store.saveContent();
  store.log({ type: 'content_video', id, by });
  return { item: it };
}
export function requestChanges(id, nota, by) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (!['em_arte', 'em_video', 'ajustes', 'aguardando_aprovacao'].includes(it.status)) return { error: 'Só dá para pedir ajustes antes da aprovação.' };
  const texto = String(nota || '').trim();
  if (!texto) return { error: 'Descreva o que deve ser ajustado.' };
  it.feedback = ((it.status === 'ajustes' && it.feedback ? it.feedback + ' | ' : '') + texto).slice(0, 1000);
  it.status = 'ajustes';
  hist(it, by, `Ajustes pedidos: ${texto}`);
  store.saveContent();
  store.log({ type: 'content_changes', id, by });
  // vira memória do cliente no segundo cérebro: o time não repete o mesmo erro nas próximas peças
  lembrar({ cliente: it.cliente_id, titulo: `Ajuste pedido: ${it.titulo || ''}`.slice(0, 80), texto, tags: ['ajuste', it.formato_midia || it.formato].filter(Boolean) }, by || 'painel');
  return { item: it };
}

// APROVAÇÃO HUMANA. Só chamada por rota de administrador; não existe ferramenta de IA que aprove.
export async function approveItem(id, by, opts = {}) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (it.arquivado) return { error: 'Este conteúdo está arquivado. Restaure antes de aprovar.' };
  if (it.status !== 'aguardando_aprovacao') return { error: `Este conteúdo está "${STATUS[it.status]}", não aguarda aprovação.` };
  if (!it.arte_url && !it.video_url) return { error: ehVideo(it) ? 'Sem vídeo registrado (o editor precisa entregar o link https do vídeo).' : 'Sem arte registrada.' };
  // Carrossel com uma imagem só sai no Instagram como post único (e, se a IA desenhou as lâminas juntas, como um mosaico).
  if (!ehVideo(it) && (it.formato_midia === 'ig_carrossel' || /carrossel/i.test(it.formato || '')) && (it.arte_urls || []).length < 2) return { error: 'Este carrossel tem uma imagem só: ele sairia como post único (ou como um mosaico das lâminas). Envie uma imagem por lâmina, ou peça ao time para refazer a arte, antes de aprovar.' };
  const agora = opts.modo === 'agora';
  if (opts.modo && !['agora', 'agendar'].includes(opts.modo)) return { error: 'Modo inválido. Use "agendar" ou "agora".' };
  if (!agora && !it.data_publicacao) return { error: 'Defina a data de publicação antes de aprovar (ou escolha publicar agora).' };
  // Checa antes de marcar como aprovado: senão o post ficaria aprovado sem agendamento.
  if (!agora && Date.parse(it.data_publicacao) < Date.now() - 60e3) return { error: 'A data deste post já passou. Edite a data ou escolha publicar agora.' };
  if (opts.canais !== undefined) {
    const ch = cleanChannels(opts.canais);
    if (ch.error) return ch;
    it.canais = ch.list;
    for (const k of Object.keys(it.canais_status || {})) if (!ch.list.includes(k)) delete it.canais_status[k];
  }
  if (agora) it.data_publicacao = now();
  it.status = 'aprovado';
  it.approvedBy = by; it.approvedAt = now();
  hist(it, by, `Aprovado por humano para: ${it.canais.join(', ')} (${agora ? 'publicar agora' : 'agendar'}).`);
  store.saveContent();
  store.log({ type: 'content_approved', id, by, canais: it.canais, modo: agora ? 'agora' : 'agendar' });
  return scheduleItem(id, 'mariana', { agora });
}

export function cancelItem(id, by) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (['publicado', 'cancelado'].includes(it.status)) return { error: `Já está "${STATUS[it.status]}".` };
  it.status = 'cancelado';
  hist(it, by, 'Cancelado. (Posts já agendados dentro da rede precisam ser removidos lá.)');
  store.saveContent();
  store.log({ type: 'content_cancelled', id, by });
  return { item: it };
}

// Arquivados: o post sai do quadro e NUNCA vai para as redes enquanto estiver arquivado.
// Fica no banco (não some), para a importação das pautas não recriá-lo e para poder ser restaurado.
// Se estava aprovado/agendado, o agendamento é desfeito: na restauração ele volta para aprovação.
export async function arquivarItem(id, by) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (it.arquivado) return { item: it };
  const avisos = [];
  if (['aprovado', 'agendado', 'erro'].includes(it.status)) {
    for (const [canal, cs] of Object.entries(it.canais_status || {})) {
      if (cs?.status !== 'agendado' || !cs.externalId || config.dryRun) continue;
      if (!adapters[canal]?.desagendar) { avisos.push(`${canal}: agendado dentro da rede, remova lá`); continue; }
      try { await adapters[canal].desagendar(it, cs.externalId); }
      catch (e) { avisos.push(`${canal}: ${String(e.message).slice(0, 160)}`); }
    }
    // mantém só o que já foi publicado (para nunca publicar em dobro se for reaprovado)
    it.canais_status = Object.fromEntries(Object.entries(it.canais_status || {}).filter(([, v]) => v?.status === 'publicado'));
    it.approvedAt = null; it.approvedBy = null;
    it.status = it.arte_url || it.video_url ? 'aguardando_aprovacao' : etapaDe(it);
  }
  it.arquivado = true; it.arquivado_em = now(); it.arquivado_por = by;
  it.arquivo_aviso = avisos.length ? `Não consegui remover o agendamento na rede (${avisos.join('; ')}). Remova o post agendado diretamente lá.` : '';
  hist(it, by, 'Arquivado.' + (avisos.length ? ' ' + it.arquivo_aviso : ''));
  store.saveContent();
  store.log({ type: 'content_archived', id, by, avisos });
  return { item: it, avisos };
}
export function restaurarItem(id, by) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (!it.arquivado) return { item: it };
  it.arquivado = false; delete it.arquivado_em; delete it.arquivado_por; delete it.arquivo_aviso;
  hist(it, by, 'Restaurado dos arquivados.');
  store.saveContent();
  store.log({ type: 'content_restored', id, by });
  return { item: it };
}
// Arquiva em lote os posts de um cliente, deixando de fora os ids indicados.
export async function arquivarDoCliente(clienteRef, { manter = [] } = {}, by) {
  const cl = getCliente(clienteRef);
  if (!cl) return { error: 'Cliente não encontrado.' };
  const fica = new Set(manter);
  const alvo = store.content().filter((c) => c.cliente_id === cl.id && !c.arquivado && c.status !== 'cancelado' && !fica.has(c.id));
  const avisos = [];
  for (const c of alvo) { const r = await arquivarItem(c.id, by); if (r.avisos?.length) avisos.push({ id: c.id, titulo: c.titulo, avisos: r.avisos }); }
  return { arquivados: alvo.length, mantidos: [...fica], avisos };
}
// Pautas de um cliente criadas a partir de pedidos feitos hoje (horário de Recife).
export function pautasPedidasHoje(clienteRef, diaYmd) {
  const cl = getCliente(clienteRef); if (!cl) return [];
  const hoje = diaYmd || new Date(Date.now() - RECIFE).toISOString().slice(0, 10);
  const dia = (iso) => (iso ? new Date(Date.parse(iso) - RECIFE).toISOString().slice(0, 10) : '');
  return store.pedidos().filter((p) => p.cliente_id === cl.id && p.item_id && dia(p.em) === hoje).map((p) => p.item_id);
}

// Exclusão definitiva (só administradoras, pela tela). Nunca apaga o que já foi aprovado, agendado ou publicado:
// isso pode estar nas redes e precisa ser tratado lá. Para esses, use "Cancelar".
const NAO_EXCLUI = ['aprovado', 'agendado', 'publicado'];

export function deleteItem(id, by) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (NAO_EXCLUI.includes(it.status)) return { error: `Não dá para excluir um conteúdo "${STATUS[it.status]}". Cancele-o primeiro e remova o post na rede, se já estiver agendado.` };
  store.removeContent([id]);
  store.log({ type: 'content_deleted', id, titulo: it.titulo, by });
  return { ok: true, removidos: 1 };
}

// Limpeza em lote: exclui as pautas de UM cliente criadas antes de `antes` (ISO), exceto as aprovadas/agendadas/publicadas.
export function deleteItemsAntes({ cliente, antes }, by) {
  const cl = getCliente(cliente);
  if (!cl) return { error: 'Cliente não encontrado.' };
  const limite = Date.parse(antes);
  if (!Number.isFinite(limite)) return { error: 'Data de corte inválida.' };
  if (limite > Date.now() + 36e5) return { error: 'A data de corte não pode estar no futuro.' };
  const ids = store.content().filter((c) => c.cliente_id === cl.id && !NAO_EXCLUI.includes(c.status) && Date.parse(c.createdAt) < limite).map((c) => c.id);
  if (!ids.length) return { ok: true, removidos: 0 };
  store.removeContent(ids);
  store.log({ type: 'content_deleted_lote', cliente: cl.id, antes, total: ids.length, by });
  return { ok: true, removidos: ids.length };
}

// Mariana: só agenda o que foi aprovado por humano.
export async function scheduleItem(id, by = 'mariana', opts = {}) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (it.arquivado) return { error: 'Este conteúdo está arquivado: não é publicado. Restaure e aprove de novo.' };
  if (!['aprovado', 'agendado', 'erro'].includes(it.status) || !it.approvedAt) {
    return { error: 'Mariana só agenda conteúdo aprovado por um humano.' };
  }
  // Nova data escolhida pela administradora (post aprovado cuja data passou ou mudou de planos).
  if (opts.data) {
    const d = parseWhen(opts.data);
    if (!d) return { error: 'Data inválida.' };
    if (d.getTime() < Date.now() + 60e3) return { error: 'A nova data precisa ser no futuro.' };
    it.data_publicacao = d.toISOString();
    for (const [k, v] of Object.entries(it.canais_status || {})) if (['sem_integracao', 'data_passou', 'erro', 'simulado', 'incerto'].includes(v?.status)) delete it.canais_status[k];
  }
  // Nunca publica de surpresa: com a data vencida, só sai com "Publicar agora" ou com uma nova data.
  if (!opts.agora && it.data_publicacao && Date.parse(it.data_publicacao) < Date.now() - 60e3 && it.canais.some((c) => !['agendado', 'na_fila', 'publicado'].includes(it.canais_status?.[c]?.status))) {
    return { error: 'A data deste post já passou. Use "Publicar agora" ou escolha uma nova data.' };
  }
  if (opts.agora) for (const [k, v] of Object.entries(it.canais_status || {})) if (['sem_integracao', 'data_passou', 'erro', 'simulado', 'incerto'].includes(v?.status)) delete it.canais_status[k];
  const when = new Date(it.data_publicacao);
  it.canais_status ||= {};
  for (const canal of it.canais) {
    const cur = it.canais_status[canal]?.status;
    if (['agendado', 'na_fila', 'publicado', 'publicando'].includes(cur)) continue;
    const ad = adapters[canal];
    if (!ad?.configured(it)) {
      it.canais_status[canal] = { status: 'sem_integracao', detalhe: ad?.nota || `${ad?.nome || canal} não está conectado. Publique manualmente.` };
      continue;
    }
    if (config.dryRun) { it.canais_status[canal] = { status: 'simulado', detalhe: 'Modo simulação: nada foi enviado à rede.' }; continue; }
    try {
      if (opts.agora) {
        if (!ad.publicar) throw new Error(`${ad.nome} não publica direto.`);
        it.canais_status[canal] = await publicarCanal(it, canal, { agora: true });
        store.log({ type: 'content_published', id, canal, status: it.canais_status[canal].status });
        continue;
      }
      const r = await ad.agendar(it, when);
      it.canais_status[canal] = r.modo === 'fila'
        ? { status: 'na_fila', detalhe: 'Será publicado automaticamente na data marcada.' }
        : { status: 'agendado', detalhe: 'Agendado dentro da rede.', externalId: r.id };
    } catch (e) {
      it.canais_status[canal] = { status: 'erro', detalhe: e.message };
    }
  }
  settle(it);
  hist(it, by, `Agendamento: ${it.canais.map((c) => `${c}=${it.canais_status[c].status}`).join(', ')}`);
  store.saveContent();
  store.log({ type: 'content_scheduled', id, by, canais: it.canais_status });
  return { item: it };
}

// Recalcula o status geral a partir dos canais.
function settle(it) {
  const st = it.canais.map((c) => it.canais_status?.[c]?.status);
  const active = (s) => ['agendado', 'na_fila', 'publicando'].includes(s);
  if (st.some(active)) it.status = 'agendado';
  else if (st.includes('publicado') && !st.includes('erro') && !st.includes('incerto')) it.status = 'publicado';
  else if (st.includes('erro') || st.includes('incerto')) it.status = 'erro';
  else it.status = 'aprovado'; // nada agendado: sem integração/simulação
}

export function cronograma(cliente) {
  const id = cliente ? getCliente(cliente)?.id : null;
  return store.content().filter((c) => (!id || c.cliente_id === id) && !c.arquivado)
    .filter((c) => ['aprovado', 'agendado', 'erro', 'aguardando_aprovacao'].includes(c.status))
    .sort((a, b) => String(a.data_publicacao).localeCompare(String(b.data_publicacao)));
}

// Posts aprovados quando a rede ainda não estava conectada ficavam "sem integração" para sempre.
// Quando a conta do cliente passa a estar conectada: data futura → reagenda sozinho; data vencida → avisa (nunca publica de surpresa).
export async function reagendarConectados(clienteId) {
  const t = Date.now(); const feitos = [];
  for (const it of store.content()) {
    if (it.arquivado || it.status !== 'aprovado' || !it.approvedAt || (clienteId && it.cliente_id !== clienteId)) continue;
    const pend = it.canais.filter((c) => it.canais_status?.[c]?.status === 'sem_integracao' && adapters[c]?.configured(it));
    if (!pend.length) continue;
    if (it.data_publicacao && Date.parse(it.data_publicacao) > t + 2 * 60e3) {
      for (const c of pend) delete it.canais_status[c];
      hist(it, 'mariana', `Conta conectada: reagendando ${pend.join(', ')}.`);
      await scheduleItem(it.id, 'mariana');
      feitos.push({ id: it.id, canais: pend, acao: 'reagendado' });
    } else {
      for (const c of pend) it.canais_status[c] = { status: 'data_passou', detalhe: 'Conta conectada, mas a data deste post já passou. Use "Publicar agora" ou escolha uma nova data.' };
      hist(it, 'mariana', `Conta conectada para ${pend.join(', ')}, mas a data já passou: aguardando decisão.`);
      store.saveContent();
      feitos.push({ id: it.id, canais: pend, acao: 'data_passou' });
    }
  }
  if (feitos.length) store.log({ type: 'reagendar_conectados', cliente: clienteId || 'todos', itens: feitos });
  return feitos;
}

// Agendador: roda a cada minuto, publica o que está "na fila" e vencido; marca como publicados os agendados na rede.
// Uma rodada pode levar mais de 1 min (vídeo no Instagram espera até 2 min): sem a trava, a rodada seguinte
// pegaria o mesmo post ainda "na fila" e publicaria em dobro.
let tickRodando = false;
// --- Publicação idempotente ---
// Antes de chamar a rede, o canal é marcado "publicando" e isso é GRAVADO. Se o processo cair no meio, o tick seguinte
// encontra a marca velha e marca "incerto" (pede conferência), em vez de publicar de novo e duplicar o post.
// Falha transitória (rede, 5xx, limite de requisições) volta para a fila com backoff; token expirado vira erro claro.
const PUBLICANDO_MAX_MS = 15 * 60e3;
const publicandoAgora = new Set();
const ERRO_TRANSITORIO = /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|timeout|timed out|tempo esgotado|\b(429|500|502|503|504)\b|temporar|try again|rate.?limit|unavailable|is_transient/i;
const ERRO_TOKEN = /token.{0,40}(expir|invalid|inválid)|session has expired|OAuthException.{0,80}\b190\b|"code":\s*190|\b401\b|unauthorized/i;
const MAX_TENTATIVAS_PUBLICAR = 5;
export const classificarErroPublicacao = (msg) => (ERRO_TOKEN.test(msg) ? 'token' : ERRO_TRANSITORIO.test(msg) ? 'transitorio' : 'definitivo');
async function publicarCanal(it, canal, { agora = false, atraso = 0 } = {}) {
  const chave = `${it.id}:${canal}`;
  const cs = it.canais_status[canal] || {};
  const tentativas = (cs.tentativas || 0) + 1;
  if (publicandoAgora.has(chave)) return { ...cs };
  publicandoAgora.add(chave);
  it.canais_status[canal] = { status: 'publicando', detalhe: 'Enviando para a rede…', desde: now(), tentativas };
  store.saveContent();
  try {
    await store.flush();
    const r = await adapters[canal].publicar(it);
    const det = agora ? 'Publicado agora.' : atraso > 5 ? `Publicado com ${atraso} min de atraso.` : 'Publicado.';
    return { status: 'publicado', detalhe: det + (r?.nota ? ' ' + r.nota : ''), externalId: r?.id, publicado_em: now(), tentativas };
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 400);
    const tipo = classificarErroPublicacao(msg);
    if (tipo === 'token') return { status: 'erro', detalhe: `Token da integração expirado ou inválido: reconecte a conta. (${msg})`, token_expirado: true, tentativas };
    if (tipo === 'transitorio' && !agora && tentativas < MAX_TENTATIVAS_PUBLICAR) {
      const prox = new Date(Date.now() + Math.min(60, 2 ** tentativas) * 60e3).toISOString();
      return { status: 'na_fila', detalhe: `Falha temporária da rede (${msg}). Nova tentativa automática ${tentativas + 1}/${MAX_TENTATIVAS_PUBLICAR}.`, proxima_tentativa: prox, tentativas };
    }
    return { status: 'erro', detalhe: msg, tentativas };
  } finally { publicandoAgora.delete(chave); }
}
export async function tick() {
  if (tickRodando) return { status: 'ja_rodando' };
  tickRodando = true;
  try { return await tickUmaVez(); } finally { tickRodando = false; }
}
async function tickUmaVez() {
  // Pausa de emergência (ou a Mariana pausada) segura as publicações: nada é perdido, sai quando retomar.
  if (agentePausado('mariana')) return { status: 'pausado' };
  try { await reagendarConectados(); } catch (e) { store.log({ type: 'reagendar_conectados_erro', erro: String(e.message).slice(0, 200) }); }
  const t = Date.now();
  for (const it of store.content()) {
    if (it.arquivado || it.status !== 'agendado' || !it.data_publicacao || Date.parse(it.data_publicacao) > t) continue;
    for (const canal of it.canais) {
      const cs = it.canais_status?.[canal];
      if (cs?.status === 'publicando' && !publicandoAgora.has(`${it.id}:${canal}`) && t - Date.parse(cs.desde || 0) > PUBLICANDO_MAX_MS) {
        // o processo caiu no meio da chamada à rede: não sabemos se publicou. Repetir às cegas poderia duplicar o post.
        it.canais_status[canal] = { status: 'incerto', detalhe: 'Resultado incerto: o servidor reiniciou durante a publicação. Confira na rede; se não saiu, use "Publicar agora".', desde: cs.desde, tentativas: cs.tentativas };
        store.log({ type: 'content_publicacao_incerta', id: it.id, canal });
      } else if (cs?.status === 'na_fila' && !(cs.proxima_tentativa && Date.parse(cs.proxima_tentativa) > t)) {
        const atraso = Math.round((t - Date.parse(it.data_publicacao)) / 60000);
        it.canais_status[canal] = await publicarCanal(it, canal, { atraso });
        store.log({ type: 'content_published', id: it.id, canal, status: it.canais_status[canal].status });
      } else if (cs?.status === 'agendado') {
        it.canais_status[canal] = { ...cs, status: 'publicado', detalhe: 'Horário passou; a rede publica sozinha.' };
      }
    }
    settle(it);
    hist(it, 'mariana', `Publicação: ${it.status}`);
    store.saveContent();
  }
}

// --- Planejamento semanal (meta de posts por semana) ---
const RECIFE = 3 * 3600e3;
// Segunda-feira (AAAA-MM-DD) da semana de uma data, no horário de Recife.
export function weekStart(d) {
  const t = new Date(d.getTime() - RECIFE);
  const dow = (t.getUTCDay() + 6) % 7; // segunda = 0
  t.setUTCDate(t.getUTCDate() - dow);
  return t.toISOString().slice(0, 10);
}
const addDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// Dias da semana sugeridos conforme a meta do cliente (0 = segunda). 7 posts = todos os dias.
const DIAS = { 1: [2], 2: [1, 3], 3: [0, 2, 4], 4: [0, 1, 3, 4], 5: [0, 1, 2, 3, 4], 6: [0, 1, 2, 3, 4, 5], 7: [0, 1, 2, 3, 4, 5, 6] };

export function planoSemanas(n = 3, clienteRef) {
  const cl = getCliente(clienteRef);
  const meta = cl?.meta_semanal || 3;
  const slots = DIAS[Math.min(Math.max(meta, 1), 7)] || DIAS[7];
  const start = weekStart(new Date());
  const weeks = [];
  for (let i = 0; i < n; i++) {
    const ini = addDays(start, i * 7);
    const items = store.content().filter((c) => c.status !== 'cancelado' && !c.arquivado && c.cliente_id === cl?.id && c.data_publicacao && weekStart(new Date(c.data_publicacao)) === ini);
    const falta = Math.max(0, meta - items.length);
    const usados = new Set(items.map((c) => new Date(new Date(c.data_publicacao).getTime() - RECIFE).toISOString().slice(0, 10)));
    const livres = slots.map((d) => `${addDays(ini, d)}T11:00`)
      .filter((x) => !usados.has(x.slice(0, 10)) && parseWhen(x).getTime() > Date.now() + 3600e3);
    // Em semana já em andamento só dá para planejar nos horários que ainda não passaram.
    const sug = livres.slice(0, falta);
    weeks.push({ semana_de: ini, semana_ate: addDays(ini, 6), meta, planejados: items.length, faltam: sug.length, datas_sugeridas: sug });
  }
  return weeks;
}

// Pautas iniciais entregues junto com o código (src/seedContent.json). Entram uma única vez e só se a data ainda não passou.
export async function importSeeds() {
  let seeds = [];
  try { seeds = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./seedContent.json', import.meta.url)), 'utf8')); } catch { return 0; }
  let n = 0;
  for (const sd of seeds) {
    if (store.seeded().includes(sd.seed_id)) continue;
    const when = parseWhen(sd.data_publicacao);
    if (!when || when.getTime() < Date.now()) continue;
    const r = createItem(sd, 'hugo');
    if (r.item) { r.item.seed_id = sd.seed_id; store.saveContent(); store.markSeeded(sd.seed_id); n++; }
  }
  // Artes entregues junto com o código: entram em pautas ainda não aprovadas e vão para aprovação humana.
  for (const sd of seeds) {
    if (!sd.arte_url) continue;
    const it = store.content().find((c) => c.seed_id === sd.seed_id || (!c.seed_id && c.titulo === sd.titulo));
    if (!it || !['em_arte', 'ajustes', 'aguardando_aprovacao'].includes(it.status) || it.arte_origem === sd.arte_url) continue;
    const origin = config.publicUrl;
    it.seed_id = sd.seed_id;
    it.arte_origem = sd.arte_url;
    it.arte_aviso = '';
    if (sd.arte_url.startsWith('/')) it.arte_url = `${origin}${sd.arte_url}`;
    else {
      it.arte_url = sd.arte_url;
      if (origin) {
        try { it.arte_url = (await cacheArt(sd.arte_url, origin)).url; }
        catch (e) { it.arte_aviso = `Não consegui guardar uma cópia da imagem (${e.message}). Se o link expirar, use "Registrar arte" com o PNG exportado.`; }
      }
    }
    it.arte_nota = sd.arte_nota || 'Arte entregue pelo Luiz no padrão do kit Disco.';
    it.status = 'aguardando_aprovacao';
    hist(it, 'luiz', 'Arte entregue. Aguardando aprovação humana.');
    store.saveContent(); n++;
  }
  return n;
}

// --- Pedidos feitos no painel (a usuária comanda o time sem abrir o Claude) ---
export function createRequest(p, by) {
  const cliente = getCliente(p.cliente || p.cliente_id);
  if (!cliente) return { error: 'Cliente não encontrado.' };
  const texto = String(p.texto || '').trim();
  if (texto.length < 8) return { error: 'Descreva o pedido (o que o post deve dizer, tema, objetivo).' };
  const ch = p.canais && p.canais.length ? cleanChannels(p.canais) : { list: ['instagram'] };
  if (ch.error) return ch;
  let data = '';
  if (p.data_publicacao) { if (!parseWhen(p.data_publicacao)) return { error: 'Data inválida. Use AAAA-MM-DD ou AAAA-MM-DDTHH:MM.' }; data = p.data_publicacao; }
  let fm = p.formato_midia ? String(p.formato_midia).trim() : ''; let inferido = false;
  if (fm && !formatoPorId(fm)) return { error: `Formato inválido: "${fm}". Use: ${Object.keys(FORMATOS).join(', ')}.` };
  if (!fm) { fm = detectarFormato(texto) || 'ig_feed'; inferido = true; }
  const r = { id: crypto.randomBytes(6).toString('hex'), tipo: 'pauta', formato_midia: fm, formato_inferido: inferido || undefined, tamanhos: tamanhosDe(fm, p.tamanhos).map((t) => t.id), cliente_id: cliente.id, texto: texto.slice(0, 12000), canais: ch.list, data_publicacao: data, status: 'aberto', por: by, em: now() };
  store.addPedido(r);
  store.log({ type: 'pedido_criado', id: r.id, by });
  // toda solicitação vai por e-mail, exatamente como foi enviada (a administradora leva para a produção do time)
  emailDoPedido(r, { cliente: cliente.nome, por: by, anexo: p.anexo_email || '' }).catch(() => {});
  return { pedido: r };
}
export const listRequests = (status, cliente) => {
  const id = cliente ? getCliente(cliente)?.id : null;
  return store.pedidos().filter((r) => (!status || r.status === status) && (!id || r.cliente_id === id));
};
// Um pedido pode pedir várias peças ("3 posts por semana", "5 posts"). Lê o número citado (1 a 12); sem número, 1.
export function pautasNoPedido(texto) {
  const s = String(texto || '').toLowerCase();
  const nums = { um: 1, uma: 1, dois: 2, duas: 2, 'três': 3, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10 };
  // "uma pauta de 3 posts": vale o maior número citado
  const ms = [...s.matchAll(/(\d{1,2}|um|uma|dois|duas|três|tres|quatro|cinco|seis|sete|oito|nove|dez)\s+(posts?|pautas?|peças?|pecas?|publicaç(?:ão|ões)|carross[eé]is|carrossel|artes?|stories|reels?|vídeos?|videos?)/g)];
  const n = Math.max(1, ...ms.map((m) => (/^\d+$/.test(m[1]) ? Number(m[1]) : nums[m[1]]) || 1));
  return Math.min(12, n);
}
// Formato que o pedido exige: o marcado no pedido ou o que o texto cita ("reels", "carrossel"…). Sem citação, nenhum.
export const formatoExigido = (p) => (p.formato_inferido ? detectarFormato(p.texto) : p.formato_midia) || '';
// Conferência (double check) de um pedido: as peças criadas seguem o que foi pedido? quantidade, formato e data.
export function conferirPedido(id) {
  const p = store.pedidos().find((x) => x.id === id);
  if (!p) return null;
  const ids = [...new Set([...(p.itens || []), ...(p.item_id ? [p.item_id] : [])])];
  const itens = listItems().filter((i) => ids.includes(i.id));
  const pedidas = pautasNoPedido(p.texto);
  const fmt = formatoExigido(p); const dia = String(p.data_publicacao || '').slice(0, 10);
  const formato_ok = !fmt || pedidas > 1 || itens.every((i) => i.formato_midia === fmt);
  const data_ok = !dia || pedidas > 1 || itens.every((i) => String(i.data_publicacao || '').slice(0, 10) === dia);
  const problemas = [];
  if (itens.length < pedidas) problemas.push(`${itens.length} de ${pedidas} peça(s) criadas`);
  if (!formato_ok) problemas.push('formato diferente do pedido');
  if (!data_ok) problemas.push('data diferente da pedida');
  return { ok: !problemas.length, pecas_pedidas: pedidas, pecas_criadas: itens.length, formato_ok, data_ok, problemas, em: now() };
}
export function closeRequest(id, itemId, by) {
  const r = store.pedidos().find((x) => x.id === id);
  if (!r) return { error: 'Pedido não encontrado.' };
  store.updatePedido(id, { status: 'atendido', item_id: itemId || null, atendido_por: by, atendido_em: now() });
  return { pedido: store.pedidos().find((x) => x.id === id) };
}
export function cancelRequest(id, by) {
  const r = store.pedidos().find((x) => x.id === id);
  if (!r) return { error: 'Pedido não encontrado.' };
  if (r.status !== 'aberto') return { error: 'Este pedido já foi atendido ou cancelado.' };
  store.updatePedido(id, { status: 'cancelado', atendido_por: by, atendido_em: now() });
  return { pedido: store.pedidos().find((x) => x.id === id) };
}

// Guarda uma imagem enviada pelo painel (data URL) como JPEG no nosso servidor e devolve o link público estável.
// temp=true: criativo de campanha. A imagem é apagada do servidor assim que o Meta a recebe (ou em 48 h se nunca for usada).
export async function guardarImagem(dataUrl, { temp = false } = {}) {
  const origin = config.publicUrl;
  if (!origin) return { error: 'PUBLIC_URL não está configurada: não há como guardar a imagem enviada.' };
  const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return { error: 'Envie uma imagem PNG, JPG ou WebP.' };
  let buf;
  try { const sharp = (await import('sharp')).default; buf = await sharp(Buffer.from(m[2], 'base64')).flatten({ background: '#ffffff' }).jpeg({ quality: 92, mozjpeg: true }).toBuffer(); }
  catch { return { error: 'Não consegui ler a imagem.' }; }
  if (buf.length > MAX_IMG) return { error: 'A imagem passa de 4 MB depois de otimizar. Reduza o tamanho.' };
  const id = crypto.randomBytes(16).toString('hex');
  await store.setMedia(id, { type: 'image/jpeg', buf, at: new Date().toISOString(), ...(temp ? { temp: true } : {}) });
  return { url: `${origin}/media/${id}` };
}

// Envio das lâminas direto do painel: imagens (data URL) viram JPEG, ficam no nosso servidor e seguem para aprovação como arte do carrossel.
export async function uploadSlides(id, files, observacoes, by) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (!['em_arte', 'ajustes'].includes(it.status)) return { error: `Este conteúdo está "${STATUS[it.status]}"; só recebe arte quando está em arte ou com ajustes.` };
  const origin = config.publicUrl;
  if (!origin) return { error: 'PUBLIC_URL não está configurada: não há como guardar as imagens enviadas.' };
  const arr = Array.isArray(files) ? files : [];
  if (!arr.length) return { error: 'Envie ao menos uma imagem.' };
  if (arr.length > 10) return { error: 'No máximo 10 imagens por carrossel.' };
  const sharp = (await import('sharp')).default;
  const urls = [];
  for (const [i, f] of arr.entries()) {
    const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(f || ''));
    if (!m) return { error: `A imagem ${i + 1} não é PNG, JPG ou WebP válida.` };
    let buf;
    try { buf = await sharp(Buffer.from(m[2], 'base64')).flatten({ background: '#ffffff' }).jpeg({ quality: 92, mozjpeg: true }).toBuffer(); }
    catch { return { error: `Não consegui ler a imagem ${i + 1}.` }; }
    if (buf.length > MAX_IMG) return { error: `A imagem ${i + 1} passa de 4 MB depois de otimizar. Reduza o tamanho.` };
    const mid = crypto.randomBytes(16).toString('hex');
    await store.setMedia(mid, { type: 'image/jpeg', buf, at: new Date().toISOString() });
    urls.push(`${origin}/media/${mid}`);
  }
  return submitArt(id, { arte_url: urls[0], arte_urls: urls, observacoes }, by);
}

// Artes entregues junto com o código (src/artes/*.json): ligam as imagens de public/ à pauta importada (item.origem) e levam para aprovação humana.
export function aplicarArtes(entradas) {
  let n = 0, mudou = false;
  const origin = config.publicUrl;
  const abs = (u) => (/^\//.test(u) ? `${origin}${u}` : u);
  for (const e of entradas || []) {
    const it = store.content().find((c) => c.origem === e.origem);
    const arqs = (e.arquivos || []).filter(Boolean);
    if (it && e.canva_url && it.canva_url !== e.canva_url) { const c = cleanCanvaUrl(e.canva_url); if (!c.error) { it.canva_url = c.url; mudou = true; } }
    if (!it || it.arquivado || !arqs.length || !['em_arte', 'ajustes'].includes(it.status) || it.arte_origem === arqs[0]) continue;
    it.arte_origem = arqs[0];
    it.arte_url = abs(arqs[0]);
    it.arte_urls = arqs.length > 1 ? arqs.map(abs) : [];
    it.arte_aviso = '';
    it.arte_nota = e.nota || 'Arte entregue pelo Luiz no padrão do kit.';
    if (arqs.length > 1 && !/carrossel/i.test(it.formato || '')) it.formato = 'carrossel';
    it.status = 'aguardando_aprovacao';
    hist(it, 'luiz', `Arte entregue${arqs.length > 1 ? ` (${arqs.length} lâminas)` : ''}. Aguardando aprovação humana.`);
    n++;
  }
  if (n || mudou) store.saveContent();
  return n;
}
