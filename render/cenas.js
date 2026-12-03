// Transforma o plano de render (JSON validado por plano.js) em cenas desenháveis quadro a quadro.
import * as L from './lib.js';
const { P, pop } = L;

// Posições automáticas por quantidade de elementos (área visual entre o título e a legenda: y 640 a 1270).
const SLOTS = {
  1: [[540, 960]],
  2: [[340, 960], [760, 930]],
  3: [[330, 940], [790, 820], [760, 1140]],
  4: [[310, 860], [770, 820], [320, 1150], [770, 1140]],
  5: [[300, 840], [780, 800], [540, 1000], [300, 1170], [780, 1160]],
};
const COR = { turquesa: [P.turquesa, P.branco], laranja: [P.laranja, P.escuro], coral: [P.coral, P.branco], petroleo: ['#25687A', P.branco] };

function telaCelular(itens, t, at) {
  let y = 0, s = '';
  itens.forEach((i, k) => {
    const quando = at + 0.25 + k * 0.4;
    if (t < quando) { y += altura(i); return; }
    const op = L.easeOut(L.clamp((t - quando) / 0.25));
    let g = '';
    if (i.tipo === 'linha') g = L.linhaLista(0, i.texto, { bola: i.alerta ? P.coral : P.turquesa, tag: i.tag || '', tagCor: i.alerta ? P.coral : P.turquesa });
    else if (i.tipo === 'secao') g = `<text y="30" font-family="${L.TXT}" font-weight="700" font-size="28" fill="${P.laranja}">${L.esc(i.texto)}</text>`;
    else if (i.tipo === 'balao') g = L.balao(i.texto, { dir: i.lado === 'direita' ? 'd' : 'e' });
    else if (i.tipo === 'notificacao') g = L.notificacao(i.titulo, i.sub || '');
    else if (i.tipo === 'pix') g = `<g transform="translate(50 0)">${L.qrPix()}</g>`;
    else if (i.tipo === 'carimbo') g = `<g transform="translate(180 60)">${pop(t, quando, 0, 0, L.carimbo(i.texto).replace('font-size="64"', `font-size="${i.texto.length > 5 ? 44 : 64}"`), { flutua: false, rot: -8 })}</g>`;
    s += `<g opacity="${op}" transform="translate(0 ${y})">${g}</g>`;
    y += altura(i);
  });
  return s;
}
const altura = (i) => ({ linha: 92, secao: 44, balao: 84, notificacao: 140, pix: 320, carimbo: 130 }[i.tipo] || 90);

function desenhoElemento(e, t, at, [x, y], sozinho) {
  const rot = e.rot ?? 0;
  switch (e.tipo) {
    case 'postit': return pop(t, at, x, y, L.postit(e.texto, { w: e.texto.length > 8 ? 220 : 200, fs_: e.texto.length > 8 ? 28 : 34 }), { rot });
    case 'etiqueta': { const [c, tx] = COR[e.cor] || COR.turquesa; return pop(t, at, x, y, L.etiqueta(e.texto, c, tx), { rot }); }
    case 'caderno': return pop(t, at, x, y, `<g transform="scale(${sozinho ? 1 : 0.85})">${L.caderno([...e.linhas, '', '', ''].slice(0, Math.max(4, e.linhas.length)))}</g>`, { rot });
    case 'planilha': return pop(t, at, x, y, L.planilha({ w: sozinho ? 460 : 360, h: sozinho ? 380 : 300 }), { rot });
    case 'calculadora': return pop(t, at, x, y, L.calculadora(), { rot });
    case 'medalha': return pop(t, at, x, y, L.medalha(), { rot });
    case 'certificado': return pop(t, at, x, y, `<g transform="scale(${sozinho ? 1 : 0.8})">${L.certificado()}</g>`, { rot });
    case 'kimono': return pop(t, at, x, y, `<g transform="scale(${sozinho ? 1 : 0.8})">${L.kimono()}</g>`, { rot });
    case 'caixa': return pop(t, at, x, y, `<g transform="scale(${sozinho ? 1 : 0.85})">${L.caixaProduto(e.texto)}</g>`, { rot });
    case 'alerta': return pop(t, at, x, y, L.alerta(), { rot });
    case 'rabisco': return L.tracar(t, at, `M${x - 280} ${y + 180} C ${x - 160} ${y + 60}, ${x - 240} ${y - 120}, ${x - 80} ${y - 160} S ${x + 220} ${y + 20}, ${x + 300} ${y + 200}`, P.coral, 10);
    case 'check': return pop(t, at, x - 300, y - (e.itens.length - 1) * 70, e.itens.map((l, k) => `<g transform="translate(0 ${k * 140})"><circle r="44" fill="${P.turquesa}"/>${L.check(P.branco)}<text x="76" y="16" font-family="${L.TXT}" font-weight="700" font-size="48" fill="${P.branco}">${L.esc(l)}</text></g>`).join(''), { flutua: false });
    case 'celular': return pop(t, at, x, y, `<g transform="scale(0.82)">${L.celular(telaCelular(e.itens, t, at))}</g>`);
    default: return '';
  }
}

