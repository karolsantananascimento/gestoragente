// Triagem do prompt: a mensagem escrita no painel vai para a IA, que separa o que é PEDIDO DE PAUTA, o que é AJUSTE numa
// peça existente e o que é só conversa. Com isso o time age sozinho a partir de um prompt livre ("faça 2 carrosséis
// para a Ju sobre X e, no post de sexta da Disco, troque o fundo para preto"), sem depender de palavras exatas,
// de citar o título certo da peça ou de repetir o comando. Sem IA (ou se ela falhar), quem chama usa as regras fixas.
import * as gerente from './ia/gerente.js';
import { chamarIA } from './agent.js';
import { store } from './store.js';
import { FORMATOS } from './formatos.js';
import { getCliente, listItems, STATUS } from './content.js';

const AJUSTAVEIS = ['em_arte', 'em_video', 'ajustes', 'aguardando_aprovacao'];
const TRAVADOS = ['aprovado', 'agendado', 'publicado'];

const FERRAMENTA = {
  name: 'encaminhar_ao_time',
  description: 'Encaminha a mensagem da usuária ao time de conteúdo: pedidos de pautas novas e ajustes em peças existentes. Uma mensagem pode ter vários pedidos e vários ajustes ao mesmo tempo.',
  input_schema: {
    type: 'object',
    properties: {
      pedidos: { type: 'array', description: 'Peças NOVAS a produzir. Um item por formato/tema diferente; quantidade no campo quantidade.', items: { type: 'object', properties: {
        cliente_id: { type: 'string', description: 'id do cliente (da lista CLIENTES).' },
        texto: { type: 'string', description: 'Instrução completa para o redator, com TODOS os detalhes que a usuária deu (tema, tom, referências, texto obrigatório, lâminas, CTA). Não resuma nem invente.' },
        formato_midia: { type: 'string', enum: Object.keys(FORMATOS) },
        quantidade: { type: 'integer', minimum: 1, maximum: 20 },
        data_publicacao: { type: 'string', description: 'AAAA-MM-DD, só se a usuária indicou data/dia.' },
        canais: { type: 'array', items: { type: 'string', enum: ['instagram', 'facebook', 'linkedin', 'tiktok', 'youtube', 'blog', 'google_ads', 'reddit'] } },
      }, required: ['cliente_id', 'texto', 'formato_midia', 'quantidade'] } },
      ajustes: { type: 'array', description: 'Mudanças em peças que JÁ existem (lista PEÇAS).', items: { type: 'object', properties: {
        item_id: { type: 'string', description: 'id exato da peça (da lista PEÇAS).' },
        instrucao: { type: 'string', description: 'O que mudar, com as palavras e detalhes da usuária (lâmina, texto exato, cor).' },
      }, required: ['item_id', 'instrucao'] } },
      conversa: { type: 'boolean', description: 'true quando a mensagem é pergunta, conversa, pedido de relatório ou tráfego pago (campanhas, anúncios, orçamento): nada a produzir nem ajustar.' },
      duvida: { type: 'string', description: 'Só quando é IMPOSSÍVEL agir sem perguntar (ex.: ajuste que serve igualmente para várias peças e nada no texto as diferencia). Preferir sempre decidir.' },
    },
    required: ['pedidos', 'ajustes', 'conversa'],
  },
};

const resumoPeca = (c) => ({ id: c.id, cliente: c.cliente_id, titulo: c.titulo, status: c.status, formato: c.formato_midia || c.formato, data: String(c.data_publicacao || '').slice(0, 10),
  laminas: (c.slides || []).slice(0, 10).map((s, i) => `${i + 1}. ${String(s.titulo || '').slice(0, 60)}`), texto_arte: String(c.texto_arte || '').slice(0, 80) });

// Peças que a IA pode citar: as que aceitam ajuste (e, para ela explicar, as já aprovadas/agendadas) do cliente em foco e
// dos clientes citados na mensagem. Limitado para o prompt não crescer sem controle.
function pecasDoContexto(clientes) {
  const ids = new Set(clientes.map((c) => c.id));
  return listItems().filter((c) => ids.has(c.cliente_id) && !c.arquivado && [...AJUSTAVEIS, 'aprovado', 'agendado'].includes(c.status))
    .sort((a, b) => String(b.data_publicacao || '').localeCompare(String(a.data_publicacao || ''))).slice(0, 60);
}

