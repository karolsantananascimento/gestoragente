// Peças de desenho no estilo aprovado do Reels (SVG -> sharp). Usado pelo worker de render.
import sharp from 'sharp';
export { sharp };

export const P = {
  creme: '#FBF6F3', grade: '#DEDED9', escuro: '#23353A', faixa: '#214750', fundo2: '#0F3740', grade2: '#17414B',
  tela: '#184B59', laranja: '#FEB452', turquesa: '#36B8B0', coral: '#E0606A', branco: '#FFFFFF', papel: '#E9DDC7',
};
export const TIT = "Inter, 'Segoe UI Black', 'Segoe UI', sans-serif";
export const TXT = "Inter, 'Segoe UI', sans-serif";
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

let LOGO = null;
// Logo do cliente (SVG ou PNG, de preferência a versão branca). Sem logo, desenha o nome da marca.
export async function carregarLogo(buf, nome = '') {
  LOGO = null;
  if (buf?.length) {
    try {
      const branca = await sharp(buf, { density: 150 }).resize(900).ensureAlpha().png().toBuffer();
      const meta = await sharp(branca).metadata();
      const alpha = await sharp(branca).extractChannel(3).toBuffer();
      const escura = await sharp({ create: { width: meta.width, height: meta.height, channels: 3, background: P.escuro } }).joinChannel(alpha).png().toBuffer();
      LOGO = { branca: branca.toString('base64'), escura: escura.toString('base64'), ratio: meta.height / meta.width };
    } catch { LOGO = null; }
  }
  if (!LOGO) LOGO = { nome: String(nome || '').trim() };
  return LOGO;
}
export const logo = (x, y, w, cor = 'branca') => (LOGO?.ratio
  ? `<image x="${x - w / 2}" y="${y}" width="${w}" height="${w * LOGO.ratio}" href="data:image/png;base64,${LOGO[cor]}"/>`
  : `<text x="${x}" y="${y + w * 0.16}" text-anchor="middle" font-family="${TIT}" font-weight="900" font-size="${Math.round(w * 0.18)}" fill="${cor === 'branca' ? P.branco : P.escuro}">${esc(LOGO?.nome || '')}</text>`);

// ---------- animação ----------
export const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const easeOut = (p) => 1 - Math.pow(1 - p, 3);
export const backOut = (p) => { const c = 1.6; return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2); };
// Entra com pop (escala 0,85 -> 1 e leve giro) no tempo `at`; t = tempo atual da cena.
export function pop(t, at, x, y, inner, { rot = 0, dur = 0.32, flutua = true } = {}) {
  if (t < at) return '';
  const p = clamp((t - at) / dur);
  const s = 0.85 + 0.15 * backOut(p);
  const r = rot + (1 - p) * -8 + (flutua ? Math.sin((t - at) * 2.2) * 0.8 : 0);
  const dy = flutua ? Math.sin((t - at) * 1.7) * 4 : 0;
  return `<g opacity="${easeOut(clamp(p * 1.6))}" transform="translate(${x} ${y + dy}) rotate(${r}) scale(${s})">${inner}</g>`;
}
// Traço que vai sendo desenhado (path com comprimento aproximado L).
export const tracar = (t, at, d, cor, w, L = 1200, dur = 0.45) => (t < at ? '' : `<path d="${d}" fill="none" stroke="${cor}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="${L}" stroke-dashoffset="${L * (1 - easeOut(clamp((t - at) / dur)))}"/>`);

