// Motor de render: plano (JSON) -> MP4 9:16 com locução, legenda palavra por palavra e trilha leve.
// Precisa de ffmpeg no PATH (ou FFMPEG_BIN). Os quadros são SVG desenhados pelo sharp, em paralelo.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import * as L from './lib.js';
import { compilarCenas } from './cenas.js';
import { falar, motorTTS, tempoLeitura } from './tts.js';

const { P } = L;
const W = 1080, H = 1920;
const FF = process.env.FFMPEG_BIN || 'ffmpeg';

export function ffmpegDisponivel() { try { return spawnSync(FF, ['-version']).status === 0; } catch { return false; } }

// Um quadro em SVG (exportado para prévias e testes).
export function quadroSVG(c, tc, { escala = 1 } = {}) {
  const escuro = c.fundo === 'escuro';
  let corpo = L.fundo(W, H, c.fundo);
  if (c.cortina) {
    const p = L.easeOut(L.clamp(tc / 0.55));
    corpo = `${L.fundo(W, H, 'creme')}<clipPath id="cp"><rect width="${W * p}" height="${H}"/></clipPath><g clip-path="url(#cp)">${L.fundo(W, H, 'escuro')}</g>`;
  }
  corpo += L.titulo(c.titulo, { W, y: 330, cor: escuro ? P.branco : P.escuro, t: tc });
  corpo += c.desenho(tc, c.dur);
  corpo += L.legenda(c.palavras || [], tc, { escuro, y: 1300 });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(W * escala)}" height="${Math.round(H * escala)}" viewBox="0 0 ${W} ${H}">${L.cssSombra}${L.sombrasRapidas(corpo)}</svg>`;
}

// renderizar({ plano, saida, logo, cliente, fps, escala, voz, progresso }) -> { duracao, capa }
export async function renderizar({ plano, saida, logo, cliente = '', fps = 30, escala = 1, voz = motorTTS(), progresso = () => {} }) {
  if (!ffmpegDisponivel()) throw new Error('ffmpeg não encontrado. Instale o ffmpeg (ou defina FFMPEG_BIN).');
  await L.carregarLogo(logo, cliente);
  const cenas = compilarCenas(plano);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-render-'));
  try {
    // 1) locução e tempos de cada cena
    let t = 0; const faixas = [];
    for (const [i, c] of cenas.entries()) {
      const wav = path.join(dir, `cena${i}.wav`);
      const d = falar(c.fala, wav, voz) || tempoLeitura(c.fala);
      const respiro = 0.15;
      c.ini = t;
      c.dur = Math.max(c.min ?? 1.6, respiro + d + 0.25) + (c.final ?? 0);
      c.palavras = L.tempos(c.fala, respiro, respiro + d);
      if (fs.existsSync(wav)) faixas.push({ wav, ini: t + respiro });
      t += c.dur;
    }
    const total = t;
    progresso({ etapa: 'voz', duracao: total });

    // 2) áudio: voz + trilha suave (acordes) com fade e respiro final em silêncio
    const audio = path.join(dir, 'audio.m4a');
    const notas = [[261.63, 329.63, 392.0], [220.0, 261.63, 329.63], [174.61, 220.0, 261.63], [196.0, 246.94, 293.66]];
    const expr = notas.map((ac, k) => `(${ac.map((f) => `sin(2*PI*${f}*t)`).join('+')})*(between(mod(t,8),${k * 2},${k * 2 + 2}))`).join('+');
    const trilha = `aevalsrc='0.035*(${expr})*(0.6+0.4*sin(2*PI*2*t))':s=48000:d=${(total - 2).toFixed(2)},afade=t=in:d=1,afade=t=out:st=${Math.max(0, total - 3.5).toFixed(2)}:d=1.5,apad,atrim=0:${total.toFixed(2)}[mus]`;
    let filtro, ins = [];
    if (faixas.length) {
      ins = faixas.flatMap((f) => ['-i', f.wav]);
      const dl = faixas.map((f, k) => `[${k}]adelay=${Math.round(f.ini * 1000)}|${Math.round(f.ini * 1000)},apad[v${k}]`).join(';');
      filtro = `${dl};${faixas.map((_, k) => `[v${k}]`).join('')}amix=inputs=${faixas.length}:normalize=0,atrim=0:${total.toFixed(2)},volume=1.6[voz];${trilha};[voz][mus]amix=inputs=2:normalize=0[out]`;
    } else filtro = `${trilha};[mus]anull[out]`;
    const ra = spawnSync(FF, ['-y', '-loglevel', 'error', ...ins, '-filter_complex', filtro, '-map', '[out]', '-ac', '2', '-ar', '48000', '-c:a', 'aac', '-b:a', '160k', audio], { encoding: 'utf8' });
    if (ra.status !== 0) throw new Error(`ffmpeg (áudio) falhou: ${(ra.stderr || '').slice(-300)}`);

    // 3) quadros em paralelo, enviados em ordem para o ffmpeg
    const w = Math.round(W * escala / 2) * 2, h = Math.round(H * escala / 2) * 2;
    const enc = spawn(FF, ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-r', String(fps), '-i', '-', '-i', audio, '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '20', '-c:a', 'copy', '-shortest', '-movflags', '+faststart', saida], { stdio: ['pipe', 'ignore', 'pipe'] });
    let errEnc = ''; enc.stderr.on('data', (d) => { errEnc += d; });
    const fim = new Promise((ok) => enc.on('close', ok));
    const nq = Math.round(total * fps);
    const lote = Math.max(2, Math.min(8, os.cpus().length));
    const capaCena = cenas.find((c) => c.capa) || cenas[0];
    const capaQ = Math.round((capaCena.ini + (capaCena.capa || 1.8)) * fps);
    let capa = null;
    const svgDo = (q) => { const tg = q / fps; const c = cenas.find((x) => tg >= x.ini && tg < x.ini + x.dur) || cenas.at(-1); return quadroSVG(c, tg - c.ini, { escala }); };
    for (let q0 = 0; q0 < nq; q0 += lote) {
      const qs = []; for (let q = q0; q < Math.min(nq, q0 + lote); q++) qs.push(q);
      const bufs = await Promise.all(qs.map((q) => L.sharp(Buffer.from(svgDo(q))).removeAlpha().raw().toBuffer()));
      for (const b of bufs) if (!enc.stdin.write(b)) await new Promise((ok) => enc.stdin.once('drain', ok));
      if (!capa && capaQ >= q0 && capaQ < q0 + lote) capa = await L.sharp(Buffer.from(svgDo(capaQ))).jpeg({ quality: 88 }).toBuffer();
      if (q0 % (lote * 20) === 0) progresso({ etapa: 'quadros', feito: q0, total: nq });
    }
    enc.stdin.end();
    const code = await fim;
    if (code !== 0) throw new Error(`ffmpeg (vídeo) falhou: ${errEnc.slice(-300)}`);
    return { duracao: total, capa, voz };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
