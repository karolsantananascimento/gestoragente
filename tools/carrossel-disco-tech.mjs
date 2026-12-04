// Carrosséis da frente TECH da Disco no padrão do briefing: 1080x1350 (4:5), UMA imagem por lâmina, margem 60 px,
// contador "01 / 08" no topo, rótulo "( 03 · TECH )", só o roxo #9E6DD8 como sinal, capa e CTA em grafite #131313,
// miolo alternando grafite (cards #1E1E1E) e off-white #F1F0EC (cards brancos, cantos 26 px), título Anton caixa-alta.
// Renderiza com o Chrome/Edge instalado (headless), sem dependência nova.
// Uso: node tools/carrossel-disco-tech.mjs <roteiro.json> <pasta-de-saída>
//   roteiro.json: [{ "titulo": "...", "texto": "...", "tema": "escuro|claro", "visual": "orbita|rede|grade|esfera|disco|movimento|funil|aneis", "capa"?: true, "cta"?: "Chame a gente no direct" }]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.join(aqui, '..');
const [, , arqRoteiro, pastaSaida] = process.argv;
if (!arqRoteiro || !pastaSaida) { console.error('Uso: node tools/carrossel-disco-tech.mjs <roteiro.json> <pasta-de-saída>'); process.exit(1); }
const LAMINAS = JSON.parse(fs.readFileSync(arqRoteiro, 'utf8'));
const OUT = path.resolve(pastaSaida); fs.mkdirSync(OUT, { recursive: true });
const N = LAMINAS.length;

const ROXO = '#9E6DD8', ROXO_TXT = '#B58FE4', GRAFITE = '#131313', CARD_ESC = '#1E1E1E', OFF = '#F1F0EC';
const font = (f) => `data:font/woff2;base64,${fs.readFileSync(path.join(aqui, 'fonts', f)).toString('base64')}`;
// Logo: versão branca com pingo roxo (no claro, grafite com pingo roxo)
const logoBase = fs.readFileSync(path.join(raiz, 'public/brand/disco-logo-branco-verde.svg'), 'utf8').replace(/<\?xml[^>]*>|<!DOCTYPE[^>]*>/g, '')
  .replace(/fill:rgb\(115,206,18\)/g, `fill:${ROXO}`).replace(/width="100%" height="100%"/, 'width="100%" height="100%" preserveAspectRatio="xMinYMin meet"');
const logo = (claro) => (claro ? logoBase.replace(/fill:white/g, `fill:${GRAFITE}`) : logoBase);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const CSS = `
@font-face{font-family:Anton;src:url(${font('anton-latin-400-normal.woff2')});}
@font-face{font-family:Inter;font-weight:400;src:url(${font('inter-latin-400-normal.woff2')});}
@font-face{font-family:Inter;font-weight:500;src:url(${font('inter-latin-500-normal.woff2')});}
@font-face{font-family:Inter;font-weight:700;src:url(${font('inter-latin-700-normal.woff2')});}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1080px;height:1350px;overflow:hidden}
body{display:flex;flex-direction:column;padding:60px;gap:0;font-family:Inter,sans-serif;position:relative}
.escuro{background:${GRAFITE};color:#F4F3EF}.claro{background:${OFF};color:${GRAFITE}}
.mono{font-family:'JetBrains Mono',Consolas,monospace;letter-spacing:.16em;text-transform:uppercase}
.topo{display:flex;justify-content:space-between;align-items:flex-start;height:96px}
.logo{width:150px;height:46px}
.rot{margin-top:14px;font-size:20px}
.escuro .rot{color:${ROXO_TXT}}.claro .rot{color:${GRAFITE};opacity:.65}
.cont{font-size:26px}
.tit{font-family:Anton;text-transform:uppercase;line-height:.95;letter-spacing:.004em;margin-top:44px}
.vis{flex:1;position:relative;min-height:0;margin:24px 0}
.vis svg{position:absolute;inset:0;width:100%;height:100%}
.card{border-radius:26px;padding:38px 44px;font:400 34px/1.38 Inter}
.escuro .card{background:${CARD_ESC};color:#E9E7E1}.claro .card{background:#fff;color:${GRAFITE}}
.base{display:flex;justify-content:space-between;align-items:center;font-size:24px}
.escuro .base .sw{color:${ROXO_TXT}}
.pilula{display:inline-flex;align-items:center;gap:18px;background:${ROXO};color:${GRAFITE};font:700 34px Inter;padding:26px 46px;border-radius:999px;margin-top:28px;align-self:flex-start}
`;