// ---------- fundos e textos ----------
export function fundo(W, H, tipo) {
  const bg = tipo === 'escuro' ? P.fundo2 : P.creme, ln = tipo === 'escuro' ? P.grade2 : P.grade;
  let g = '';
  for (let x = 0; x <= W; x += 120) g += `<line x1="${x}" y1="0" x2="${x}" y2="${H}"/>`;
  for (let y = 0; y <= H; y += 120) g += `<line x1="0" y1="${y}" x2="${W}" y2="${y}"/>`;
  return `<rect width="${W}" height="${H}" fill="${bg}"/><g stroke="${ln}" stroke-width="2">${g}</g>`;
}
// Título em caixa alta com sublinhado laranja. linhas separadas por \n.
export function titulo(texto, { W = 1080, y = 330, cor = P.escuro, max = 110, larg = 960, t = 99 } = {}) {
  if (!texto) return '';
  const ls = texto.split('\n');
  const maior = Math.max(...ls.map((l) => l.length));
  const fs_ = Math.min(max, Math.floor(larg / (maior * 0.7)));
  const lh = fs_ * 1.02;
  const base = y + fs_ * 0.85;
  const tx = ls.map((l, i) => `<text x="${W / 2}" y="${base + i * lh}" text-anchor="middle" font-family="${TIT}" font-weight="900" font-size="${fs_}" letter-spacing="${-fs_ * 0.02}" fill="${cor}">${esc(l)}</text>`).join('');
  const uy = base + (ls.length - 1) * lh + fs_ * 0.32;
  const uw = 120 * easeOut(clamp(t / 0.35));
  return `<g opacity="${easeOut(clamp(t / 0.2))}">${tx}<rect x="${W / 2 - uw / 2}" y="${uy}" width="${uw}" height="12" rx="6" fill="${P.laranja}"/></g>`;
}
// Texto corrido centralizado, quebrado por largura aproximada.
export function quebra(texto, fs_, larg, fator = 0.52) {
  const max = Math.floor(larg / (fs_ * fator)); const out = []; let l = '';
  for (const w of texto.split(/\s+/)) { if ((l + ' ' + w).trim().length > max && l) { out.push(l); l = w; } else l = (l + ' ' + w).trim(); }
  if (l) out.push(l); return out;
}
export function paragrafo(texto, { x = 540, y, fs_ = 44, cor = P.escuro, larg = 900, peso = 600, lh = 1.3, anchor = 'middle' } = {}) {
  return quebra(texto, fs_, larg).map((l, i) => `<text x="${x}" y="${y + i * fs_ * lh}" text-anchor="${anchor}" font-family="${TXT}" font-weight="${peso}" font-size="${fs_}" fill="${cor}">${esc(l)}</text>`).join('');
}
// Legenda karaokê: blocos de 2 a 5 palavras; a palavra falada fica laranja.
export function legenda(palavras, t, { escuro = false, y = 1300, W = 1080 } = {}) {
  const atual = palavras.findIndex((p) => t >= p.ini && t < p.fim);
  const i = atual >= 0 ? atual : (t >= (palavras.at(-1)?.fim ?? 0) ? palavras.length - 1 : -1);
  if (i < 0) return '';
  const bloco = palavras.filter((p) => p.bloco === palavras[i].bloco);
  const fs_ = 52;
  const txt = bloco.map((p) => `<tspan fill="${p === palavras[i] && atual >= 0 ? P.laranja : P.branco}">${esc(p.w)} </tspan>`).join('');
  const chars = bloco.map((p) => p.w).join(' ').length;
  const w = chars * fs_ * 0.56 + 90;
  const pill = escuro ? '' : `<rect x="${W / 2 - w / 2}" y="${y}" width="${w}" height="90" rx="18" fill="${P.faixa}"/>`;
  return `${pill}<text xml:space="preserve" x="${W / 2}" y="${y + 62}" text-anchor="middle" font-family="${TXT}" font-weight="700" font-size="${fs_}">${txt}</text>`;
}
export function tempos(texto, ini, fim) {
  const ws = texto.split(/\s+/).filter(Boolean);
  const pesos = ws.map((w) => w.length + 2); const tot = pesos.reduce((a, b) => a + b, 0);
  let acc = ini, bloco = 0, nb = 0, cb = 0; const out = [];
  ws.forEach((w, k) => {
    const d = ((fim - ini) * pesos[k]) / tot;
    if (nb >= 4 || (cb + w.length > 20 && nb >= 2) || (k > 0 && /[.,?!:]$/.test(ws[k - 1]) && nb >= 2)) { bloco++; nb = 0; cb = 0; }
    out.push({ w, ini: acc, fim: acc + d, bloco }); acc += d; nb++; cb += w.length + 1;
  });
  return out;
}

