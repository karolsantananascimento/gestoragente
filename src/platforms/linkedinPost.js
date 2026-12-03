import crypto from 'node:crypto';
import { config } from '../config.js';
import { store } from '../store.js';
import { chaveDe, clienteAtual, comCliente, usaChavesDoServidor } from '../chaves.js';

// LinkedIn: OAuth2 (produto "Compartilhar no LinkedIn", escopo w_member_social). A usuária autoriza no site do LinkedIn;
// o sistema guarda só o token de acesso (válido por ~60 dias; depois é preciso reconectar).
// Cada cliente só publica se tiver o "autor" cadastrado (urn:li:person:... ou urn:li:organization:...).
const API = 'https://api.linkedin.com';
const VERSION = () => process.env.LINKEDIN_API_VERSION || '202510';
export const appConfigured = () => !!(process.env.LINKEDIN_CLIENT_ID && process.env.LINKEDIN_CLIENT_SECRET);
const saved = () => { const t = store.integ('linkedin'); return t && t.expira && Date.parse(t.expira) > Date.now() ? t : null; };
// Com cliente em contexto, o token dele (aba Chaves) tem prioridade sobre o LinkedIn conectado no painel.
const token = () => chaveDe(clienteAtual(), 'linkedin_token') || (usaChavesDoServidor(clienteAtual()) ? saved()?.access_token || config.social.linkedinToken || '' : '');
export const conectado = (clienteId) => (clienteId ? comCliente(clienteId, () => !!token()) : !!token());

// Páginas exigem a API de Gerenciamento de Comunidade, que o LinkedIn só libera num app em que ela é o ÚNICO produto
// (sem OpenID). Por isso pode haver um segundo app só para páginas: LINKEDIN_PAGES_CLIENT_ID/SECRET.
const pagesApp = () => !!(process.env.LINKEDIN_PAGES_CLIENT_ID && process.env.LINKEDIN_PAGES_CLIENT_SECRET);
const credenciais = (paginas) => (paginas && pagesApp()
  ? { id: process.env.LINKEDIN_PAGES_CLIENT_ID, secret: process.env.LINKEDIN_PAGES_CLIENT_SECRET, scope: process.env.LINKEDIN_PAGES_SCOPES || 'r_basicprofile w_member_social rw_organization_admin w_organization_social r_organization_social' }
  : { id: process.env.LINKEDIN_CLIENT_ID, secret: process.env.LINKEDIN_CLIENT_SECRET, scope: process.env.LINKEDIN_SCOPES || (paginas ? 'openid profile w_member_social rw_organization_admin w_organization_social' : 'openid profile w_member_social') });
const nonces = new Map();
export function authUrl(email, redirect, paginas = false) {
  const state = crypto.randomBytes(18).toString('hex');
  nonces.set(state, { email, paginas, exp: Date.now() + 10 * 60e3 });
  const c = credenciais(paginas);
  const q = new URLSearchParams({ response_type: 'code', client_id: c.id, redirect_uri: redirect, state, scope: c.scope });
  return `https://www.linkedin.com/oauth/v2/authorization?${q}`;
}
// Quem autorizou: OpenID (/v2/userinfo) no app de perfil; /v2/me (r_basicprofile) no app de páginas.
async function quemSou(tk) {
  const u = await call('/v2/userinfo', { tk });
  if (u.status < 300 && u.j?.sub) return { urn: `urn:li:person:${u.j.sub}`, nome: u.j.name || '' };
  const m = await call('/v2/me', { tk });
  if (m.status < 300 && m.j?.id) return { urn: `urn:li:person:${m.j.id}`, nome: [m.j.localizedFirstName, m.j.localizedLastName].filter(Boolean).join(' ') };
  return { urn: '', nome: '' };
}
const call = async (path, { method = 'GET', body, headers = {}, raw, tk } = {}) => {
  const r = await fetch(path.startsWith('http') ? path : API + path, {
    method, body: raw ?? (body ? JSON.stringify(body) : undefined),
    headers: { authorization: 'Bearer ' + (tk || token()), 'linkedin-version': VERSION(), 'x-restli-protocol-version': '2.0.0', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
  });
  const text = await r.text(); let j = {}; try { j = text ? JSON.parse(text) : {}; } catch { j = { raw: text }; }
  return { status: r.status, j, h: r.headers };
};

export async function callback(state, code, error, redirect) {
  const n = nonces.get(state); nonces.delete(state);
  if (!n || n.exp < Date.now()) throw new Error('Pedido de conexão expirado. Tente de novo.');
  if (error) throw new Error('Autorização negada no LinkedIn.');
  if (!code) throw new Error('O LinkedIn não devolveu o código de autorização.');
  const c = credenciais(n.paginas);
  const r = await fetch('https://www.linkedin.com/oauth/v2/accessToken', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: c.id, client_secret: c.secret }).toString() });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`O LinkedIn recusou a autorização (${j.error_description || j.error || r.status}). Confira client id/secret e o redirect uri.`);
  const me = await quemSou(j.access_token);
  store.setInteg('linkedin', { access_token: j.access_token, expira: new Date(Date.now() + (j.expires_in || 5184000) * 1000).toISOString(), usuario: me.nome, urn: me.urn, paginas: !!n.paginas, em: new Date().toISOString(), por: n.email });
  return { by: n.email, usuario: me.nome };
}