// ---------- formas (SVG 960 x 600, ajustado ao espaço livre) ----------
const DEFS = (claro) => `<defs>
<pattern id="ret" width="14" height="14" patternUnits="userSpaceOnUse"><circle cx="7" cy="7" r="3.2" fill="${GRAFITE}" opacity=".55"/></pattern>
<pattern id="retc" width="14" height="14" patternUnits="userSpaceOnUse"><circle cx="7" cy="7" r="3" fill="${claro ? GRAFITE : '#F4F3EF'}" opacity="${claro ? '.18' : '.22'}"/></pattern>
<radialGradient id="luz" cx="35%" cy="30%" r="70%"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".9"/></radialGradient>
<mask id="meia"><rect width="960" height="600" fill="url(#luz)"/></mask>
</defs>`;
const cinza = (claro) => (claro ? '#C9C7C1' : '#5E5E5B');
const linha = (claro) => (claro ? 'rgba(19,19,19,.35)' : 'rgba(244,243,239,.32)');
const discoRoxo = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${ROXO}"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#ret)" mask="url(#meia)"/>`;
const pontos = (x, y, w, h, claro) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#retc)"/>`;

const VISUAIS = {
  // capa: discos cinza orbitando um disco roxo central (quem dirige)
  orbita: (c) => { const cx = 640, cy = 300; const d = [[0, 230, 150, 26], [55, 230, 150, 18], [120, 230, 150, 30], [200, 230, 150, 20], [260, 230, 150, 24], [320, 230, 150, 16], [30, 300, 230, 14], [160, 300, 230, 22], [240, 300, 230, 16]];
    return `${pontos(0, 380, 300, 200, c)}<ellipse cx="${cx}" cy="${cy}" rx="230" ry="150" fill="none" stroke="${linha(c)}" stroke-width="2"/><ellipse cx="${cx}" cy="${cy}" rx="300" ry="230" fill="none" stroke="${linha(c)}" stroke-width="1.5" stroke-dasharray="3 9"/>${discoRoxo(cx, cy, 120)}${d.map(([a, rx, ry, r]) => { const t = a * Math.PI / 180; return `<circle cx="${(cx + rx * Math.cos(t)).toFixed(1)}" cy="${(cy + ry * Math.sin(t)).toFixed(1)}" r="${r}" fill="${cinza(c)}"/>`; }).join('')}`; },
  // agentes (discos pequenos) ligados por tracejado ao disco central (estrategista)
  rede: (c) => { const cx = 600, cy = 300; const n = [[330, 120, 30], [470, 60, 22], [800, 90, 28], [880, 300, 24], [800, 500, 30], [560, 560, 22], [360, 470, 26], [270, 300, 20]];
    return `${pontos(0, 40, 220, 160, c)}${n.map(([x, y]) => `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="${linha(c)}" stroke-width="2.5" stroke-dasharray="4 10"/>`).join('')}${discoRoxo(cx, cy, 110)}${n.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${cinza(c)}"/>`).join('')}`; },
  // discos se multiplicando em grade, um fora do alinhamento (erro em escala)
  grade: (c) => { let s = ''; for (let l = 0; l < 6; l++) for (let k = 0; k < 11; k++) { const x = 60 + k * 84, y = 60 + l * 92; if (l === 3 && k === 7) continue; s += `<circle cx="${x}" cy="${y}" r="${l < 2 && k > 8 ? 14 : 22}" fill="${cinza(c)}" opacity="${(0.35 + k / 16).toFixed(2)}"/>`; }
    return s + `<circle cx="${60 + 7 * 84 + 34}" cy="${60 + 3 * 92 + 40}" r="30" fill="${ROXO}"/>`; },
  // esfera em retícula (o que está mudando)
  esfera: (c) => `${pontos(560, 30, 360, 160, c)}<circle cx="560" cy="320" r="240" fill="${cinza(c)}"/><circle cx="560" cy="320" r="240" fill="url(#ret)" mask="url(#meia)"/><circle cx="790" cy="150" r="60" fill="${ROXO}"/><ellipse cx="560" cy="320" rx="330" ry="110" fill="none" stroke="${linha(c)}" stroke-width="2" transform="rotate(-14 560 320)"/>`,
  // movimento: discos que avançam até o roxo (execução andando sozinha; o que muda é a direção)
  movimento: (c) => `${[0, 1, 2, 3].map((i) => `<circle cx="${130 + i * 150}" cy="330" r="${40 + i * 18}" fill="${cinza(c)}" opacity="${0.35 + i * 0.18}"/>`).join('')}${discoRoxo(800, 330, 140)}<line x1="40" y1="520" x2="920" y2="520" stroke="${linha(c)}" stroke-width="2" stroke-dasharray="4 10"/>`,
  // funil: muitos discos convergindo num ponto (o gargalo saiu da produção)
  funil: (c) => { let s = ''; const alvo = [760, 300]; const pts = [[80, 80], [150, 200], [90, 330], [170, 470], [300, 110], [280, 540], [380, 260], [420, 420], [240, 330]];
    for (const [x, y] of pts) s += `<line x1="${x}" y1="${y}" x2="${alvo[0]}" y2="${alvo[1]}" stroke="${linha(c)}" stroke-width="1.5" stroke-dasharray="3 9"/>`;
    for (const [x, y] of pts) s += `<circle cx="${x}" cy="${y}" r="20" fill="${cinza(c)}"/>`;
    return s + discoRoxo(alvo[0], alvo[1], 150); },
  // anéis: o que vale desenvolver (camadas em volta do núcleo)
  aneis: (c) => `${pontos(30, 380, 280, 200, c)}${[260, 200, 140].map((r, i) => `<circle cx="640" cy="300" r="${r}" fill="none" stroke="${linha(c)}" stroke-width="${2 + i}" ${i === 0 ? 'stroke-dasharray="4 10"' : ''}/>`).join('')}${discoRoxo(640, 300, 80)}<circle cx="640" cy="40" r="20" fill="${cinza(c)}"/><circle cx="840" cy="430" r="26" fill="${cinza(c)}"/><circle cx="430" cy="440" r="16" fill="${cinza(c)}"/>`,
  // última: um disco só, formando um
  disco: (c) => `${pontos(40, 40, 300, 180, c)}${discoRoxo(640, 300, 230)}<circle cx="640" cy="300" r="280" fill="none" stroke="${linha(c)}" stroke-width="2" stroke-dasharray="4 10"/>`,
};

function lamina(l, i) {
  const claro = l.tema === 'claro';
  const n = (x) => String(x).padStart(2, '0');
  const len = l.titulo.length;
  const fs_ = len <= 14 ? 200 : len <= 24 ? 164 : len <= 36 ? 132 : len <= 52 ? 116 : 104;
  const vis = (VISUAIS[l.visual] || VISUAIS.disco)(claro);
  return `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body class="${l.tema}">
