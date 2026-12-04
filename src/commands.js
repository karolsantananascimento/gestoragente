import { store } from './store.js';
import { detectarFormato } from './formatos.js';
import { getCliente, createRequest, requestChanges, listItems, listRequests, planoSemanas, STATUS, parseWhen } from './content.js';

// Interpretador de comandos da caixa de diálogo (sem IA): entende pedidos comuns em português e age no sistema.
// Criar pauta vira um PEDIDO ao time (quem escreve a pauta é o Hugo); ajuste de criativo é aplicado direto no item.
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const RECIFE = 3 * 3600e3;
const DIAS = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
const ymd = (d) => d.toISOString().slice(0, 10);

export function findClientInText(text, fallback) {
  const t = norm(text);
  const hit = store.clientes().filter((c) => t.includes(norm(c.nome)) || t.includes(c.id.replace(/-/g, ' '))).sort((a, b) => b.nome.length - a.nome.length)[0];
  return hit || getCliente(fallback) || getCliente('');
}

// Todos os clientes citados (para pedidos como "crie um post para a Disco e para a Operizy").
export function findClientsInText(text) {
  const t = norm(text);
  const hits = store.clientes().filter((c) => t.includes(norm(c.nome)) || t.includes(c.id.replace(/-/g, ' ')));
  return hits.filter((a) => !hits.some((b) => b !== a && b.nome.length > a.nome.length && norm(b.nome).includes(norm(a.nome))));
}

export function findDate(text) {
  const t = norm(text);
  const hojeRecife = new Date(Date.now() - RECIFE);
  let m = t.match(/\b(20\d\d)-(\d\d)-(\d\d)\b/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(20\d\d|\d\d))?\b/);
  if (m) {
    let y = m[3] ? Number(m[3].length === 2 ? '20' + m[3] : m[3]) : hojeRecife.getUTCFullYear();
    const d = new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[1])));
    if (!m[3] && d < new Date(hojeRecife.toISOString().slice(0, 10))) d.setUTCFullYear(y + 1);
    return ymd(d);
  }
  if (/\bamanha\b/.test(t)) { const d = new Date(hojeRecife); d.setUTCDate(d.getUTCDate() + 1); return ymd(d); }
  const w = t.match(/\b(domingo|segunda|terca|quarta|quinta|sexta|sabado)\b/);
  if (w) {
    const d = new Date(hojeRecife); const alvo = DIAS.indexOf(w[1]);
    d.setUTCDate(d.getUTCDate() + (((alvo - d.getUTCDay() + 7) % 7) || 7));
    return ymd(d);
  }
  return '';
}

const findChannels = (text) => {
  const t = norm(text); const out = [];
  if (/insta/.test(t)) out.push('instagram');
  if (/facebook|\bface\b/.test(t)) out.push('facebook');
  if (/linkedin/.test(t)) out.push('linkedin');
  if (/tiktok|tik tok/.test(t)) out.push('tiktok');
  if (/\bblog\b/.test(t)) out.push('blog');
  if (/youtube|shorts/.test(t)) out.push('youtube');
  if (/display|banner|google ads/.test(t)) out.push('google_ads');
  if (/reddit/.test(t) && !out.includes('reddit')) out.push('reddit');
  return out;
};

const titleOf = (c) => `"${c.titulo}" (${STATUS[c.status]}, id ${c.id})`;