const esc = (t) => String(t).replace(/[\\|{}@\[\]()<>~_*]/g, (c) => '\\' + c); // caracteres reservados do "little text" (# fica livre: vira hashtag)
const DICAS = [
  [/401|expired|revoked|invalid.*token/i, 'O token do LinkedIn venceu (dura ~60 dias). Clique em "Reconectar LinkedIn".'],
  [/403|not enough permissions|ACCESS_DENIED|permission/i, 'Sem permissão: o app precisa do produto "Compartilhar no LinkedIn" (w_member_social) e, para páginas, de w_organization_social e papel de administrador da página.'],
  [/429|throttl|too many/i, 'Limite de requisições do LinkedIn atingido. Tente mais tarde.'],
  [/422|duplicate/i, 'O LinkedIn recusou o conteúdo (pode ser post duplicado).'],
];
const falha = (r, etapa) => { const m = r.j?.message || r.j?.raw || JSON.stringify(r.j).slice(0, 300); const t = `LinkedIn (${etapa}) HTTP ${r.status}: ${String(m).slice(0, 300)}`; const d = DICAS.find(([re]) => re.test(t)); return new Error(d ? `${t} → ${d[1]}` : t); };

async function subirImagem(url, author) {
  const ini = await call('/rest/images?action=initializeUpload', { method: 'POST', body: { initializeUploadRequest: { owner: author } } });
  if (ini.status >= 300) throw falha(ini, 'iniciar upload');
  const { uploadUrl, image } = ini.j.value || {};
  const img = await fetch(url, { redirect: 'follow' });
  if (!img.ok) throw new Error(`Não consegui baixar a arte (${img.status}). O link precisa ser público.`);
  const buf = Buffer.from(await img.arrayBuffer());
  const up = await fetch(uploadUrl, { method: 'PUT', headers: { authorization: 'Bearer ' + token(), 'content-type': img.headers.get('content-type') || 'image/jpeg' }, body: buf });
  if (!up.ok) throw new Error(`LinkedIn (enviar imagem) HTTP ${up.status}`);
  return image;
}

export async function publicar(item, author) { return comCliente(item.cliente_id, () => publicarComo(item, author)); }
async function publicarComo(item, author) {
  if (!author) throw new Error('Este cliente não tem o autor do LinkedIn cadastrado (aba Marca → Publicação).');
  if (!autorValido(author)) throw new Error('O autor do LinkedIn deste cliente não é um URN válido (urn:li:organization:… ou urn:li:person:…). Corrija em Marca → Publicação.');
  if (!token()) throw new Error('LinkedIn não conectado. Em Marca → Publicação, clique em "Conectar LinkedIn".');
  const urls = (item.arte_urls?.length ? item.arte_urls : [item.arte_url]).filter(Boolean);
  const video = urls.length === 1 && /\.(mp4|mov)(\?|$)/i.test(urls[0]);
  const post = { author, commentary: esc(item.legenda).slice(0, 3000), visibility: 'PUBLIC', distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] }, lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false };
  let nota = '';
  if (video) nota = 'Vídeo ainda não é publicado no LinkedIn: saiu só o texto.';
  else if (urls.length > 1) { const ids = []; for (const u of urls.slice(0, 20)) ids.push({ id: await subirImagem(u, author), altText: item.titulo?.slice(0, 120) || 'imagem' }); post.content = { multiImage: { images: ids } }; }
  else if (urls.length === 1) post.content = { media: { id: await subirImagem(urls[0], author), altText: item.titulo?.slice(0, 120) || 'imagem' } };
  const r = await call('/rest/posts', { method: 'POST', body: post });
  if (r.status >= 300) throw falha(r, 'publicar');
  return { id: r.h.get('x-restli-id') || '', nota };
}