<div class="topo"><div><div class="logo">${logo(claro)}</div><div class="mono rot">( 03 · TECH )</div></div><div class="mono cont">${n(i + 1)} / ${n(N)}</div></div>
<div class="tit" style="font-size:${fs_}px">${esc(l.titulo)}</div>
<div class="vis"><svg viewBox="0 0 960 600" preserveAspectRatio="xMidYMid meet">${DEFS(claro)}${vis}</svg></div>
${l.capa ? `<div class="base mono"><span>@agencia.disco</span><span class="sw">Deslize →</span></div>` : l.texto ? `<div class="card">${esc(l.texto)}</div>` : ''}
${l.cta ? `<div class="pilula">${esc(l.cta)} <span>→</span></div>` : ''}
</body></html>`;
}

const navegador = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
if (!navegador) throw new Error('Chrome ou Edge não encontrado.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'carrossel-'));
for (let i = 0; i < N; i++) {
  const n = String(i + 1).padStart(2, '0');
  const h = path.join(tmp, `l${n}.html`); const png = path.join(tmp, `l${n}.png`);
  fs.writeFileSync(h, lamina(LAMINAS[i], i));
  execFileSync(navegador, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', `--user-data-dir=${path.join(tmp, 'perfil')}`, '--window-size=1080,1350', '--virtual-time-budget=3000', `--screenshot=${png}`, 'file:///' + h.replace(/\\/g, '/')], { stdio: 'ignore', timeout: 60000 });
  const out = path.join(OUT, `lamina-${n}.jpg`);
  await sharp(png).resize(1080, 1350, { fit: 'cover', position: 'top' }).jpeg({ quality: 92, mozjpeg: true }).toFile(out);
  const m = await sharp(out).metadata();
  console.log(`${out}  ${m.width}x${m.height}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
