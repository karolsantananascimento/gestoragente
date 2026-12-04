// Enquadra as artes no tamanho final do feed. A IA de imagem entrega 1024x1536 (2:3), mais alto do que o
// Instagram aceita no feed e no carrossel (4:5, 1080x1350): sem isso, a publicação é recusada ou a arte sai cortada.
// Regra: se as faixas que sairiam no recorte forem "fundo" (cor quase uniforme), recorta; se tiverem conteúdo
// (texto, objeto), não corta nada: reduz e completa as laterais com a cor da borda.
import sharp from 'sharp';
import crypto from 'node:crypto';
import { store } from './store.js';

export const ALVOS = { retrato: [1080, 1350], story: [1080, 1920], quadrado: [1080, 1080] };
const LIMITE_UNIFORME = 14; // desvio-padrão máximo (0-255) de uma faixa para ser considerada fundo

// Proporção que o Instagram aceita no feed: entre 4:5 (0,8) e 1,91:1.
export const dentroDoFeed = (w, h) => w / h >= 0.8 - 0.005 && w / h <= 1.91 + 0.005;

async function faixa(img, region) {
  // stats() lê a imagem inteira mesmo com extract() no mesmo pipeline: extrai para um buffer antes.
  // O desfoque tira o granulado da foto (estilo Disco) da conta; texto e objetos continuam dando desvio alto.
  const s = await sharp(await img.clone().extract(region).toBuffer()).blur(4).stats();
  const rgb = s.channels.slice(0, 3);
  return { desvio: Math.max(...rgb.map((c) => c.stdev)), cor: rgb.map((c) => Math.round(c.mean)) };
}

/**
 * Ajusta buf para w x h. Devolve { buf, modo: 'igual' | 'recorte' | 'margem', largura, altura }.
 */
export async function enquadrar(buf, [w, h] = ALVOS.retrato) {
  const base = sharp(buf).rotate();
  const m = await base.metadata();
  const W = m.width, H = m.height;
  if (!W || !H) throw new Error('imagem sem dimensões');
  if (W === w && H === h) return { buf, modo: 'igual', largura: W, altura: H };
  const alvo = w / h, atual = W / H;
  if (Math.abs(alvo - atual) < 0.005) {
    const out = await base.resize(w, h).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    return { buf: out, modo: 'igual', largura: w, altura: h };
  }
  // Faixas que o recorte central removeria
  let bandas;
  if (atual < alvo) { const ch = Math.round(W / alvo), corte = Math.floor((H - ch) / 2); bandas = corte > 0 ? [{ left: 0, top: 0, width: W, height: corte }, { left: 0, top: H - corte, width: W, height: corte }] : []; }
  else { const cw = Math.round(H * alvo), corte = Math.floor((W - cw) / 2); bandas = corte > 0 ? [{ left: 0, top: 0, width: corte, height: H }, { left: W - corte, top: 0, width: corte, height: H }] : []; }
  const fs = await Promise.all(bandas.map((r) => faixa(base, r)));
  if (fs.every((f) => f.desvio <= LIMITE_UNIFORME)) {
    const out = await base.resize(w, h, { fit: 'cover', position: 'centre' }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    return { buf: out, modo: 'recorte', largura: w, altura: h };
  }
  // Conteúdo nas bordas: não corta. Completa com a cor média da borda da imagem.
  const borda = await faixa(base, atual < alvo ? { left: 0, top: 0, width: Math.max(1, Math.round(W * 0.03)), height: H } : { left: 0, top: 0, width: W, height: Math.max(1, Math.round(H * 0.03)) });
  const [r, g, b] = borda.cor;
  const out = await base.resize(w, h, { fit: 'contain', background: { r, g, b } }).flatten({ background: { r, g, b } }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
  return { buf: out, modo: 'margem', largura: w, altura: h };
}

const ID_MIDIA = /\/media\/([a-f0-9]{32})(?:[?#].*)?$/;

/**
 * Recorta/ajusta as artes de um item de conteúdo para 4:5 (carrossel e feed). Só mexe em imagens guardadas
 * no próprio sistema (/media/…) e que estejam fora do tamanho final. Mantém a lista anterior em arte_anterior.
 */
export async function ajustarArtesDoItem(it, { forcar = false } = {}) {
  const lista = (it.arte_urls?.length ? it.arte_urls : it.arte_url ? [it.arte_url] : []).slice();
  if (!lista.length) return { ok: true, alteradas: 0, motivo: 'sem artes' };
  const novas = []; let alteradas = 0; const modos = [];
  for (const url of lista) {
    const id = String(url).match(ID_MIDIA)?.[1];
    const dados = id && (await store.mediaData(id));
    if (!dados) { novas.push(url); continue; }
    const m = await sharp(dados).metadata();
    const [w, h] = ALVOS.retrato;
    if (!forcar && m.width === w && m.height === h) { novas.push(url); continue; }
    if (!forcar && dentroDoFeed(m.width, m.height) && m.width / m.height > 0.81) { novas.push(url); continue; } // quadrado/paisagem válido: não força 4:5
    const r = await enquadrar(dados, [w, h]);
    const novo = crypto.randomBytes(16).toString('hex');
    await store.setMedia(novo, { type: 'image/jpeg', buf: r.buf, at: new Date().toISOString() });
    novas.push(String(url).replace(id, novo)); alteradas++; modos.push(r.modo);
  }
  if (!alteradas) return { ok: true, alteradas: 0 };
  it.arte_anterior = lista;
  if (it.arte_urls?.length) it.arte_urls = novas;
  it.arte_url = novas[0];
  it.historico = [...(it.historico || []), { at: new Date().toISOString(), by: 'sistema', text: `Artes enquadradas em 4:5 para o feed (${modos.join(', ')}).` }].slice(-50);
  store.touch?.();
  return { ok: true, alteradas, modos };
}

const FORA = new Set(['ig_story', 'story', 'reels', 'tiktok', 'yt_widescreen', 'youtube', 'yt_shorts', 'shorts', 'google_display', 'display']);
const PENDENTES = new Set(['aguardando_aprovacao', 'ajustes', 'aprovado', 'agendado', 'erro', 'em_arte']);

// Varre os conteúdos ainda não publicados com arte fora do tamanho do feed (ex.: carrossel gerado em 2:3).
export async function ajustarArtesPendentes({ cliente } = {}) {
  const itens = store.content().filter((x) => PENDENTES.has(x.status) && (!cliente || x.cliente_id === cliente) && (x.arte_urls?.length || x.arte_url));
  const feitos = [];
  for (const it of itens) {
    if (FORA.has(it.formato_midia) || FORA.has(it.formato)) continue; // vertical 9:16, YouTube e Display têm outros tamanhos
    try { const r = await ajustarArtesDoItem(it); if (r.alteradas) feitos.push({ id: it.id, ...r }); } catch (e) { console.error('[enquadrar]', it.id, e.message); }
  }
  if (feitos.length) await store.flush?.();
  return feitos;
}
