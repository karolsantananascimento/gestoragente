// Traz as memórias que os agentes gravaram no servidor para o cofre local (cerebro/memoria), para ver no Obsidian.
// Uso: GESTOR_URL=https://gestoragente.onrender.com GESTOR_TOKEN=<token do painel> node scripts/baixar-cerebro.js
// O token é o mesmo do login no painel (no navegador: localStorage "tk").
import fs from 'node:fs';
import path from 'node:path';

const base = (process.env.GESTOR_URL || 'http://localhost:3000').replace(/\/$/, '');
const token = process.env.GESTOR_TOKEN;
if (!token) { console.error('Defina GESTOR_TOKEN (token de administradora do painel).'); process.exit(1); }
const r = await fetch(`${base}/api/cerebro/exportar`, { headers: { authorization: `Bearer ${token}` } });
if (!r.ok) { console.error(`Falhou: HTTP ${r.status}`); process.exit(1); }
const { arquivos } = await r.json();
const raiz = path.resolve('cerebro');
let n = 0;
for (const a of arquivos) {
  const destino = path.resolve(raiz, a.caminho);
  if (!destino.startsWith(path.join(raiz, 'memoria'))) continue; // só grava dentro de cerebro/memoria
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, a.conteudo);
  n++;
}
console.log(`${n} memória(s) gravada(s) em cerebro/memoria.`);