function findItem(text, cliente) {
  const pool = listItems(null, cliente.id).filter((c) => ['em_arte', 'em_video', 'ajustes', 'aguardando_aprovacao'].includes(c.status));
  const t = norm(text);
  const byId = pool.find((c) => t.includes(c.id.toLowerCase()));
  if (byId) return { item: byId };
  const scored = pool.map((c) => ({ c, s: norm(c.titulo).split(/\W+/).filter((w) => w.length > 3 && t.includes(w)).length })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  if (scored.length && (scored.length === 1 || scored[0].s > scored[1].s)) return { item: scored[0].c };
  if (pool.length === 1) return { item: pool[0] };
  const ord = /primeir/.test(t) ? 0 : /segund/.test(t) ? 1 : /terceir/.test(t) ? 2 : -1;
  if (ord >= 0 && pool.slice().sort((a, b) => String(a.data_publicacao).localeCompare(String(b.data_publicacao)))[ord]) return { item: pool.slice().sort((a, b) => String(a.data_publicacao).localeCompare(String(b.data_publicacao)))[ord] };
  return { pool };
}

export function runCommand({ texto, cliente: clienteRef, by }) {
  const raw = String(texto || '').trim();
  const t = norm(raw);
  if (!t) return { handled: false };
  const cliente = findClientInText(raw, clienteRef);
  if (!cliente) return { handled: false };

  const querCriar = /\b(cri\w+|faz\w*|prepar\w+|mont\w+|ger\w+|escrev\w+|quero|preciso|bora|sugir\w+|plane\w+)\b/.test(t) && /\b(pauta|post|posts|conteudo|carrossel|reels|story|stories|legenda|video|videos|banner|banners|laminas?|slides)\b/.test(t);
  // mudança numa peça existente: verbo de ajuste + algo da peça. Pedido claro de peça NOVA ("crie", "3 posts") é pauta.
  const querAjustar = /\b(ajust\w+|corrij\w+|corrig\w+|troc\w+|mud\w+|refa\w+|refaz\w*|alter\w+|melhor\w+|deix\w+|coloqu\w+|tir\w+|remov\w+|inclu\w+|adicion\w+|aument\w+|diminu\w+|substitu\w+|revis\w+|encurt\w+)\b/.test(t) && /\b(arte|criativo|capa|imagem|foto|post|pauta|slide|laminas?|titulo|cor|legenda|texto|fundo|fonte|logo|carrossel|video|reels|roteiro|story)\b/.test(t);
  const criaNova = /\b(crie|criem|criar|cria|produz[ae]?|produzir|gere|gerar|faca mais|mais um|mais uma)\b/.test(t) || /\b\d+\s+(posts?|carross\w+|reels|stor\w+|pautas?|videos?)\b/.test(t);
  // só recusa quando a mensagem é mesmo para aprovar/publicar ("ajuste o post agendado" é ajuste, não aprovação)
  if (/\b(aprov[ae]\w*|publiqu\w+|publicar|agende|agendar)\b/.test(t) && !querCriar && !querAjustar) {
    return { handled: true, reply: 'Aprovar e publicar só acontece no botão "Aprovar…" da aba Conteúdo, por uma administradora. Posso pedir ajustes ou criar novas pautas por aqui.' };
  }

  // ajustar criativo
  if (querAjustar && !criaNova) {
    const nota = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1).trim() : raw;
    const f = findItem(raw, cliente);
    if (!f.item) {
      const lista = (f.pool || []).map((c) => `• ${titleOf(c)}`).join('\n');
      return { handled: true, reply: f.pool?.length ? `Qual criativo de ${cliente.nome}? Repita o comando citando o título ou o id:\n${lista}` : `${cliente.nome} não tem criativos para ajustar agora (só dá antes da aprovação).` };
    }
    const r = requestChanges(f.item.id, nota, by);
    if (r.error) return { handled: true, reply: r.error };
    return { handled: true, ajuste: f.item.id, cliente_id: cliente.id, reply: `Ajuste registrado em ${titleOf(f.item)}: "${nota}".` };
  }

  // listar / status
  if (/\b(list\w+|mostr\w+|quais|status|resumo|situacao|como esta)\b/.test(t) && /\b(pauta|pendente|aprova\w*|plano|semana|squad|fila|posts?)\b/.test(t)) {
    const por = (s) => listItems(s, cliente.id).length;
    const ped = listRequests('aberto', cliente.id).length;
    const falta = planoSemanas(2, cliente.id).reduce((a, w) => a + w.faltam, 0);
    return { handled: true, reply: `${cliente.nome}: ${ped} pedido(s) aberto(s) · ${por('em_arte')} em arte · ${por('em_video')} em vídeo · ${por('ajustes')} em ajustes · ${por('aguardando_aprovacao')} aguardando aprovação · ${por('aprovado') + por('agendado')} aprovados/agendados · ${falta} post(s) faltando para a meta das próximas 2 semanas (${cliente.meta_semanal}/semana).` };
  }

  // criar pauta
  if (/\b(pauta|post|posts|conteudo|carrossel|reels|story|stories|legenda|campanha de conteudo|video|videos|banner|banners|laminas?|slides)\b/.test(t) && /\b(cri\w+|faz\w*|fac\w+|prepar\w+|mont\w+|ger\w+|escrev\w+|produz\w+|desenvolv\w+|quero|preciso|necessito|bora|sugir\w+|planej\w+)\b/.test(t) || /^pauta\b/.test(t)) {
    const canais = findChannels(raw); const data = findDate(raw);
    const fmt = detectarFormato(raw);
    const alvos = findClientsInText(raw); const lista = alvos.length > 1 ? alvos : [cliente];
    const pedidos = []; const erros = [];
    for (const c of lista) {
      const r = createRequest({ cliente: c.id, texto: raw, canais, formato_midia: fmt || undefined, data_publicacao: data }, by);
      if (r.error) erros.push(`${c.nome}: ${r.error}`); else pedidos.push(r.pedido);
    }
    if (!pedidos.length) return { handled: true, reply: erros.join(' ') };
    const nomes = pedidos.map((p) => getCliente(p.cliente_id)?.nome).join(', ');
    let reply = `Pedido registrado para ${nomes}${data ? ` (data sugerida ${data.split('-').reverse().join('/')})` : ''}.`;
    if (erros.length) reply += ` Não deu para: ${erros.join(' ')}`;
    if (/\b(agend\w+|aprov\w+|publiqu\w+)\b/.test(t)) reply += ' O agendamento só acontece depois da aprovação humana no botão da aba Conteúdo.';
    return { handled: true, pedidos, pedido: pedidos[0], cliente_id: pedidos[0].cliente_id, reply };
  }
  return { handled: false };
}

// Chat livre: "crie 3 posts…", "faça um carrossel…", "preciso de um reels…" é PEDIDO de produção, não conversa.
// Assim o time entra em produção na hora (fila do Hugo), em vez de a IA só responder sem registrar nada.
// Fica de fora o que é tráfego pago (campanha, anúncio, orçamento, público) e pergunta ("como…", "o que…").
const RE_PRODUCAO = /\b(cri[ae]r?|cria|fa[çc]a|fazer|faz|ger[ae]r?|gera|produz[ae]?|produzir|mont[ae]r?|prepar[ae]r?|escrev[ae]r?|quero|preciso)\b[\s\S]{0,80}?\b(posts?|carross(?:el|[eé]is)|reels?|stor(?:y|ies)|pautas?|artes?|v[ií]deos?|legendas?|conte[uú]dos?|banners?|criativos?|publica[çc](?:ão|ões))\b/i;
const RE_NAO_PRODUCAO = /\b(campanhas?|an[uú]ncios?|or[çc]amentos?|p[uú]blicos?|lances?|cpc|cpm|roas)\b|^\s*(como|o que|qual|quais|por que|porque|quando|quanto|onde)\b/i;
export const pareceProducao = (t) => RE_PRODUCAO.test(String(t || '')) && !RE_NAO_PRODUCAO.test(String(t || ''));
