// Locução gratuita. Motores:
// - piper: código aberto, roda em qualquer máquina (GitHub Actions, Docker). PIPER_BIN + PIPER_MODEL (.onnx).
// - windows: voz do Windows (Microsoft Maria), só no PC com Windows.
// - nenhuma: vídeo sem voz (só trilha e legenda); o tempo de cada cena é estimado pelo texto.
// TTS_MOTOR escolhe; sem ele: piper se PIPER_MODEL existir, windows no Windows, senão nenhuma.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function motorTTS() {
  const m = (process.env.TTS_MOTOR || '').toLowerCase();
  if (m) return m;
  if (process.env.PIPER_MODEL && fs.existsSync(process.env.PIPER_MODEL)) return 'piper';
  if (process.platform === 'win32') return 'windows';
  return 'nenhuma';
}

// Duração de um WAV PCM (segundos).
export function duracaoWav(f) {
  const b = fs.readFileSync(f); const br = b.readUInt32LE(28); let o = 12;
  while (o + 8 <= b.length) { const id = b.toString('ascii', o, o + 4), sz = b.readUInt32LE(o + 4); if (id === 'data') return Math.min(sz, b.length - o - 8) / br; o += 8 + sz; }
  return 0;
}

// Gera o WAV da fala. Devolve a duração em segundos (0 = sem áudio).
export function falar(texto, saida, motor = motorTTS()) {
  if (motor === 'nenhuma') return 0;
  if (motor === 'piper') {
    const bin = process.env.PIPER_BIN || 'piper';
    const r = spawnSync(bin, ['--model', process.env.PIPER_MODEL, '--output_file', saida, '--length_scale', process.env.PIPER_RITMO || '0.92', '--sentence_silence', '0.1'], { input: texto, encoding: 'utf8' });
    if (r.status !== 0 || !fs.existsSync(saida)) throw new Error(`Piper falhou: ${(r.stderr || r.error?.message || '').slice(-300)}`);
    return duracaoWav(saida);
  }
  if (motor === 'windows') {
    const ps1 = path.join(path.dirname(saida), 'tts.ps1');
    fs.writeFileSync(ps1, "param([string]$t,[string]$o)\nAdd-Type -AssemblyName System.Speech\n$s=New-Object System.Speech.Synthesis.SpeechSynthesizer\n$v=$s.GetInstalledVoices()|?{$_.VoiceInfo.Culture.Name -eq 'pt-BR'}|select -First 1\nif($v){$s.SelectVoice($v.VoiceInfo.Name)}\n$s.Rate=2\n$s.SetOutputToWaveFile($o)\n$s.Speak($t)\n$s.Dispose()\n");
    const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-t', texto, '-o', saida], { encoding: 'utf8' });
    if (r.status !== 0 || !fs.existsSync(saida)) throw new Error(`Voz do Windows falhou: ${(r.stderr || '').slice(-300)}`);
    return duracaoWav(saida);
  }
  throw new Error(`Motor de voz desconhecido: ${motor}`);
}

// Sem voz: estima o tempo de leitura (cerca de 2,7 palavras por segundo).
export const tempoLeitura = (texto) => Math.max(1.2, texto.split(/\s+/).filter(Boolean).length / 2.7);
