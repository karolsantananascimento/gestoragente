import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from './config.js';
import { store } from './store.js';

// Chaves de acesso por cliente (tokens de API que o sistema usa para publicar e anunciar por aquele cliente).
// Ficam criptografadas (AES-256-GCM) dentro do cadastro do cliente; o painel só mostra se existem e os 4 últimos caracteres.
// A chave de criptografia vem de CHAVES_SECRET (recomendado) ou, na falta dela, do segredo das sessões.
// Se esse segredo mudar, as chaves salvas ficam ilegíveis e precisam ser cadastradas de novo (o painel avisa).
export const CAMPOS = {
  meta_token: { nome: 'Meta: token de acesso (Usuário do Sistema)', grupo: 'Meta (Instagram, Facebook e anúncios)', segredo: true, dica: 'Token do Usuário do Sistema do portfólio deste cliente, com as permissões de publicação e de anúncios. Vazio = usa o META_ACCESS_TOKEN do Render.' },
  meta_page_token: { nome: 'Meta: token da Página (opcional)', grupo: 'Meta (Instagram, Facebook e anúncios)', segredo: true, dica: 'Só se quiser forçar um token de Página. Normalmente o sistema gera a partir do token acima.' },
  meta_ad_account_id: { nome: 'Meta: conta de anúncios (act_…)', grupo: 'Meta (Instagram, Facebook e anúncios)', segredo: false, dica: 'Conta de anúncios padrão deste cliente.' },
  meta_pixel_id: { nome: 'Meta: pixel', grupo: 'Meta (Instagram, Facebook e anúncios)', segredo: false, dica: 'Pixel para campanhas de Leads/Vendas no site deste cliente.' },
  linkedin_token: { nome: 'LinkedIn: token de acesso', grupo: 'LinkedIn', segredo: true, dica: 'Token com w_member_social / w_organization_social. Vazio = usa o LinkedIn conectado no painel.' },
};

const SECRET = () => process.env.CHAVES_SECRET || config.sessionSecret;
const key = () => crypto.createHash('sha256').update('chaves:' + SECRET()).digest();

function cifrar(txt) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(String(txt), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
function decifrar(v) {
  try {
    const [iv, tag, enc] = String(v).split('.').map((x) => Buffer.from(x, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', key(), iv); d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  } catch { return null; }
}

const limpar = (campo, v) => {
  // Tira o que costuma vir junto ao copiar: aspas em volta, "Bearer ", "access_token=".
  let s = String(v ?? '').trim().replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '').replace(/^(bearer\s+|access_token=)/i, '').trim().slice(0, 2000);
  if (campo === 'meta_ad_account_id') { s = s.replace(/\s/g, ''); if (s && !/^(act_)?\d{5,30}$/.test(s)) return { error: 'Conta de anúncios inválida: use act_123… ou só os números.' }; if (s && !s.startsWith('act_')) s = 'act_' + s; }
  else if (campo === 'meta_pixel_id') { s = s.replace(/\D/g, '').slice(0, 30); }
  else if (/\s/.test(s)) return { error: `${CAMPOS[campo].nome}: a chave não pode ter espaços.` };
  return { v: s };
};

// Só clientes do projeto principal (Disco) usam as chaves e contas do servidor (Render) quando não têm as próprias.
// Cliente de projeto assinante nunca herda: sem chave própria, não publica nem anuncia (nada vai para as contas do Disco).
export function usaChavesDoServidor(clienteRef) {
  const c = clienteRef && store.cliente(clienteRef);
  return !c || (c.tenant_id || 'principal') === 'principal';
}

// Valor em texto puro de uma chave do cliente ('' se não houver ou se ficou ilegível).
export function chaveDe(clienteRef, campo) {
  const c = clienteRef && store.cliente(clienteRef);
  const x = c?.chaves?.[campo];
  if (!x) return '';
  return decifrar(x.v) || '';
}

// O que o painel pode ver: nunca o valor dos segredos.
export function verChaves(clienteRef) {
  const c = store.cliente(clienteRef);
  if (!c) return { error: 'Cliente não encontrado.' };
  const campos = Object.entries(CAMPOS).map(([id, def]) => {
    const x = c.chaves?.[id];
    const txt = x ? decifrar(x.v) : null;
    return {
      id, ...def,
      definida: !!x,
      ilegivel: !!x && txt === null,
      valor: x && !def.segredo && txt !== null ? txt : '',
      final: x && def.segredo && txt ? '••••' + txt.slice(-4) : '',
      atualizado_em: x?.at || '', atualizado_por: x?.by || '',
    };
  });
  return { cliente: c.nome, padrao: !!c.padrao, criptografia: process.env.CHAVES_SECRET ? 'CHAVES_SECRET' : 'segredo das sessões', campos };
}

// Pergunta à Meta se o token vale antes de salvar (evita guardar algo que nem é token e só descobrir na hora de publicar).
// Só recusa quando a Meta responde que o token é inválido; se a Meta estiver fora do ar, salva mesmo assim.
const TOKENS_META = ['meta_token', 'meta_page_token'];
export async function validarChavesMeta(definir = {}) {
  if (process.env.CHAVES_VALIDAR === 'false') return null;
  for (const campo of TOKENS_META) {
    const l = definir?.[campo] ? limpar(campo, definir[campo]) : null;
    if (!l?.v) continue;
    try {
      const r = await fetch(`https://graph.facebook.com/${config.meta.version}/me?fields=id,name&access_token=${encodeURIComponent(l.v)}`, { signal: AbortSignal.timeout(15000) });
      if (r.ok) continue;
      const j = await r.json().catch(() => ({}));
      const m = j.error?.message || `HTTP ${r.status}`;
      if (j.error?.code === 190 || /access token|OAuth|parse/i.test(m)) return { error: `${CAMPOS[campo].nome}: a Meta recusou este valor (${m}). Confira se copiou o token inteiro (começa com EAA).` };
    } catch { /* Meta inacessível: não bloqueia */ }
  }
  return null;
}

// definir: { campo: 'novo valor' } (vazio = mantém); remover: ['campo', …]
export function salvarChaves(clienteRef, { definir = {}, remover = [] } = {}, by) {
  const c = store.cliente(clienteRef);
  if (!c) return { error: 'Cliente não encontrado.' };
  const novo = { ...(c.chaves || {}) }; const mudou = [];
  for (const campo of remover) { if (!CAMPOS[campo]) return { error: `Campo desconhecido: ${campo}.` }; if (novo[campo]) { delete novo[campo]; mudou.push(`-${campo}`); } }
  for (const [campo, valor] of Object.entries(definir || {})) {
    if (!CAMPOS[campo]) return { error: `Campo desconhecido: ${campo}.` };
    const l = limpar(campo, valor); if (l.error) return l;
    if (!l.v) continue;
    novo[campo] = { v: cifrar(l.v), at: new Date().toISOString(), by };
    mudou.push(`+${campo}`);
  }
  c.chaves = novo;
  store.saveClientes();
  store.log({ type: 'chaves_cliente', id: c.id, campos: mudou, by }); // só os nomes dos campos, nunca os valores
  return verChaves(c.id);
}

// Contexto por chamada: ferramentas de anúncios rodam "como" um cliente e passam a usar as chaves dele.
const als = new AsyncLocalStorage();
export const comCliente = (clienteRef, fn) => (clienteRef && store.cliente(clienteRef) ? als.run({ cliente: store.cliente(clienteRef).id }, fn) : fn());
export const clienteAtual = () => als.getStore()?.cliente || '';
