import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { store } from './store.js';

// Segundo cérebro do time: um cofre Obsidian em cerebro/ (notas .md com cabeçalho e links [[nota]]).
// - Skills: conhecimento fixo de cada agente, versionado no código. No prompt vai só o ÍNDICE (nome + uma linha);
//   o texto inteiro só é lido quando a tarefa pede (cerebro_ler). Assim cada chamada à IA leva poucos tokens.
// - Memórias: aprendizados por cliente gravados pelos agentes (cerebro_lembrar) e pelos ajustes pedidos nos cards.
//   Ficam no banco (sobrevivem a deploys) e podem ser baixadas para o cofre (scripts/baixar-cerebro.js).

const DIR = process.env.CEREBRO_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cerebro');
const MAX_MEMORIAS = 2000;

const semAcento = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const slug = (t) => semAcento(t).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

function frontmatter(txt) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(txt);
  if (!m) return { meta: {}, corpo: txt };
  const meta = {};
  for (const linha of m[1].split(/\r?\n/)) {
    const k = /^([\w-]+):\s*(.*)$/.exec(linha);
    if (!k) continue;
    let v = k[2].trim();
    if (/^\[.*\]$/.test(v)) v = v.slice(1, -1).split(',').map((x) => x.trim()).filter(Boolean);
    meta[k[1]] = v;
  }
  return { meta, corpo: txt.slice(m[0].length) };
}

let notas = null;
function carregar() {
  if (notas) return notas;
  notas = [];
  const andar = (d) => {
    let itens = [];
    try { itens = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of itens) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!e.name.startsWith('.')) andar(p); continue; }
      if (!e.name.endsWith('.md')) continue;
      const { meta, corpo } = frontmatter(fs.readFileSync(p, 'utf8'));
      const nome = meta.nome || e.name.replace(/\.md$/, '');
      notas.push({ nome, tipo: meta.tipo || 'nota', agente: meta.agente || '', descricao: meta.descricao || '', tags: [].concat(meta.tags || []), caminho: path.relative(DIR, p).replace(/\\/g, '/'), corpo: corpo.trim() });
    }
  };
  andar(DIR);
  return notas;
}
export const recarregarCerebro = () => { notas = null; return carregar().length; };

export const skills = (agente) => carregar().filter((n) => n.tipo === 'skill' && (!agente || n.agente === agente || n.agente === 'todos'));

// Índice enxuto para o prompt: uma linha por skill. Estável entre chamadas (bom para o cache de prompt).
export function indiceSkills(agente) {
  const l = skills(agente);
  if (!l.length) return '';
  const linhas = l.map((n) => `- ${n.nome}${agente ? '' : ` (${n.agente})`}: ${n.descricao}`).join('\n');
  return `SEGUNDO CÉREBRO (skills do time). Quando a tarefa bater com uma skill, leia antes com cerebro_ler(nome). Para preferências e aprendizados de um cliente use cerebro_buscar(cliente). Quando aprender algo novo sobre um cliente (preferência, proibição, o que funcionou), grave com cerebro_lembrar.\n${linhas}`;
}

const memorias = () => store.bag('cerebro').memorias;
const nomeCliente = (ref) => (ref ? store.cliente(ref)?.nome || String(ref) : '');
const idCliente = (ref) => (ref ? store.cliente(ref)?.id || slug(ref) : '');

export function lerNota(nome) {
  const alvo = slug(String(nome || '').replace(/^\[\[|\]\]$/g, ''));
  const n = carregar().find((x) => slug(x.nome) === alvo || slug(x.caminho.replace(/\.md$/, '')) === alvo);
  if (n) return { status: 'ok', nome: n.nome, agente: n.agente, caminho: n.caminho, texto: n.corpo };
  const m = memorias().find((x) => x.id === nome || slug(x.titulo) === alvo);
  if (m) return { status: 'ok', nome: m.titulo, tipo: 'memoria', cliente: nomeCliente(m.cliente), texto: m.texto };
  return { status: 'erro', erro: `Nota "${nome}" não encontrada. Use cerebro_buscar.` };
}