export async function triar({ texto, cliente }) {
  if (!gerente.algumDisponivel()) return null;
  const foco = getCliente(cliente);
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const citados = store.clientes().filter((c) => !c.arquivado && norm(texto).includes(norm(c.nome)));
  const alvo = [...new Map([...(foco ? [foco] : []), ...citados].map((c) => [c.id, c])).values()];
  const pecas = pecasDoContexto(alvo.length ? alvo : store.clientes());
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
  // system em duas partes (o gerente de IA usa [fixa, variável]): regras fixas (vão para o cache) e o contexto do momento
  const sys = [[
    'Você é a coordenação de um time de marketing (Hugo escreve as pautas, Luiz faz as artes, Vítor os vídeos). Leia a mensagem da usuária e encaminhe TUDO o que ela pede, sem perguntar o que dá para decidir sozinha. Responda só chamando encaminhar_ao_time.',
    'Regras: (1) Peça nova vira pedido; mudança numa peça existente vira ajuste com o id certo da lista PEÇAS (identifique pela descrição, tema, data, formato ou posição: "o carrossel de sexta", "a lâmina 3 do tarô"). (2) Cliente: o citado na mensagem; se nenhum, o CLIENTE EM FOCO. (3) Formato: carrossel=ig_carrossel, post/arte=ig_feed, story=ig_story, reels=reels, vídeo do TikTok=tiktok, shorts=yt_shorts; sem indicação, ig_feed. (4) Quantidade: o número pedido ("3 posts" = 3); sem número, 1. (5) Datas relativas ("sexta", "amanhã") viram AAAA-MM-DD a partir de HOJE. (6) Copie para texto/instrucao os detalhes da usuária sem resumir. (7) Pergunta, relatório, conversa ou tráfego pago: conversa=true e listas vazias. (8) Aprovar e publicar não são com você: ignore esse trecho (a aprovação é humana, no botão).',
  ].join('\n\n'), [
    `HOJE: ${hoje}. CLIENTE EM FOCO: ${foco ? `${foco.nome} (id ${foco.id})` : 'nenhum'}.`,
    `CLIENTES: ${JSON.stringify(store.clientes().filter((c) => !c.arquivado).map((c) => ({ id: c.id, nome: c.nome })))}`,
    `PEÇAS (status ${AJUSTAVEIS.join(', ')} aceitam ajuste; aprovado/agendado não): ${JSON.stringify(pecas.map(resumoPeca)).slice(0, 14000)}`,
  ].join('\n')];
  let res;
  try {
    res = await chamarIA({ complexidade: 'medio', max_tokens: 3000, system: sys, tools: [FERRAMENTA], messages: [{ role: 'user', content: String(texto).slice(0, 8000) }] }, { origem: 'triagem', cliente: foco?.id });
  } catch (e) { store.log({ type: 'triagem_erro', erro: String(e.message || e).slice(0, 200) }); return null; }
  const d = res?.content?.find((b) => b.type === 'tool_use' && b.name === 'encaminhar_ao_time')?.input;
  if (!d) return null;
  return validar(d, pecas);
}

// Confere o que a IA devolveu: cliente e peça têm de existir; peça aprovada/agendada não aceita ajuste (vai como aviso).
export function validar(d, pecas = listItems()) {
  const porId = new Map(pecas.map((p) => [p.id, p]));
  const pedidos = []; const ajustes = []; const avisos = [];
  for (const p of Array.isArray(d.pedidos) ? d.pedidos : []) {
    const cl = getCliente(p.cliente_id);
    if (!cl) { avisos.push(`Cliente "${p.cliente_id}" não encontrado: pedido ignorado.`); continue; }
    const fm = FORMATOS[p.formato_midia] ? p.formato_midia : 'ig_feed';
    const qtd = Math.min(20, Math.max(1, Number(p.quantidade) || 1));
    let texto = String(p.texto || '').trim();
    if (texto.length < 8) continue;
    // a quantidade precisa estar no texto: é por ele que o time confere se o pedido foi atendido por completo
    if (qtd > 1 && !new RegExp(`\\b${qtd}\\b`).test(texto)) texto = `${qtd} peças (${FORMATOS[fm].nome}): ${texto}`;
    const data = /^\d{4}-\d{2}-\d{2}$/.test(p.data_publicacao || '') ? p.data_publicacao : '';
    pedidos.push({ cliente_id: cl.id, texto, formato_midia: fm, quantidade: qtd, data_publicacao: data, canais: Array.isArray(p.canais) ? p.canais : [] });
  }
  for (const a of Array.isArray(d.ajustes) ? d.ajustes : []) {
    const it = porId.get(String(a.item_id || '').trim()) || store.getContent(String(a.item_id || '').trim());
    const instrucao = String(a.instrucao || '').trim();
    if (!it || !instrucao) { avisos.push('Não identifiquei a peça de um dos ajustes.'); continue; }
    if (TRAVADOS.includes(it.status)) { avisos.push(`"${it.titulo}" já está ${STATUS[it.status] || it.status}: não aceita ajuste por aqui. Para mudar, cancele o agendamento na aba Conteúdo e peça de novo.`); continue; }
    if (!AJUSTAVEIS.includes(it.status)) { avisos.push(`"${it.titulo}" está ${STATUS[it.status] || it.status} e não aceita ajuste.`); continue; }
    const ja = ajustes.find((x) => x.item_id === it.id);
    if (ja) ja.instrucao += ` | ${instrucao}`; else ajustes.push({ item_id: it.id, titulo: it.titulo, instrucao });
  }
  return { pedidos, ajustes, avisos, conversa: !!d.conversa && !pedidos.length && !ajustes.length, duvida: String(d.duvida || '').trim() };
}