// ---------- componentes ----------
const sombra = `<filter id="sb" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#0B2A31" flood-opacity="0.22"/></filter>`;
export const defs = () => `<defs>${sombra}</defs>`;
export const postit = (label, { w = 230, fs_ = 34 } = {}) => `<g filter="url(#sb)"><rect x="${-w / 2}" y="${-w / 2}" width="${w}" height="${w}" rx="10" fill="${P.laranja}"/><rect x="${-w / 2}" y="${-w / 2}" width="${w}" height="34" rx="10" fill="#F5A43A" opacity="0.6"/><text y="${fs_ * 0.35 + 8}" text-anchor="middle" font-family="${TIT}" font-weight="900" font-size="${fs_}" fill="${P.escuro}">${esc(label)}</text></g>`;
export const etiqueta = (label, cor = P.turquesa, txt = P.branco, fs_ = 34) => { const w = label.length * fs_ * 0.62 + 50; return `<g filter="url(#sb)"><rect x="${-w / 2}" y="-34" width="${w}" height="68" rx="34" fill="${cor}"/><text y="12" text-anchor="middle" font-family="${TXT}" font-weight="700" font-size="${fs_}" fill="${txt}">${esc(label)}</text></g>`; };
export function caderno(linhas = [], { w = 420, h = 480 } = {}) {
  let s = `<g filter="url(#sb)"><rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="14" fill="${P.papel}"/>`;
  for (let i = 0; i < 9; i++) s += `<line x1="${-w / 2 + 30}" x2="${w / 2 - 24}" y1="${-h / 2 + 70 + i * 46}" y2="${-h / 2 + 70 + i * 46}" stroke="#C9B99B" stroke-width="2"/>`;
  s += `<line x1="${-w / 2 + 70}" x2="${-w / 2 + 70}" y1="${-h / 2 + 20}" y2="${h / 2 - 20}" stroke="${P.coral}" stroke-width="3" opacity="0.6"/>`;
  linhas.forEach((l, i) => { s += `<text x="${-w / 2 + 88}" y="${-h / 2 + 62 + i * 46}" font-family="'Segoe Print', 'Comic Neue', 'Patrick Hand', ${TXT}" font-size="28" fill="#4A4A4A">${esc(l)}</text>`; });
  return s + '</g>';
}
export function planilha({ w = 460, h = 380 } = {}) {
  let s = `<g filter="url(#sb)"><rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="10" fill="#FFFFFF"/><rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="46" rx="10" fill="#2E8B57"/>`;
  for (let i = 1; i < 8; i++) s += `<line x1="${-w / 2}" x2="${w / 2}" y1="${-h / 2 + 46 + i * 42}" y2="${-h / 2 + 46 + i * 42}" stroke="#D5D5D5" stroke-width="2"/>`;
  for (let j = 1; j < 5; j++) s += `<line y1="${-h / 2 + 46}" y2="${h / 2}" x1="${-w / 2 + j * (w / 5)}" x2="${-w / 2 + j * (w / 5)}" stroke="#D5D5D5" stroke-width="2"/>`;
  for (let i = 0; i < 7; i++) for (let j = 0; j < 5; j++) if ((i * 3 + j * 7) % 4) s += `<rect x="${-w / 2 + j * (w / 5) + 12}" y="${-h / 2 + 46 + i * 42 + 16}" width="${(w / 5) * (0.35 + ((i + j) % 3) * 0.18)}" height="10" rx="5" fill="#BFC6C4"/>`;
  return s + '</g>';
}
export function calculadora() {
  let s = `<g filter="url(#sb)"><rect x="-110" y="-150" width="220" height="300" rx="22" fill="#3B4547"/><rect x="-86" y="-126" width="172" height="62" rx="8" fill="#B9D3C8"/>`;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) s += `<rect x="${-84 + j * 60}" y="${-46 + i * 46}" width="48" height="36" rx="8" fill="${i === 3 && j === 2 ? P.laranja : '#56625F'}"/>`;
  return s + '</g>';
}
// Celular petróleo; `tela` recebe o conteúdo já posicionado em coordenadas da tela (0..w, 0..h).
export function celular(tela = '', { w = 440, h = 760 } = {}) {
  return `<g filter="url(#sb)"><rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="56" fill="${P.tela}"/><rect x="${-w / 2 + 18}" y="${-h / 2 + 18}" width="${w - 36}" height="${h - 36}" rx="42" fill="#1E5664"/><rect x="-60" y="${-h / 2 + 34}" width="120" height="14" rx="7" fill="${P.tela}"/><g transform="translate(${-w / 2 + 40} ${-h / 2 + 80})">${tela}</g></g>`;
}
// Linha de lista dentro da tela (largura útil ~360).
export function linhaLista(y, texto, { bola = '#5E8C96', tag = '', tagCor = P.turquesa, w = 360 } = {}) {
  return `<g transform="translate(0 ${y})"><rect width="${w}" height="74" rx="16" fill="#25687A"/><circle cx="40" cy="37" r="15" fill="${bola}"/><text x="72" y="47" font-family="${TXT}" font-weight="600" font-size="28" fill="${P.branco}">${esc(texto)}</text>${tag ? `<rect x="${w - 112}" y="20" width="96" height="34" rx="17" fill="${tagCor}"/><text x="${w - 64}" y="44" text-anchor="middle" font-family="${TXT}" font-weight="700" font-size="20" fill="${P.escuro}">${esc(tag)}</text>` : ''}</g>`;
}
export function balao(texto, { dir = 'e', w = null } = {}) {
  const ww = w || texto.length * 17 + 56; const x = dir === 'e' ? 0 : 360 - ww;
  return `<g><rect x="${x}" y="0" width="${ww}" height="62" rx="22" fill="${dir === 'e' ? P.branco : '#DCF5E9'}"/><text x="${x + 28}" y="41" font-family="${TXT}" font-weight="600" font-size="28" fill="${P.escuro}">${esc(texto)}</text></g>`;
}
export function notificacao(titulo_, sub) {
  return `<g filter="url(#sb)"><rect width="360" height="120" rx="22" fill="${P.branco}"/><rect x="20" y="24" width="56" height="56" rx="14" fill="${P.turquesa}"/><text x="92" y="54" font-family="${TXT}" font-weight="700" font-size="26" fill="${P.escuro}">${esc(titulo_)}</text><text x="92" y="88" font-family="${TXT}" font-size="24" fill="#5A6B6E">${esc(sub)}</text></g>`;
}
export function qrPix() {
  let s = `<g><rect width="260" height="300" rx="22" fill="${P.branco}"/>`;
  for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) if ((i * 7 + j * 5 + i * j) % 3 === 0 || (i < 3 && j < 3) || (i < 3 && j > 5) || (i > 5 && j < 3)) s += `<rect x="${32 + j * 22}" y="${28 + i * 22}" width="20" height="20" fill="${P.escuro}"/>`;
  return s + `<text x="130" y="276" text-anchor="middle" font-family="${TXT}" font-weight="700" font-size="24" fill="${P.escuro}">Pagar com Pix</text></g>`;
}
export const carimbo = (txt = 'PAGO') => `<g><rect x="-120" y="-50" width="240" height="100" rx="16" fill="none" stroke="${P.laranja}" stroke-width="10"/><text y="24" text-anchor="middle" font-family="${TIT}" font-weight="900" font-size="64" fill="${P.laranja}">${txt}</text></g>`;
export function certificado() {
  return `<g filter="url(#sb)"><rect x="-200" y="-140" width="400" height="280" rx="14" fill="#FFFDF8"/><rect x="-180" y="-120" width="360" height="240" rx="8" fill="none" stroke="${P.laranja}" stroke-width="5"/><text y="-50" text-anchor="middle" font-family="${TIT}" font-weight="900" font-size="34" fill="${P.escuro}">CERTIFICADO</text><rect x="-120" y="-20" width="240" height="12" rx="6" fill="#D9D2C5"/><rect x="-90" y="10" width="180" height="12" rx="6" fill="#D9D2C5"/><circle cx="110" cy="70" r="32" fill="${P.turquesa}"/></g>`;
}
export function medalha() {
  return `<g filter="url(#sb)"><path d="M-40 -120 L-10 -30 L10 -30 L40 -120 Z" fill="${P.coral}"/><circle cy="20" r="70" fill="${P.laranja}"/><circle cy="20" r="48" fill="none" stroke="#F09A2E" stroke-width="8"/><path d="M0 -8 L9 12 L30 14 L14 28 L19 50 L0 39 L-19 50 L-14 28 L-30 14 L-9 12 Z" fill="#F09A2E"/></g>`;
}
export function caixaProduto(label = 'KIMONO') {
  return `<g filter="url(#sb)"><path d="M-150 -60 L0 -120 L150 -60 L150 110 L0 170 L-150 110 Z" fill="#D9A866"/><path d="M-150 -60 L0 0 L150 -60" fill="none" stroke="#B9874A" stroke-width="6"/><path d="M0 0 L0 170" stroke="#B9874A" stroke-width="6"/><text x="-75" y="85" text-anchor="middle" transform="skewY(22) translate(0 30)" font-family="${TIT}" font-weight="900" font-size="30" fill="${P.escuro}">${esc(label)}</text></g>`;
}
export function kimono(cor = '#FFFFFF') {
  return `<g filter="url(#sb)"><path d="M-70 -150 L-150 -110 L-210 20 L-150 50 L-110 -30 L-110 160 L110 160 L110 -30 L150 50 L210 20 L150 -110 L70 -150 L0 -40 Z" fill="${cor}" stroke="#D5D0C8" stroke-width="4"/><path d="M-70 -150 L0 -40 L70 -150" fill="none" stroke="#D5D0C8" stroke-width="10"/><rect x="-112" y="20" width="224" height="30" fill="#2B5DA8"/><rect x="40" y="40" width="26" height="90" rx="6" fill="#2B5DA8"/></g>`;
}
export function botaoCTA(texto, { fs_ = 46 } = {}) {
  const w = texto.length * fs_ * 0.58 + 110;
  return `<g filter="url(#sb)"><rect x="${-w / 2}" y="-55" width="${w}" height="110" rx="55" fill="${P.laranja}"/><text y="${fs_ * 0.36}" text-anchor="middle" font-family="${TXT}" font-weight="700" font-size="${fs_}" fill="${P.escuro}">${esc(texto)}</text></g>`;
}
export const alerta = () => `<g><path d="M0 -60 L56 40 L-56 40 Z" fill="${P.coral}" stroke="${P.coral}" stroke-width="12" stroke-linejoin="round"/><rect x="-6" y="-28" width="12" height="40" rx="6" fill="${P.branco}"/><circle cy="26" r="7" fill="${P.branco}"/></g>`;
export const check = (cor = P.turquesa) => `<path d="M-22 0 L-6 16 L24 -18" fill="none" stroke="${cor}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>`;
export const xis = (cor = P.coral) => `<path d="M-18 -18 L18 18 M18 -18 L-18 18" fill="none" stroke="${cor}" stroke-width="10" stroke-linecap="round"/>`;

// Sombra barata para vídeo: troca o filtro (lento no librsvg) por uma cópia escura deslocada.
export function sombrasRapidas(svg) {
  const tag = '<g filter="url(#sb)">'; let out = '', i = 0;
  while (true) {
    const a = svg.indexOf(tag, i); if (a < 0) { out += svg.slice(i); break; }
    out += svg.slice(i, a);
    let k = a + tag.length, nivel = 1;
    const re = /<g[\s>]|<\/g>/g; re.lastIndex = k; let m;
    while (nivel && (m = re.exec(svg))) { nivel += m[0] === '</g>' ? -1 : 1; k = re.lastIndex; }
    const inner = sombrasRapidas(svg.slice(a + tag.length, k - 4));
    out += `<g class="sh" transform="translate(0 10)" opacity="0.16">${inner}</g><g>${inner}</g>`;
    i = k;
  }
  return out;
}
export const cssSombra = '<style>.sh *{fill:#0B2A31 !important;stroke:#0B2A31 !important}.sh image{opacity:0}</style>';
