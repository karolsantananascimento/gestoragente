import { config, socialStatus } from '../config.js';
import { httpJson } from '../http.js';
import { store } from '../store.js';
import * as reddit from './reddit.js';
import * as linkedin from './linkedinPost.js';
import { chaveDe, usaChavesDoServidor } from '../chaves.js';

// Adaptadores das redes sociais usados pela Mariana. Cada um expõe:
//   configured(): bool
//   agendar(item, quando: Date): { modo: 'nativo'|'fila', id? }   (nativo = a rede agenda; fila = nosso agendador publica na hora)
//   publicar(item): { id }
// ATENÇÃO: ainda não testados contra contas reais. Teste primeiro com um post inocente.
const G = () => `https://graph.facebook.com/${config.meta.version}`;

// Contas por cliente. O cliente padrão (Disco) usa as variáveis de ambiente; os demais usam os IDs cadastrados na área do cliente
// e nunca herdam as contas da Disco (para não publicar post de um cliente no perfil de outro).
export function contasDe(clienteId) {
  const c = store.cliente(clienteId);
  const own = c?.contas || {};
  const padrao = !c || c.padrao;
  const srv = usaChavesDoServidor(c?.id); // cliente de projeto assinante não usa o token do servidor
  return {
    fbPageId: own.fb_page_id || (padrao ? config.social.fbPageId : ''),
    igUserId: own.ig_user_id || (padrao ? config.social.igUserId : ''),
    redditSub: own.reddit_subreddit || '',
    linkedinAuthor: own.linkedin_author || (padrao ? config.social.linkedinAuthor : ''),
    padrao,
    // Tokens: os do cliente (aba Chaves) têm prioridade; sem eles, o token do Usuário do Sistema do Render.
    metaToken: chaveDe(c?.id, 'meta_token') || (srv ? config.meta.token : ''),
    pageToken: chaveDe(c?.id, 'meta_page_token') || (padrao ? config.social.fbPageToken : ''),
    tokenProprio: !!chaveDe(c?.id, 'meta_token'),
  };
}
const tokCache = new Map();
// Token de Página cadastrado à mão: confere uma vez (cache de 1 h) se a Meta aceita. Inválido → ignora e usa o token principal,
// em vez de derrubar a publicação do Facebook e do Instagram.
const pageTokCheck = new Map();
async function pageTokenValido(contas) {
  if (!contas.pageToken) return '';
  const ck = contas.pageToken.slice(-12); const hit = pageTokCheck.get(ck);
  if (hit && hit.exp > Date.now()) return hit.ok ? contas.pageToken : '';
  let ok = true;
  try { await httpJson(`${G()}/me?fields=id&access_token=${encodeURIComponent(contas.pageToken)}`); }
  catch (e) { if (/190|OAuth|access token|parse/i.test(e.message)) ok = false; }
  pageTokCheck.set(ck, { ok, exp: Date.now() + 3600e3 });
  if (!ok) store.log({ type: 'token_pagina_invalido', page: contas.fbPageId });
  return ok ? contas.pageToken : '';
}
async function fbTokenFor(contas) {
  const pt = await pageTokenValido(contas);
  if (pt) return pt;
  if (!contas.metaToken) throw new Error('Sem token da Meta para este cliente: cadastre na aba Chaves (ou META_ACCESS_TOKEN no Render).');
  const ck = contas.fbPageId + ':' + contas.metaToken.slice(-8);
  const hit = tokCache.get(ck);
  if (hit && hit.exp > Date.now()) return hit.v;
  // Token de página derivado do token do usuário do sistema (que enxerga as páginas dos clientes).
  const r = await httpJson(`${G()}/${contas.fbPageId}?fields=access_token&access_token=${encodeURIComponent(contas.metaToken)}`);
  if (!r.access_token) throw new Error('Não foi possível obter o token da página (o usuário do sistema precisa ter acesso a ela).');
  tokCache.set(ck, { v: r.access_token, exp: Date.now() + 3600e3 });
  return r.access_token;
}
export function redesDe(clienteId) {
  const c = contasDe(clienteId); const base = socialStatus();
  const tok = !!(c.metaToken || c.pageToken);
  return {
    facebook: !!(c.fbPageId && (tok || (c.padrao && base.facebook))),
    instagram: !!(c.igUserId && tok),
    linkedin: !!(linkedin.autorValido(c.linkedinAuthor) && linkedin.conectado(clienteId)), tiktok: false,
    reddit: !!(c.redditSub && reddit.conectado()), blog: false, youtube: false, google_ads: false,
  };
}