export function buscar(q, { cliente, agente, limite = 6 } = {}) {
  const termos = semAcento(q).split(/\W+/).filter((t) => t.length > 2);
  const cid = idCliente(cliente);
  const pontua = (campos) => termos.reduce((s, t) => s + campos.reduce((a, [txt, peso]) => a + (semAcento(txt).includes(t) ? peso : 0), 0), 0);
  const res = [];
  for (const n of carregar()) {
    if (agente && n.agente && n.agente !== agente && n.agente !== 'todos') continue;
    const s = pontua([[n.nome, 3], [n.descricao, 2], [n.tags.join(' '), 2], [n.corpo, 1]]);
    if (s) res.push({ s, tipo: n.tipo, nome: n.nome, agente: n.agente, resumo: n.descricao });
  }
  for (const m of memorias()) {
    if (cid && m.cliente !== cid) continue;
    const s = (cid ? 2 : 0) + pontua([[m.titulo, 3], [(m.tags || []).join(' '), 2], [m.texto, 1]]);
    if (s) res.push({ s, tipo: 'memoria', nome: m.titulo, cliente: nomeCliente(m.cliente), resumo: m.texto.slice(0, 300), em: m.em });
  }
  return res.sort((a, b) => b.s - a.s).slice(0, limite).map(({ s, ...r }) => r);
}

export function memoriasDoCliente(cliente, limite = 15) {
  const cid = idCliente(cliente);
  return memorias().filter((m) => m.cliente === cid).slice(0, limite).map((m) => ({ titulo: m.titulo, texto: m.texto, em: m.em, por: m.por }));
}

export function lembrar({ cliente, titulo, texto, tags, agente }, por = 'sistema') {
  const t = String(texto || '').trim();
  if (!t) return { status: 'erro', erro: 'Escreva o aprendizado em texto.' };
  const m = { id: crypto.randomBytes(6).toString('hex'), cliente: idCliente(cliente), titulo: String(titulo || t).trim().slice(0, 80), texto: t.slice(0, 1500), tags: [].concat(tags || []).slice(0, 8), agente: agente || '', por, em: new Date().toISOString() };
  const lista = memorias();
  // não repete o mesmo aprendizado
  if (lista.some((x) => x.cliente === m.cliente && semAcento(x.texto) === semAcento(m.texto))) return { status: 'ok', repetida: true };
  lista.unshift(m);
  if (lista.length > MAX_MEMORIAS) lista.length = MAX_MEMORIAS;
  store.touch();
  return { status: 'ok', memoria: { id: m.id, titulo: m.titulo } };
}

// Exporta as memórias como notas do Obsidian: memoria/<cliente>/<data>-<titulo>.md, com link para o cliente.
export function exportarMemorias() {
  return memorias().map((m) => {
    const cli = nomeCliente(m.cliente) || 'geral';
    const nome = `${m.em.slice(0, 10)}-${slug(m.titulo) || m.id}`;
    const conteudo = `---\ntipo: memoria\nnome: ${nome}\ncliente: ${cli}\nagente: ${m.agente || ''}\nem: ${m.em}\ntags: [${(m.tags || []).join(', ')}]\n---\n# ${m.titulo}\n\n${m.texto}\n\nCliente: [[${slug(cli)}]] · gravado por ${m.por}\n`;
    return { caminho: `memoria/${slug(cli)}/${nome}.md`, conteudo };
  });
}

export const cerebroResumo = () => ({ skills: skills().length, notas: carregar().length, memorias: memorias().length, pasta: DIR });

// Ferramentas dos agentes (todas internas: nada é gasto nem publicado).
export const cerebroTools = [
  {
    name: 'cerebro_ler', risk: 'read', agent: 'todos',
    description: 'Lê uma nota do segundo cérebro (skill ou memória) pelo nome, ex.: "legenda-que-converte". Use antes de tarefas que batem com uma skill do índice.',
    params: { nome: { type: 'string', desc: 'Nome da nota (como aparece no índice de skills)', required: true } },
    handler: async ({ nome }) => lerNota(nome),
  },
  {
    name: 'cerebro_buscar', risk: 'read', agent: 'todos',
    description: 'Busca no segundo cérebro por palavras: skills do time e memórias (aprendizados e ajustes já pedidos). Passe cliente para ver só o que vale para ele.',
    params: { busca: { type: 'string', desc: 'Palavras-chave (ex.: "carrossel tom de voz")', required: true }, cliente: { type: 'string', desc: 'Cliente (opcional)' } },
    handler: async ({ busca, cliente }) => {
      const r = buscar(busca, { cliente });
      return { status: 'ok', resultados: r, memorias_recentes: cliente && !r.some((x) => x.tipo === 'memoria') ? memoriasDoCliente(cliente, 5) : undefined };
    },
  },
  {
    name: 'cerebro_lembrar', risk: 'read', agent: 'todos',
    description: 'Grava um aprendizado no segundo cérebro (preferência ou proibição do cliente, o que funcionou, o que não funcionou). Curto e objetivo.',
    params: { cliente: { type: 'string', desc: 'Cliente a que o aprendizado se refere' }, titulo: { type: 'string', desc: 'Título curto' }, texto: { type: 'string', desc: 'O aprendizado', required: true }, tags: { type: 'string[]', desc: 'Tags (opcional)' } },
    handler: async (a) => lembrar(a, 'agente'),
  },
];