function cenaNormal(c) {
  // celular e check ocupam o centro; os demais vão para os slots
  const els = c.elementos;
  const slots = SLOTS[Math.min(5, els.length)] || SLOTS[5];
  return {
    fundo: c.fundo, titulo: c.titulo, fala: c.fala, capa: c.capa ? 1.8 : undefined,
    desenho: (t) => els.map((e, k) => {
      const centro = (e.tipo === 'celular' || e.tipo === 'check') && els.length <= 2 ? [e.tipo === 'celular' && els.length === 2 ? 600 : 540, 960] : slots[k];
      const pos = [e.x ?? centro[0], e.y ?? centro[1]];
      return desenhoElemento(e, t, e.em ?? 0.15 + k * 0.45, pos, els.length === 1);
    }).join(''),
  };
}

export function compilarCenas(plano) {
  return plano.cenas.map((c) => {
    if (c.tipo === 'virada') return { fundo: 'escuro', cortina: true, titulo: '', fala: c.fala, min: 3, desenho: (t) => (t < 0.45 ? '' : pop(t, 0.45, 540, 860, L.logo(0, -70, 640, 'branca'), { flutua: false })) };
    if (c.tipo === 'cta') {
      return {
        fundo: 'escuro', titulo: '', fala: c.fala, final: 2.2, min: 5,
        desenho: (t) => pop(t, 0.1, 540, 360, L.logo(0, 0, 520, 'branca'), { flutua: false })
          + (c.chamada ? pop(t, 0.6, 540, 760, `<text text-anchor="middle" font-family="${L.TIT}" font-weight="900" font-size="${c.chamada.length > 10 ? 96 : 120}" fill="${P.branco}">${L.esc(c.chamada)}</text>${c.chamada2 ? `<text y="110" text-anchor="middle" font-family="${L.TIT}" font-weight="900" font-size="${c.chamada2.length > 14 ? 64 : 80}" fill="${P.laranja}">${L.esc(c.chamada2)}</text>` : ''}`, { flutua: false }) : '')
          + pop(t, 1.4, 540, 1060, L.botaoCTA(c.botao, { fs_: c.botao.length > 26 ? 40 : 46 }), { flutua: false })
          + (c.apoio && t >= 1.9 ? `<text x="540" y="1180" text-anchor="middle" font-family="${L.TXT}" font-weight="600" font-size="36" fill="${P.branco}">${L.esc(c.apoio)}</text>` : '')
          + L.tracar(t, 2.2, 'M800 1110 C 900 1150, 930 1220, 880 1270', P.turquesa, 10),
      };
    }
    return cenaNormal(c);
  });
}