// ---------- mídia e erros ----------
const VIDEO = /\.(mp4|mov)(\?|$)/i;
const midia = (item) => {
  // Vídeo entregue pelo editor: publica o vídeo; a capa registrada (imagem https) vira a capa do Reels no Instagram.
  if (item.video_url) { const capa = item.arte_url && item.arte_url !== item.video_url && /^https:\/\//i.test(item.arte_url) && !VIDEO.test(item.arte_url) ? item.arte_url : ''; return { urls: [item.video_url], video: true, carrossel: false, capa }; }
  const urls = (item.arte_urls?.length ? item.arte_urls : [item.arte_url]).filter(Boolean);
  return { urls, video: urls.length === 1 && VIDEO.test(urls[0]), carrossel: urls.length > 1 };
};
const DICAS = [
  [/\b190\b|access token|session has expired|invalid oauth/i, 'O token do Meta expirou ou é inválido. Gere um novo token do usuário do sistema e atualize META_ACCESS_TOKEN no Render.'],
  [/\(#?(10|200|283)\)|permission|permissão|not authorized/i, 'Faltam permissões. O token precisa de pages_manage_posts, pages_read_engagement, instagram_basic e instagram_content_publish, e o usuário do sistema precisa ter a página e a conta do Instagram atribuídas com controle total.'],
  [/9004|2207052|media.*(download|fetch)|could not be fetched/i, 'A rede não conseguiu baixar a imagem. O link da arte precisa ser público e abrir sem login.'],
  [/2207026|unsupported|format/i, 'Formato de mídia não aceito pelo Instagram (use JPEG para imagem, MP4 para vídeo).'],
  [/2207032|2207027|not ready|ainda processando/i, 'O Instagram ainda estava processando a mídia. Tente de novo em instantes.'],
  [/aspect ratio|proporção/i, 'Proporção fora do aceito pelo Instagram (entre 4:5 e 1,91:1).'],
];
const comDica = (e) => { const d = DICAS.find(([re]) => re.test(e.message)); return d ? new Error(`${e.message} → ${d[1]}`) : e; };
async function arteAcessivel(url) {
  let r;
  try { r = await fetch(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { range: 'bytes=0-0' } }); } catch (e) { throw new Error(`O link da arte não abriu (${e.message}). Registre a arte de novo.`); }
  if (!(r.ok || r.status === 206)) throw new Error(`O link da arte respondeu HTTP ${r.status}: ele precisa ser público. Registre a arte de novo.`);
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function esperarContainer(id, token, tentativas = 40) {
  for (let i = 0; i < tentativas; i++) {
    const r = await httpJson(`${G()}/${id}?fields=status_code,status&access_token=${encodeURIComponent(token)}`);
    if (r.status_code === 'FINISHED') return;
    if (r.status_code === 'ERROR' || r.status_code === 'EXPIRED') throw new Error(`O Instagram recusou a mídia (${r.status || r.status_code}).`);
    await espera(3000);
  }
  throw new Error('O Instagram demorou demais para processar a mídia (2 min). Tente publicar de novo.');
}

export const adapters = {
  facebook: {
    nome: 'Facebook',
    configured: (item) => redesDe(item?.cliente_id).facebook,
    // O Facebook agenda sozinho (de 10 min a 30 dias à frente) para foto única.
    // Fora dessa janela, ou com vídeo/carrossel, o servidor publica na hora marcada.
    async agendar(item, quando) {
      const ahead = quando.getTime() - Date.now();
      const m = midia(item);
      if (ahead < 11 * 60e3 || ahead > 29 * 86400e3 || m.video || m.carrossel) return { modo: 'fila' };
      try {
        const c = contasDe(item.cliente_id);
        await arteAcessivel(item.arte_url);
        const r = await httpJson(`${G()}/${c.fbPageId}/photos`, {
          method: 'POST',
          form: { url: item.arte_url, caption: item.legenda, published: 'false', scheduled_publish_time: String(Math.floor(quando.getTime() / 1000)), access_token: await fbTokenFor(c) },
        });
        return { modo: 'nativo', id: r.post_id || r.id };
      } catch (e) { throw comDica(e); }
    },
    // Remove um post agendado dentro do Facebook (usado ao arquivar: arquivado não sai nas redes).
    async desagendar(item, externalId) {
      try {
        const c = contasDe(item.cliente_id);
        await httpJson(`${G()}/${externalId}?access_token=${encodeURIComponent(await fbTokenFor(c))}`, { method: 'DELETE' });
      } catch (e) { throw comDica(e); }
    },
    async publicar(item) {
      try {
        const c = contasDe(item.cliente_id); const m = midia(item); const access_token = await fbTokenFor(c);
        await arteAcessivel(m.urls[0]);
        if (m.video) { const r = await httpJson(`${G()}/${c.fbPageId}/videos`, { method: 'POST', form: { file_url: m.urls[0], description: item.legenda, access_token } }); return { id: r.id }; }
        if (m.carrossel) {
          const ids = [];
          for (const u of m.urls) { const f = await httpJson(`${G()}/${c.fbPageId}/photos`, { method: 'POST', form: { url: u, published: 'false', access_token } }); ids.push(f.id); }
          const form = { message: item.legenda, access_token }; ids.forEach((id, i) => { form[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id }); });
          const r = await httpJson(`${G()}/${c.fbPageId}/feed`, { method: 'POST', form }); return { id: r.id };
        }
        const r = await httpJson(`${G()}/${c.fbPageId}/photos`, { method: 'POST', form: { url: m.urls[0], caption: item.legenda, published: 'true', access_token } });
        return { id: r.post_id || r.id };
      } catch (e) { throw comDica(e); }
    },
  },
  instagram: {
    nome: 'Instagram',
    configured: (item) => redesDe(item?.cliente_id).instagram,
    // A API do Instagram não agenda: o agendador do servidor publica na hora marcada.
    async agendar() { return { modo: 'fila' }; },
    async publicar(item) {
      try {
        const c = contasDe(item.cliente_id); const ig = c.igUserId;
        const token = (await pageTokenValido(c)) || c.metaToken;
        const m = midia(item); const f = String(item.formato || '').toLowerCase();
        for (const u of [...m.urls, ...(m.capa ? [m.capa] : [])]) await arteAcessivel(u);
        const cria = (form) => httpJson(`${G()}/${ig}/media`, { method: 'POST', form: { ...form, access_token: token } });
        let nota = ''; let container;
        if (m.carrossel) {
          const filhos = [];
          for (const u of m.urls) { const x = await cria({ image_url: u, is_carousel_item: 'true' }); await esperarContainer(x.id, token); filhos.push(x.id); }
          container = await cria({ media_type: 'CAROUSEL', children: filhos.join(','), caption: item.legenda });
        } else if (m.video) {
          container = await cria({ media_type: f === 'story' ? 'STORIES' : 'REELS', video_url: m.urls[0], ...(f === 'story' ? {} : { caption: item.legenda, ...(m.capa ? { cover_url: m.capa } : {}) }) });
        } else if (f === 'story') {
          container = await cria({ media_type: 'STORIES', image_url: m.urls[0] }); nota = 'Story publicado sem legenda (o Instagram não aceita legenda em stories).';
        } else {
          container = await cria({ image_url: m.urls[0], caption: item.legenda });
          if (f === 'reels') nota = 'Reels precisa de vídeo: como só havia imagem, foi publicado como post de feed.';
          else if (f === 'carrossel') nota = 'Carrossel com uma só imagem: publicado como post de feed (registre todos os slides para publicar o carrossel).';
        }
        await esperarContainer(container.id, token);
        const p = await httpJson(`${G()}/${ig}/media_publish`, { method: 'POST', form: { creation_id: container.id, access_token: token } });
        return { id: p.id, nota };
      } catch (e) { throw comDica(e); }
    },
  },
  reddit: {
    nome: 'Reddit',
    configured: (item) => redesDe(item?.cliente_id).reddit,
    // O Reddit não agenda pela API: o agendador do servidor publica na hora marcada.
    async agendar() { return { modo: 'fila' }; },
    async publicar(item) { return reddit.publicar(item, contasDe(item.cliente_id).redditSub); },
  },
  // Espaços reservados: preencha quando for integrar.
  linkedin: {
    nome: 'LinkedIn',
    configured: (item) => redesDe(item?.cliente_id).linkedin,
    // O LinkedIn não agenda pela API: o agendador do servidor publica na hora marcada.
    async agendar() { return { modo: 'fila' }; },
    async publicar(item) { return linkedin.publicar(item, contasDe(item.cliente_id).linkedinAuthor); },
  },
  youtube: {
    nome: 'YouTube',
    configured: () => false,
    nota: 'YouTube: o sistema entrega a miniatura/arte e o roteiro aprovados; envie o vídeo pelo YouTube Studio (ainda sem integração direta).',
  },
  google_ads: {
    nome: 'Google Ads (Display)',
    configured: () => false,
    nota: 'Google Display: as artes por tamanho ficam prontas e aprovadas; suba em Google Ads ou peça à Camila para propor o anúncio.',
  },
  blog: {
    nome: 'Blog',
    configured: () => false,
    nota: 'Blog: o sistema deixa texto e arte aprovados; publique no seu site/CMS (ainda sem integração direta).',
  },
  tiktok: {
    nome: 'TikTok',
    configured: () => false,
    nota: 'Publicação no TikTok ainda não implementada (exige app aprovado pelo TikTok e, em geral, vídeo).',
  },
};

// ---------- diagnóstico e descoberta de contas ----------
const NECESSARIAS = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'instagram_basic', 'instagram_content_publish'];
export async function diagnostico(clienteId) {
  const c = contasDe(clienteId);
  const tok = c.metaToken || c.pageToken;
  const out = { token: { ok: false, origem: c.tokenProprio ? 'aba Chaves do cliente' : 'Render (META_ACCESS_TOKEN)' }, permissoes: { concedidas: [], faltam: [] }, paginas: [], cliente: {}, dicas: [] };
  out.cliente = { nome: store.cliente(clienteId)?.nome || '', fb_page_id: c.fbPageId || '', ig_user_id: c.igUserId || '', padrao: c.padrao };
  if (!tok) { out.dicas.push('Sem token da Meta: cadastre na aba Chaves do cliente ou META_ACCESS_TOKEN no Render.'); return out; }
  const q = (path) => httpJson(`${G()}/${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(tok)}`);
  try { const me = await q('me?fields=id,name'); out.token = { ...out.token, ok: true, nome: me.name || me.id }; }
  catch (e) { out.token = { ...out.token, ok: false, erro: e.message }; out.dicas.push(comDica(e).message); return out; }
  if (c.pageToken && !(await pageTokenValido(c))) { out.token_pagina_invalido = true; out.dicas.push('O "token da Página" cadastrado para este cliente é inválido e está sendo ignorado (o sistema usa o token principal). Remova-o na aba Chaves.'); }
  try {
    const perms = await q('me/permissions');
    out.permissoes.concedidas = (perms.data || []).filter((p) => p.status === 'granted').map((p) => p.permission);
    out.permissoes.faltam = NECESSARIAS.filter((p) => !out.permissoes.concedidas.includes(p));
    if (out.permissoes.faltam.length) out.dicas.push(`Permissões que faltam no token: ${out.permissoes.faltam.join(', ')}. Sem elas a publicação falha.`);
  } catch { /* alguns tokens de sistema não listam permissões */ }
  try {
    let after = '';
    for (let i = 0; i < 5; i++) {
      const r = await q(`me/accounts?fields=id,name,instagram_business_account{id,username}&limit=100${after ? '&after=' + encodeURIComponent(after) : ''}`);
      for (const p of r.data || []) out.paginas.push({ id: p.id, nome: p.name, ig: p.instagram_business_account ? { id: p.instagram_business_account.id, usuario: p.instagram_business_account.username } : null });
      after = r.paging?.next ? r.paging.cursors?.after || '' : ''; if (!after) break;
    }
  } catch (e) { out.dicas.push(`Não consegui listar as páginas: ${comDica(e).message}`); }
  if (!out.paginas.length && out.token.ok) out.dicas.push('O token não enxerga nenhuma página. No Gerenciador de Negócios, atribua as páginas e contas do Instagram ao usuário do sistema com controle total.');
  if (out.cliente.fb_page_id) { const hit = out.paginas.find((p) => p.id === out.cliente.fb_page_id); out.cliente.fb_visivel = !!hit; if (!hit && out.paginas.length) out.dicas.push(`A página ${out.cliente.fb_page_id} deste cliente não aparece para o token.`); }
  if (out.cliente.ig_user_id) { const hit = out.paginas.find((p) => p.ig?.id === out.cliente.ig_user_id); out.cliente.ig_visivel = !!hit; if (!hit && out.paginas.length) out.dicas.push(`A conta de Instagram ${out.cliente.ig_user_id} não está ligada a nenhuma página visível ao token (o Instagram precisa ser profissional e vinculado a uma página).`); }
  if (!out.cliente.ig_user_id) out.dicas.push('Este cliente ainda não tem o ID do Instagram. Escolha uma conta na lista abaixo.');
  return out;
}