export const autorValido = (a) => /^urn:li:(person|organization):[\w-]+$/.test(String(a || ''));
// Roda no contexto do cliente: o token da aba Chaves dele conta como conexão (igual na publicação).
export async function status(clienteId) { return comCliente(clienteId, () => statusComo(clienteId)); }
async function statusComo(clienteId) {
  const out = { app: appConfigured(), conectado: false, usuario: '', urn: '', autor: '', dicas: [] };
  const c = store.cliente(clienteId); out.autor = c?.contas?.linkedin_author || '';
  if (out.autor && !autorValido(out.autor)) out.dicas.push('O autor salvo não é um URN válido (parece um link colado). Use "urn:li:organization:NÚMERO" da página ou "urn:li:person:…" e salve de novo.');
  const t = store.integ('linkedin');
  const doCliente = !!chaveDe(clienteAtual(), 'linkedin_token');
  if (!doCliente && !appConfigured() && !config.social.linkedinToken) { out.dicas.push('Falta LINKEDIN_CLIENT_ID e LINKEDIN_CLIENT_SECRET no Render (app em linkedin.com/developers).'); return out; }
  if (!doCliente && t && !saved()) out.dicas.push('O token do LinkedIn venceu. Clique em "Reconectar LinkedIn".');
  if (!token()) { out.dicas.push('LinkedIn ainda não conectado: clique em "Conectar LinkedIn".'); return out; }
  out.conectado = true;
  if (doCliente) {
    out.origem = 'aba Chaves do cliente';
    const u = await call('/v2/userinfo').catch(() => null);
    if (u?.status === 401) { out.conectado = false; out.dicas.push('O token do LinkedIn na aba Chaves deste cliente é inválido ou venceu. Troque-o na aba Chaves.'); return out; }
    const me = await quemSou(token()).catch(() => ({ urn: '', nome: '' }));
    out.usuario = me.nome || '(token da aba Chaves)'; out.urn = me.urn;
  } else { out.usuario = t?.usuario || '(token por variável de ambiente)'; out.urn = t?.urn || ''; }
  if (!doCliente && t?.expira) { out.dias = Math.max(0, Math.round((Date.parse(t.expira) - Date.now()) / 86400e3)); if (out.dias <= 7) out.dicas.push(`O token vence em ${out.dias} dia(s): reconecte em breve.`); }
  try { const pg = await paginas(); out.paginas = pg.lista; if (pg.erro) out.paginas_erro = pg.erro; } catch (e) { out.paginas_erro = String(e.message).slice(0, 160); }
  if (!out.autor) out.dicas.push(out.urn ? 'Este cliente ainda não publica no LinkedIn. Para usar o seu perfil, clique em "Usar meu perfil" (ou informe o URN de uma página que você administra).' : 'Informe o autor (URN) deste cliente.');
  return out;
}
// Páginas (organizações) que o usuário conectado administra. Precisa do escopo de páginas; sem ele devolve vazio.
export async function paginas() {
  const r = await call('/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=50');
  if (r.status >= 300) return { lista: [], erro: [400, 401, 403].includes(r.status) ?'Sem permissão de páginas: conecte com "Conectar para página" (o app precisa do produto de páginas aprovado pelo LinkedIn).' : `LinkedIn HTTP ${r.status}` };
  const lista = [];
  for (const e of r.j.elements || []) {
    const urn = e.organization || ''; const id = urn.split(':').pop();
    let nome = '';
    try { const o = await call(`/rest/organizations/${id}`); nome = o.j?.localizedName || ''; } catch {}
    lista.push({ urn, nome: nome || urn });
  }
  return { lista };
}
export const limpar = () => store.setInteg('linkedin', null);
