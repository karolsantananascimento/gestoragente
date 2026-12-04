import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { agentTools, callTool } from './tools.js';
import { toJsonSchema } from './schema.js';
import { pendingActions } from './guardrails.js';
import { store } from './store.js';
import { formatosGuia } from './formatos.js';
import { listItems, kitCompleto, listRequests, planoSemanas, submitArt, editItem, ehVideo, pautasNoPedido, conferirPedido } from './content.js';
export { pautasNoPedido };
import { gerarImagem } from './images.js';
import { indiceSkills, memoriasDoCliente } from './cerebro.js';
import { limiteIA } from './saas/uso.js';
import { rotinaLiberada } from './saas/assinaturas.js';
import { projetoDoCliente } from './saas/tenants.js';
import * as gerente from './ia/gerente.js';
import { clienteClaude, recursosAnthropic } from './ia/adaptadores.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const prompt = (n) => fs.readFileSync(path.join(here, '..', 'prompts', `${n}.md`), 'utf8');
const masterPrompt = () => `${prompt('master')}\n\n---\n${prompt('time')}\n\n---\nFORMATOS QUE O TIME DOMINA (siga o formato marcado no pedido; consulte formatos_ver para detalhes):\n${formatosGuia()}`;

const sessions = new Map(); // sessionId -> messages[]
const MAX_TURNS = 10;       // iterações de ferramenta por mensagem
const MAX_HISTORY = 40;     // mensagens mantidas por sessão

// Cliente do SDK da Anthropic (usado só pelo teste de prontidão). As chamadas de geração passam pelo gerente de provedores.
export const anthropic = () => clienteClaude();

const toolDefs = agentTools.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: toJsonSchema(t.params || {}),
}));

// --- Economia de tokens ---
// 1) Cache de prompt (Anthropic): ferramentas + prompt fixo ficam no cache; o que muda vai num bloco separado.
// 2) Esforço de raciocínio configurável (AI_EFFORT / AI_EFFORT_AUTO; padrão "medium").
// 3) Busca de ferramentas no chat (Anthropic): só as ferramentas do núcleo vão completas.
// 4) Skills do segundo cérebro entram só como índice; o texto é lido quando a tarefa pede (cerebro_ler).
// 5) Resultados de ferramenta cortados em AI_TOOL_RESULT_MAX caracteres.
// 6) Roteamento por complexidade: tarefa simples vai para o modelo econômico de cada provedor (src/ia/gerente.js).
// Os recursos exclusivos da Anthropic ficam no adaptador dela; nos outros provedores a chamada vai sem eles.
const RESULT_MAX = Number(process.env.AI_TOOL_RESULT_MAX || 12000);
const EFFORT_CHAT = process.env.AI_EFFORT || 'medium';
const EFFORT_AUTO = process.env.AI_EFFORT_AUTO || 'medium';
const MODEL_AUTO = process.env.ANTHROPIC_MODEL_AUTO || config.model;

// Toda chamada à IA passa por aqui → gerente de provedores (fallback, disjuntor, orçamento e registro de custo por projeto).
export async function chamarIA({ model = config.model, complexidade, system, tools, messages, max_tokens = 8000, effort, buscaFerramentas = false, cache = false }, { origem = 'chat', cliente } = {}) {
  return gerente.gerar({ model, complexidade, system, tools, messages, max_tokens, effort, buscaFerramentas, cache }, { origem, cliente });
}
export const recursosIA = () => ({ ...recursosAnthropic(), esforco_chat: EFFORT_CHAT, esforco_auto: EFFORT_AUTO, modelo: config.model, modelo_auto: MODEL_AUTO, resultado_max: RESULT_MAX, provedores: gerente.estado().provedores.map((p) => ({ id: p.id, situacao: p.situacao, modelos: p.modelos })) });
const resultado = (out) => JSON.stringify(out).slice(0, RESULT_MAX);
const msgLimite = (l) => `O teto de IA do mês foi atingido (US$ ${l.usado_usd.toFixed(2)} de US$ ${l.teto_usd}). Aumente o teto (AI_MONTHLY_CAP_USD ou o plano) para continuar.`;

// Prompt do chat em duas partes: a fixa (vai para o cache) e a que muda (data e cliente em foco).
const sistemaEstavel = () => {
  const modo = config.dryRun
    ? 'MODO SIMULAÇÃO: nenhuma alteração será feita nas contas reais, mesmo após aprovação.'
    : 'MODO REAL: ações aprovadas alteram contas reais.';
  const tetos = `Tetos ativos: orçamento diário máx. R$ ${config.caps.maxDailyBudgetBRL}, aumento máx. +${config.caps.maxBudgetIncreasePct}% por ação, até ${config.caps.maxActivationsPerDay} ativações/dia.`;
  return `${masterPrompt()}\n\n---\n${indiceSkills()}\n\n---\n${modo} ${tetos}${recursosAnthropic().buscaFerramentas ? '\nNem todas as ferramentas aparecem de início: para anúncios (Google, Meta, LinkedIn), vendas/leads, agendamento e vídeo, procure a ferramenta com a busca de ferramentas antes de dizer que não consegue.' : ''}`;
};
function sistemaVolatil(clienteNome = '') {
  const hoje = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Recife', dateStyle: 'full' });
  return `Hoje é ${hoje}.${clienteNome ? `\nCliente em foco no painel: ${clienteNome}. Para pautas, pedidos e artes use sempre cliente="${clienteNome}" (a menos que a usuária cite outro) e siga o kit de marca dele (marca_ver).` : ''}`;
}

// Automação: o Hugo (IA do próprio servidor) atende os pedidos abertos de um cliente criando as pautas.
// Só usa ferramentas de equipe (nada de anúncios, nada de aprovação). A arte continua com o Luiz no Canva (conector do Claude).
const TEAM_AUTO = ['formatos_ver', 'conteudo_revisar', 'hugo_atualizar_pauta', 'pedidos_listar', 'marca_ver', 'fontes_listar', 'conteudo_listar', 'hugo_criar_pauta', 'time_proximas_tarefas', 'cerebro_ler', 'cerebro_buscar', 'cerebro_lembrar'];
const autoDefs = toolDefs.filter((t) => TEAM_AUTO.includes(t.name));
const running = new Set();
// A automação roda com QUALQUER provedor de IA configurado (Anthropic, OpenAI ou Gemini), não só com a Anthropic.
export const autoDisponivel = () => gerente.algumConfigurado();
// Estado da IA para o painel: vem do gerente de provedores (disjuntores), não de um único erro guardado em memória.
export const iaStatus = { get erro() { return gerente.algumDisponivel() ? '' : gerente.motivoIndisponivel(); },
  // compatibilidade: zerar o erro (iaStatus.erro = '') fecha os disjuntores de todos os provedores
  set erro(v) { if (!v) for (const id of gerente.IDS) gerente.resetar(id); },
  at: 0 };
export const msgIA = (e) => gerente.mensagemErro(e);
export const marcarIA = () => {}; // compatibilidade: o gerente registra sucesso e falha de cada provedor sozinho
// "Com problema" = há provedor configurado, mas nenhum disponível agora (todos sem crédito, chave recusada ou fora do ar).
export const iaComProblema = () => gerente.algumConfigurado() && !gerente.algumDisponivel();
export const autoRodando = (id) => running.has(id);
// Previsão de quando a rodada fica pronta: média real das últimas rodadas (tempo por pauta, já com o criativo);
// sem histórico, usa uma estimativa inicial. É previsão, não garantia: depende da API da IA e da geração de imagem.
const execucoes = new Map(); // clienteId -> { inicio, pautas, pronto_em }
// A rodada tem duas fases: o texto (Hugo, todas as pautas numa conversa) e as artes (OpenAI, IMG_PARALELO por vez).
// Cada fase usa a própria média real; rodadas antigas sem a medida separada do texto ficam fora da média do texto.
const SEG_TEXTO_POR_PAUTA_INICIAL = 12, SEG_FIXOS = 15, SEG_IMAGEM_INICIAL = 80;
function segundosTextoPorPauta() {
  const r = store.audit().filter((a) => a.type === 'auto_hugo' && a.ms_texto > 0 && a.pautas_criadas > 0).slice(0, 10);
  if (!r.length) return { seg: SEG_TEXTO_POR_PAUTA_INICIAL, n: 0 };
  const seg = r.reduce((t, a) => t + Math.max(0, a.ms_texto / 1000 - SEG_FIXOS) / a.pautas_criadas, 0) / r.length;
  return { seg: Math.min(300, Math.max(5, Math.round(seg))), n: r.length };
}
function segundosPorImagem() {
  const ms = store.audit().filter((a) => a.type === 'auto_criativos').flatMap((a) => (a.resultados || []).filter((x) => x.status === 'ok' && x.ms > 0).map((x) => x.ms)).slice(0, 10);
  return ms.length ? { seg: Math.round(ms.reduce((t, x) => t + x, 0) / ms.length / 1000), n: ms.length } : { seg: SEG_IMAGEM_INICIAL, n: 0 };
}
// Quantas pautas a rodada vai criar (pedidos abertos + o que falta da meta) e quando deve terminar (texto + artes).
// Conta todas as pautas como imagem (vídeo não gera arte aqui), então erra para mais, não para menos.
export function estimarRodada(clienteId, { completarMeta = false } = {}) {
  const pedidos = listRequests('aberto', clienteId).length;
  const meta = completarMeta ? planoSemanas(2, clienteId).reduce((a, w) => a + w.faltam, 0) : 0;
  const pedidosMulti = listRequests('aberto', clienteId).reduce((t, p) => t + pautasNoPedido(p.texto), 0);
  const pautas = pedidosMulti + meta;
  const tx = segundosTextoPorPauta(); const im = segundosPorImagem();
  const comArte = !!config.openaiKey && !config.dryRun;
  const lotes = comArte ? Math.ceil(pautas / IMG_PARALELO) : 0;
  // cada lote paralelo leva um pouco mais que a média de uma imagem (a mais lenta do lote define o fim)
  const totalSeg = pautas ? SEG_FIXOS + pautas * tx.seg + lotes * Math.round(im.seg * 1.1) : 0;
  const base = tx.n || im.n ? `média real (${tx.n} rodada(s) de texto, ${im.n} imagem(ns))` : 'estimativa inicial';
  return { pedidos, meta, pautas, minutos: Math.max(1, Math.ceil(totalSeg / 60)), pronto_em: new Date(Date.now() + totalSeg * 1000).toISOString(), base };
}
export const execucaoDe = (id) => execucoes.get(id) || null;
// Previsão só do criativo (rascunho sem IA de texto): média real das últimas imagens geradas; sem histórico, estimativa inicial.
export function previsaoCriativo() {
  const ms = store.audit().filter((a) => a.type === 'auto_criativos').flatMap((a) => (a.resultados || []).filter((x) => x.status === 'ok' && x.ms > 0).map((x) => x.ms)).slice(0, 10);
  const seg = ms.length ? Math.round(ms.reduce((t, x) => t + x, 0) / ms.length / 1000) : 90;
  return { pautas: 1, minutos: Math.max(1, Math.ceil(seg / 60)), pronto_em: new Date(Date.now() + seg * 1000).toISOString(), base: ms.length ? `média das últimas ${ms.length} imagem(ns)` : 'estimativa inicial' };
}
// Roda todos os clientes com kit completo (uso: início do servidor e rotina diária).
export async function rodarTodos(opts) {
  const out = [];
  for (const c of store.clientes()) {
    if (c.arquivado) continue; // cliente arquivado fica fora das rodadas automáticas
    if (opts?.completarMeta && !rotinaLiberada(c.id)) { out.push({ cliente: c.nome, status: 'fora_da_assinatura' }); continue; } // assinatura bloqueada ou sem saldo no mês
    out.push({ cliente: c.nome, ...(await atenderPedidos(c.id, opts)) });
  }
  return out;
}

export async function atenderPedidos(clienteId, { completarMeta = false } = {}) {
  if (!gerente.algumConfigurado()) return { status: 'sem_chave' };
  if (running.has(clienteId)) return { status: 'ja_rodando' };
  const cl = store.cliente(clienteId);
  if (!cl) return { status: 'erro', erro: 'Cliente não encontrado.' };
  if (!kitCompleto(cl.marca)) return { status: 'bloqueado', motivo: `O kit de marca de ${cl.nome} está incompleto (identidade, tom de voz, estilo visual e estilo de comunicação). Preencha na aba Marca.` };
  const faltam = completarMeta ? planoSemanas(2, clienteId).reduce((a, w) => a + w.faltam, 0) : 0;
  if (!listRequests('aberto', clienteId).length && !faltam) return { status: 'nada_a_fazer' };
  const lim = limiteIA(projetoDoCliente(clienteId) || undefined);
  if (!lim.ok) return { status: 'limite', erro: msgLimite(lim) };
  running.add(clienteId);
  const t0 = Date.now();
  { const e = estimarRodada(clienteId, { completarMeta }); execucoes.set(clienteId, { inicio: new Date(t0).toISOString(), pautas: e.pautas, pronto_em: e.pronto_em, minutos: e.minutos, base: e.base }); }
  const antes = listItems(null, clienteId).length;
  const idsAntes = new Set(listItems(null, clienteId).map((i) => i.id));
  const pedidosDaRodada = listRequests('aberto', clienteId).map((p) => p.id);
  try {
    const hoje = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Recife', dateStyle: 'full' });
    const sys = `${prompt('hugo')}\n\n---\n${prompt('marketing')}\n\n---\n${prompt('squad')}\n\nVocê é o Hugo rodando automaticamente dentro do sistema. FORMATOS QUE VOCÊ DOMINA: respeite o formato_midia marcado em cada pedido (passe formato_midia e tamanhos em hugo_criar_pauta e escreva texto e briefing nas medidas e regras do formato; consulte formatos_ver):\n${formatosGuia()}\n Use só as ferramentas disponíveis. Nunca aprove nem publique nada.\n\n---\n${indiceSkills('hugo')}`;
    const mems = memoriasDoCliente(cl.id, 12);
    const aprendizados = mems.length ? `\n\nAPRENDIZADOS DESTE CLIENTE (segundo cérebro: ajustes que ele já pediu e preferências; respeite em todas as pautas):\n${mems.map((m) => `- ${m.texto}`).join('\n')}` : '';
    const history = [{ role: 'user', content: `Atenda agora TODOS os pedidos abertos do cliente "${cl.nome}": chame pedidos_listar (cliente) e marca_ver; se houver fontes_de_pauta chame fontes_listar; para cada pedido crie a pauta com hugo_criar_pauta (cliente, pedido_id, canais, data_publicacao no formato AAAA-MM-DDTHH:MM em horário de Recife, formato, legenda completa com CTA e hashtags no tom do cliente, briefing_arte detalhado e, nas peças de imagem, texto_arte com o texto exato que vai escrito na arte). Se o pedido não trouxer data, use as datas sugeridas de time_proximas_tarefas.${completarMeta ? ' Depois, chame time_proximas_tarefas (cliente) e crie também as pautas que faltam para bater a meta semanal, nas datas sugeridas, sem repetir temas já existentes (conteudo_listar).' : ''} Ao final responda com uma linha por pauta criada.${aprendizados}` }];
    const rodar = async (voltas) => {
      for (let turn = 0; turn < voltas; turn++) {
        const res = await chamarIA({ model: MODEL_AUTO, max_tokens: 8000, system: [sys, `Hoje é ${hoje}.`], tools: autoDefs, messages: history, effort: EFFORT_AUTO }, { origem: 'auto_hugo', cliente: clienteId });
        history.push({ role: 'assistant', content: res.content });
        if (res.stop_reason === 'pause_turn') continue;
        const uses = res.content.filter((b) => b.type === 'tool_use');
        if (res.stop_reason !== 'tool_use' || !uses.length) break;
        const results = [];
        for (const u of uses) {
          const out = TEAM_AUTO.includes(u.name) ? await callTool(u.name, u.input, 'auto:hugo') : { status: 'erro', erro: 'Ferramenta não permitida na automação.' };
          results.push({ type: 'tool_result', tool_use_id: u.id, content: resultado(out) });
        }
        history.push({ role: 'user', content: results });
      }
    };
    await rodar(14);
    // CONFERÊNCIA (double check): algum pedido desta rodada ficou sem atender ou com peças faltando? O Hugo completa agora,
    // sem esperar a rotina do dia seguinte e sem ninguém precisar pedir de novo.
    const faltando = listRequests('aberto', clienteId).filter((p) => pedidosDaRodada.includes(p.id));
    if (faltando.length) {
      const txt = `CONFERÊNCIA DO SISTEMA: estes pedidos ainda não foram atendidos por completo. Crie AGORA as pautas que faltam com hugo_criar_pauta, passando o pedido_id de cada um e seguindo exatamente o que foi pedido (formato, quantidade, tema e data):\n${faltando.map((p) => `- pedido_id ${p.id}: faltam ${Math.max(1, pautasNoPedido(p.texto) - (p.itens || []).length)} peça(s). Pedido: "${String(p.texto).slice(0, 600)}"`).join('\n')}`;
      const ult = history[history.length - 1];
      if (ult.role === 'user') ult.content = [...(Array.isArray(ult.content) ? ult.content : [{ type: 'text', text: ult.content }]), { type: 'text', text: txt }];
      else history.push({ role: 'user', content: txt });
      store.log({ type: 'auto_conferencia', cliente: clienteId, faltando: faltando.map((p) => p.id) });
      await rodar(8);
    }
    for (const id of pedidosDaRodada) { const c = conferirPedido(id); if (c) store.updatePedido(id, { conferencia: c }); }
    const criadas = listItems(null, clienteId).length - antes;
    const msTexto = Date.now() - t0;
    marcarIA(null);
    const novos = listItems(null, clienteId).filter((i) => !idsAntes.has(i.id)).map((i) => i.id);
    const criativos = await criarCriativos(novos);
    // registra a duração total (texto + criativos) para melhorar a previsão das próximas rodadas
    store.log({ type: 'auto_hugo', cliente: clienteId, pautas_criadas: criadas, ms: Date.now() - t0, ms_texto: msTexto });
    return { status: 'ok', criadas, criativos };
  } catch (e) {
    store.log({ type: 'auto_hugo_erro', cliente: clienteId, erro: String(e.message).slice(0, 200), codigo: e.code || null });
    // Sem IA disponível ou teto atingido: a tarefa NÃO é descartada; quem chamou (a fila) a guarda para depois.
    if (e.code === 'sem_ia') return { status: 'aguardando_ia', erro: e.message };
    if (e.code === 'orcamento') return { status: 'limite', erro: e.message };
    return { status: 'erro', erro: msgIA(e) };
  } finally { running.delete(clienteId); execucoes.delete(clienteId); }
}

// Pauta solicitada já sai com o criativo: para cada pauta de imagem recém-criada, gera a arte (OpenAI, padrão da marca)
// e registra no card, que vai direto para "Para aprovação". Sem OPENAI_API_KEY, em DRY_RUN ou se a geração falhar,
// o card continua em produção (em_arte) na mesma coluna, e o Luiz/Canva pode entregar a arte depois. Vídeo segue com o Vítor.
const FORMATO_IMG = { google_display: 'paisagem', ig_story: 'story', story: 'story' };
// Texto escrito na arte: o que o Hugo definiu (texto_arte); no carrossel, a capa. O título é interno e só entra em último caso.
const textoArte = (it) => {
  if (String(it.texto_arte || '').trim()) return it.texto_arte.trim().slice(0, 300);
  const s = Array.isArray(it.slides) && it.slides[0];
  const t = s ? [s.titulo, s.texto].filter(Boolean).join('\n') : it.titulo;
  return String(t || '').slice(0, 300);
};
// Quantas artes são geradas ao mesmo tempo. Cada imagem leva ~75 s na OpenAI; em paralelo, 3 pautas ficam prontas
// no tempo de uma. O teto evita estourar o limite de requisições da conta da OpenAI.
export const IMG_PARALELO = Math.min(6, Math.max(1, Number(process.env.IMG_PARALELO) || 3));
// Carrossel: uma arte por lâmina, cada uma sozinha na imagem, com o texto daquela lâmina. Publica como carrossel de verdade.
const ehCarrossel = (it) => it.formato_midia === 'ig_carrossel' || /carrossel/i.test(it.formato || '');
// Do briefing do carrossel inteiro fica só o que é ESTILO (cores, fontes, clima). As linhas que descrevem outras lâminas
// saem: mandadas para cada imagem, faziam a IA de imagem desenhar o conteúdo de várias lâminas numa só.
const LINHA_DE_LAMINA = /^\s*(?:[-*•]\s*)?(?:l[âa]mina|slide|capa|card|tela)\s*\d*\s*[:.)-]|^\s*(?:[-*•]\s*)?\d{1,2}\s*[.):-]\s+\S/i;
export const estiloDoBriefing = (b) => String(b || '').split(/\n+/).filter((l) => !LINHA_DE_LAMINA.test(l)).join('\n').trim();
export const ehCarrosselItem = (it) => it.formato_midia === 'ig_carrossel' || /carrossel/i.test(it.formato || '');
const promptLamina = (it, i, n) => [
  estiloDoBriefing(it.briefing_arte) || it.titulo,
  '',
  `CONTEÚDO DESTA LÂMINA (e só dele): ${[it.slides[i]?.titulo, it.slides[i]?.texto].filter(Boolean).join(' — ')}`,
  `ESTA IMAGEM É SÓ A LÂMINA ${i + 1} DE ${n} de um carrossel do Instagram. Desenhe apenas esta lâmina, sozinha, ocupando a imagem inteira; as outras lâminas são geradas separadamente com o mesmo estilo.`,
  i === 0 ? 'É a capa: título grande, gancho forte.' : i === n - 1 ? 'É a última lâmina: fechamento com a chamada para ação.' : 'Lâmina de conteúdo: mesma identidade da capa.',
  `Pode trazer a numeração discreta ${String(i + 1).padStart(2, '0')} / ${String(n).padStart(2, '0')} num canto.`,
].join('\n');
async function criarCarrossel(it, { semTeto = false } = {}) {
  const n = it.slides.length; const erros = [];
  // Lâminas que já saíram numa tentativa anterior são reaproveitadas: a nova tentativa só gera as que faltam.
  const urls = Array.isArray(it.arte_parcial) && it.arte_parcial.length === n ? it.arte_parcial.slice() : new Array(n).fill(null);
  const faltam = urls.map((u, i) => (u ? -1 : i)).filter((i) => i >= 0);
  let k = 0;
  await Promise.all(Array.from({ length: Math.min(IMG_PARALELO, faltam.length) }, async () => {
    while (k < faltam.length) {
      const i = faltam[k++]; const s = it.slides[i];
      const g = await gerarImagem({ prompt: promptLamina(it, i, n), formato: 'retrato', modo: 'arte_completa', texto: [s.titulo, s.texto].filter(Boolean).join('\n').slice(0, 300), cliente: it.cliente_id, semTeto }).catch((e) => ({ error: String(e.message || e) }));
      if (g?.status === 'ok') urls[i] = g.imagem_url; else erros.push(`lâmina ${i + 1}: ${g?.error || g?.aviso || g?.status}`);
    }
  }));
  if (erros.length) { it.arte_parcial = urls; store.saveContent(); return { status: 'erro', erro: erros.join('; ').slice(0, 300), prontas: urls.filter(Boolean).length }; }
  delete it.arte_parcial;
  return { status: 'ok', urls };
}
export async function criarCriativos(ids = [], { semTeto = false } = {}) {
  const fila = ids.filter((id) => { const it = listItems().find((c) => c.id === id); return it && it.status === 'em_arte' && !ehVideo(it) && !it.arte_url; });
  const out = [];
  const gerar = async (id) => {
    const it = listItems().find((c) => c.id === id);
    if (!it || it.status !== 'em_arte' || it.arte_url) return;
    const t0 = Date.now();
    try {
      // Carrossel sem roteiro lâmina por lâmina (as lâminas vieram só no briefing): monta o roteiro ANTES de gerar.
      // Sem isso, saía UMA imagem com o briefing inteiro e a IA de imagem desenhava as lâminas todas num mosaico.
      if (ehCarrossel(it) && (it.slides || []).length < 2) {
        const sl = laminasDoBriefing(it) || (gerente.algumDisponivel() ? await laminasPorIA(it) : null);
        if (!sl) { out.push({ id, status: 'erro', erro: 'Carrossel sem roteiro de lâminas e sem IA para escrevê-lo: fica com o Luiz.' }); return; }
        it.slides = sl; store.saveContent();
      }
      if (ehCarrossel(it) && (it.slides || []).length >= 2) {
        const c = await criarCarrossel(it, { semTeto });
        if (c.status !== 'ok') { out.push({ id, status: 'erro', erro: c.erro, prontas: c.prontas }); return; }
        const r = await submitArt(id, { arte_urls: c.urls, observacoes: `Carrossel gerado automaticamente: ${c.urls.length} lâminas, uma imagem por lâmina. Confira o texto de cada uma antes de aprovar.` }, 'auto:luiz');
        out.push({ id, status: r.error ? 'erro' : 'ok', erro: r.error, laminas: c.urls.length, ms: Date.now() - t0 });
        return;
      }
      const g = await gerarImagem({ prompt: it.briefing_arte || it.titulo, formato: FORMATO_IMG[it.formato_midia] || 'retrato', modo: 'arte_completa', texto: textoArte(it), cliente: it.cliente_id, semTeto });
      if (g?.status !== 'ok') { out.push({ id, status: g?.status || 'erro', erro: g?.error || g?.aviso }); return; }
      const r = await submitArt(id, { arte_url: g.imagem_url, observacoes: 'Criativo gerado automaticamente junto com a pauta. Confira o texto da arte antes de aprovar.' }, 'auto:luiz');
      out.push({ id, status: r.error ? 'erro' : 'ok', erro: r.error, ms: Date.now() - t0 });
    } catch (e) { out.push({ id, status: 'erro', erro: String(e.message || e).slice(0, 200) }); }
  };
  // Pool simples: até IMG_PARALELO artes ao mesmo tempo; cada uma entra em Aprovação assim que fica pronta.
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(IMG_PARALELO, fila.length) }, async () => { while (i < fila.length) await gerar(fila[i++]); }));
  if (out.length) store.log({ type: 'auto_criativos', resultados: out, paralelo: IMG_PARALELO });
  return out;
}

export async function chat(sessionId, userMessage, who = 'chat', clienteNome = '') {
  if (!gerente.algumConfigurado()) {
    return { reply: 'Entendo estes comandos mesmo sem IA: "criar pauta de [tema] para [cliente] na quinta", "ajustar criativo [título]: trocar a foto", "listar pauta"; e, para o Meta Ads: "pausar campanha \"nome\"", "ativar campanha \"nome\"", "orçamento da campanha \"nome\" para 50" e "aumentar orçamento da campanha \"nome\" em 10%". Para conversar livremente sobre campanhas, configure ANTHROPIC_API_KEY (ou OPENAI_API_KEY / GEMINI_API_KEY) no Render, ou use o agente dentro do Claude pelo conector "Agente de Tráfego". Os botões acima (Contas, Campanhas e Desempenho do Meta) também funcionam.', pending: pendingActions() };
  }
  if (iaComProblema()) return { reply: `A IA está indisponível agora. ${iaStatus.erro}\n\nOs comandos fixos continuam funcionando (criar pauta, ajustar criativo, listar pauta, pausar/ativar campanha e orçamento).`, pending: pendingActions() };
  const lim = limiteIA(clienteNome ? projetoDoCliente(store.cliente(clienteNome)?.id) || undefined : undefined);
  if (!lim.ok) return { reply: `${msgLimite(lim)}\n\nOs comandos fixos continuam funcionando (criar pauta, ajustar criativo, listar pauta, pausar/ativar campanha e orçamento).`, pending: pendingActions() };
  const history = sessions.get(sessionId) || [];
  history.push({ role: 'user', content: userMessage });

  let text = '';
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    let res;
    try { res = await chamarIA({ system: [sistemaEstavel(), sistemaVolatil(clienteNome)], tools: toolDefs, messages: history, max_tokens: 8000, effort: EFFORT_CHAT, buscaFerramentas: true }, { origem: 'chat', cliente: clienteNome ? store.cliente(clienteNome)?.id : undefined }); }
    catch (e) {
      if (e.code !== 'sem_ia' && e.code !== 'orcamento') throw e;
      // nenhuma IA respondeu: o chat não quebra; o que já foi executado pelas ferramentas continua valendo
      return { reply: `${text ? text + '\n\n' : ''}A IA está indisponível agora. ${e.message}\n\nOs comandos fixos continuam funcionando (criar pauta, ajustar criativo, listar pauta, pausar/ativar campanha e orçamento).`, pending: pendingActions(), ia_indisponivel: true };
    }
    history.push({ role: 'assistant', content: res.content });
    const t = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    if (t) text = t;
    if (res.stop_reason === 'pause_turn') continue; // a busca de ferramentas pausou a volta: continua de onde parou

    const uses = res.content.filter((b) => b.type === 'tool_use');
    if (res.stop_reason !== 'tool_use' || !uses.length) break;

    const results = [];
    for (const u of uses) {
      const out = await callTool(u.name, u.input, `chat:${who}`);
      results.push({ type: 'tool_result', tool_use_id: u.id, content: resultado(out) });
    }
    history.push({ role: 'user', content: results });
  }

  // Poda o histórico sem quebrar pares tool_use/tool_result: começa sempre numa mensagem de texto do usuário.
  let trimmed = history.slice(-MAX_HISTORY);
  while (trimmed.length && !(trimmed[0].role === 'user' && typeof trimmed[0].content === 'string')) trimmed = trimmed.slice(1);
  sessions.set(sessionId, trimmed);
  return { reply: text || '(sem resposta)', pending: pendingActions() };
}

export const resetSession = (id) => sessions.delete(id);

// --- Recriar criativo (ex.: carrossel que saiu como uma imagem só, em grade) ---
// 1) Garante o roteiro lâmina por lâmina: primeiro tenta ler do próprio briefing (sem gastar IA); só se não houver,
//    pede à IA (modelo econômico) via ferramenta estruturada. 2) Gera as novas artes ANTES de tirar as antigas:
//    se a geração falhar, a peça continua como estava. 3) Entrega para aprovação. Nunca mexe em peça publicada ou agendada.
export function laminasDoBriefing(it) {
  const linhas = String(it.briefing_arte || '').split(/\n+/);
  const out = [];
  for (const l of linhas) {
    const m = l.match(/^\s*(?:[-*•]\s*)?(?:(?:l[âa]mina|slide|card|tela)\s*(\d{1,2})|(capa)|(\d{1,2}))\s*[:.)-]\s*(.+)$/i);
    if (!m) continue;
    const corpo = m[4].replace(/\*\*/g, '').trim();
    const [titulo, ...resto] = corpo.split(/\s*[|—–]\s*|:\s+/);
    out.push({ titulo: titulo.trim().slice(0, 120), texto: resto.join(' ').trim().slice(0, 600) });
  }
  return out.length >= 2 && out.length <= 10 ? out : null;
}
async function laminasPorIA(it) {
  const ferramenta = { name: 'definir_laminas', description: 'Define o roteiro do carrossel, uma lâmina por item, na ordem.', input_schema: { type: 'object', properties: { laminas: { type: 'array', items: { type: 'string' }, description: 'De 5 a 8 itens no formato "Título curto | texto curto". 1ª = capa com gancho, última = chamada para ação.' } }, required: ['laminas'] } };
  const res = await chamarIA({ complexidade: 'simples', model: process.env.AI_MODEL_RAPIDO || 'claude-haiku-5-5', max_tokens: 1500, system: ['Você é o Hugo, redator de conteúdo. Escreva roteiros de carrossel do Instagram em português do Brasil, no tom da marca. Responda só chamando a ferramenta.'], tools: [ferramenta], messages: [{ role: 'user', content: `Pauta: ${it.titulo}\nLegenda: ${String(it.legenda || '').slice(0, 1500)}\nBriefing: ${String(it.briefing_arte || '').slice(0, 1500)}\n\nChame definir_laminas.` }] }, { origem: 'auto_luiz_roteiro', cliente: it.cliente_id });
  const arr = res.content.find((b) => b.type === 'tool_use')?.input?.laminas;
  const lista = (Array.isArray(arr) ? arr : []).map((x) => { const [t, ...r] = String(x).split('|'); return { titulo: t.trim().slice(0, 120), texto: r.join('|').trim().slice(0, 600) }; }).filter((x) => x.titulo);
  return lista.length >= 2 ? lista.slice(0, 10) : null;
}
export async function recriarCriativo(id, by = 'auto:luiz', opts = {}) {
  const it = store.getContent(id);
  if (!it) return { status: 'erro', definitivo: true, erro: 'Conteúdo não encontrado.' };
  if (it.arquivado || ['publicado', 'agendado', 'cancelado', 'aprovado'].includes(it.status)) return { status: 'ignorado', motivo: `A peça está "${it.status}${it.arquivado ? ', arquivada' : ''}": não recrio arte de peça já aprovada, agendada ou publicada.` };
  if (ehVideo(it)) return { status: 'ignorado', motivo: 'É vídeo: fica com o Vítor.' };
  if (!config.openaiKey) return { status: 'aguardando_integracao', erro: 'OPENAI_API_KEY não configurada: a arte não pode ser gerada.' };
  if (config.dryRun) return { status: 'aguardando_integracao', erro: 'DRY_RUN ligado: nenhuma imagem é gerada em simulação.' };
  let roteiro_origem = 'existente';
  if (ehCarrosselItem(it) && (it.slides || []).length < 2) {
    const doBriefing = laminasDoBriefing(it);
    if (doBriefing) { it.slides = doBriefing; roteiro_origem = 'briefing (sem IA)'; }
    else {
      if (!gerente.algumDisponivel()) return { status: 'aguardando_ia', erro: `O carrossel não tem roteiro lâmina por lâmina e nenhuma IA está disponível para escrevê-lo. ${gerente.motivoIndisponivel()}` };
      const sl = await laminasPorIA(it); // SemProvedorError sobe para a fila, que guarda a tarefa
      if (!sl) return { status: 'erro', erro: 'A IA não devolveu o roteiro das lâminas.' };
      it.slides = sl; roteiro_origem = 'IA';
    }
    store.saveContent();
  }
  const t0 = Date.now();
  let nova;
  const parcial = ehCarrosselItem(it) && it.slides?.length >= 2 && Array.isArray(opts.laminas) && opts.laminas.length && it.arte_urls?.length === it.slides.length
    ? [...new Set(opts.laminas.map((n) => Number(n) - 1))].filter((i) => i >= 0 && i < it.slides.length) : [];
  if (parcial.length && parcial.length < it.slides.length) {
    // só as lâminas afetadas pelo ajuste são geradas de novo; as outras ficam como estão
    const n = it.slides.length; const urls = [...it.arte_urls];
    for (const i of parcial) {
      const g = await gerarImagem({ prompt: promptLamina(it, i, n), formato: 'retrato', modo: 'arte_completa', texto: [it.slides[i].titulo, it.slides[i].texto].filter(Boolean).join('\n').slice(0, 300), cliente: it.cliente_id }).catch((e) => ({ error: String(e.message || e) }));
      if (g?.status !== 'ok') return { status: 'erro', erro: `Lâmina ${i + 1}: ${g?.error || g?.aviso || 'falha na geração'}` };
      urls[i] = g.imagem_url;
    }
    nova = { arte_urls: urls, observacoes: opts.observacoes || `Lâmina(s) ${parcial.map((i) => i + 1).join(', ')} refeita(s). Confira antes de aprovar.` };
  } else if (ehCarrosselItem(it) && it.slides.length >= 2) {
    const c = await criarCarrossel(it);
    if (c.status !== 'ok') return { status: 'erro', erro: c.erro };
    nova = { arte_urls: c.urls, observacoes: opts.observacoes || `Carrossel recriado: ${c.urls.length} lâminas, uma imagem por lâmina (a versão anterior saiu errada). Confira o texto de cada uma antes de aprovar.` };
  } else {
    const g = await gerarImagem({ prompt: it.briefing_arte || it.titulo, formato: FORMATO_IMG[it.formato_midia] || 'retrato', modo: 'arte_completa', texto: textoArte(it), cliente: it.cliente_id });
    if (g?.status !== 'ok') return { status: 'erro', erro: g?.error || g?.aviso || 'falha na geração' };
    nova = { arte_url: g.imagem_url, observacoes: opts.observacoes || 'Criativo recriado automaticamente. Confira o texto da arte antes de aprovar.' };
  }
  // só agora a arte antiga sai: a peça volta para "em arte" por um instante e recebe a nova arte (vai para aprovação)
  const antiga = { arte_url: it.arte_url || null, arte_urls: it.arte_urls || [] }; const statusAntes = it.status;
  Object.assign(it, { status: 'em_arte', arte_url: null, arte_urls: [], arte_aviso: '', arte_anterior: antiga });
  (it.historico ||= []).push({ at: new Date().toISOString(), by, text: opts.motivo || 'Arte anterior descartada (saiu errada); gerando a nova.' });
  const r = await submitArt(id, nova, by);
  if (r.error) { Object.assign(it, { status: opts.statusSeFalhar || (statusAntes === 'ajustes' ? 'ajustes' : 'aguardando_aprovacao'), ...antiga }); store.saveContent(); return { status: 'erro', erro: r.error }; }
  store.log({ type: 'criativo_recriado', id, by, laminas: nova.arte_urls?.length || 1, roteiro: roteiro_origem, ms: Date.now() - t0 });
  return { status: 'ok', laminas: nova.arte_urls?.length || 1, roteiro: roteiro_origem, ms: Date.now() - t0 };
}
/* ------------------------------------------------------------------ ajustes pedidos voltam para o time */
// Quando alguém pede ajustes numa peça (botão "Pedir ajustes", chat ou comando "ajustar criativo"), o time aplica sozinho:
// o Hugo reescreve só o que o ajuste pede (legenda, texto da arte, roteiro do carrossel, briefing) e o Luiz refaz a arte
// (no carrossel, só as lâminas afetadas). A peça volta para Aprovação. Vídeo: o texto/roteiro é ajustado e o vídeo fica com o Vítor.
const FERRAMENTA_AJUSTES = { name: 'aplicar_ajustes', description: 'Aplica na peça o ajuste pedido pelo cliente. Envie só os campos que mudam.', input_schema: { type: 'object', properties: {
  titulo: { type: 'string', description: 'Título novo (só se o ajuste pedir)' },
  legenda: { type: 'string', description: 'Legenda completa nova (só se o ajuste mexer na legenda)' },
  texto_arte: { type: 'string', description: 'Peça de imagem única: texto exato novo que vai escrito na arte' },
  briefing_arte: { type: 'string', description: 'Briefing visual novo, já incorporando o ajuste (foto, cores, composição, elementos)' },
  slides: { type: 'array', items: { type: 'string' }, description: 'Carrossel: roteiro novo COMPLETO, "Título | texto" por lâmina, na ordem (inclua também as lâminas que não mudam)' },
  laminas_refazer: { type: 'array', items: { type: 'integer' }, description: 'Carrossel: números das lâminas (1 = capa) cuja imagem precisa ser refeita. Vazio = todas.' },
  roteiro: { type: 'string', description: 'Vídeo: roteiro novo, cena a cena' },
  refazer_arte: { type: 'boolean', description: 'true se a imagem precisa ser gerada de novo (texto da arte, visual, foto, cores, layout, lâmina). false se o ajuste é só na legenda ou no título.' },
  resumo: { type: 'string', description: 'Uma frase dizendo o que foi ajustado' },
}, required: ['refazer_arte', 'resumo'] } };

export async function aplicarAjustes(id, by = 'auto:time') {
  const it = store.getContent(id);
  if (!it) return { status: 'erro', definitivo: true, erro: 'Conteúdo não encontrado.' };
  if (it.arquivado || it.status !== 'ajustes') return { status: 'ignorado', motivo: `A peça está "${it.status}${it.arquivado ? ', arquivada' : ''}": não há ajuste pendente.` };
  const pedido = String(it.feedback || '').trim();
  if (!pedido) return { status: 'ignorado', motivo: 'O ajuste não tem descrição.' };
  const video = ehVideo(it);
  const temArte = !!(it.arte_url || it.arte_urls?.length);
  // A decisão do texto fica guardada: se a arte precisar esperar (OpenAI, simulação), a nova tentativa não chama a IA de novo.
  let d = it.ajuste_em_andamento?.pedido === pedido ? it.ajuste_em_andamento.decisao : null;
  if (!d) {
    if (!gerente.algumDisponivel()) return { status: 'aguardando_ia', erro: gerente.motivoIndisponivel() };
    const marca = store.cliente(it.cliente_id)?.marca || {};
    const peca = { titulo: it.titulo, formato: it.formato_midia || it.formato, legenda: it.legenda, texto_arte: it.texto_arte, briefing_arte: it.briefing_arte,
      slides: (it.slides || []).map((s, i) => `${i + 1}. ${s.titulo} | ${s.texto || ''}`), ...(video ? { roteiro: it.roteiro } : {}), tem_arte: temArte };
    const res = await chamarIA({ complexidade: 'medio', max_tokens: 4000,
      system: ['Você é o Hugo (texto) com o Luiz (arte) aplicando o ajuste que o cliente pediu numa peça de rede social, em português do Brasil e no tom da marca. Mude SOMENTE o que o ajuste pede e mantenha todo o resto igual. Nunca aprove nem publique. Responda só chamando a ferramenta aplicar_ajustes.',
        `Marca: ${marca.nome || ''}. Tom de voz: ${String(marca.tom_de_voz || '').slice(0, 600)}`],
      tools: [FERRAMENTA_AJUSTES], messages: [{ role: 'user', content: `AJUSTE PEDIDO PELO CLIENTE:\n${pedido}\n\nPEÇA ATUAL:\n${JSON.stringify(peca).slice(0, 9000)}\n\nChame aplicar_ajustes.` }] },
      { origem: 'auto_ajustes', cliente: it.cliente_id });
    d = res.content.find((b) => b.type === 'tool_use' && b.name === 'aplicar_ajustes')?.input;
    if (!d) return { status: 'erro', erro: 'A IA não devolveu os ajustes.' };
    const patch = {};
    for (const k of ['titulo', 'legenda', 'texto_arte', 'briefing_arte', ...(video ? ['roteiro'] : [])]) if (typeof d[k] === 'string' && d[k].trim()) patch[k] = d[k].trim();
    if (Array.isArray(d.slides) && d.slides.length >= 2) patch.slides = d.slides.map(String);
    if (Object.keys(patch).length) { const e = editItem(id, patch, by); if (e.error) return { status: 'erro', definitivo: true, erro: e.error }; }
    it.ajuste_em_andamento = { pedido, decisao: d, at: new Date().toISOString() };
    store.saveContent();
  }
  const concluir = (texto, status) => {
    if (status) it.status = status;
    it.feedback_aplicado = pedido; it.feedback = ''; delete it.ajuste_em_andamento;
    (it.historico ||= []).push({ at: new Date().toISOString(), by, text: texto });
    store.saveContent(); store.log({ type: 'ajustes_aplicados', id, by, refez_arte: !!d.refazer_arte });
  };
  const resumo = String(d.resumo || 'Ajuste aplicado.').slice(0, 300);
  if (video) {
    if (d.refazer_arte || !temArte) { (it.historico ||= []).push({ at: new Date().toISOString(), by, text: `Texto/roteiro ajustado pelo Hugo: ${resumo} O vídeo fica com o Vítor para refazer.` }); delete it.ajuste_em_andamento; store.saveContent(); return { status: 'ok', video: true, pendente: 'vitor', resumo }; }
    concluir(`Ajustes aplicados pelo time: ${resumo}`, 'aguardando_aprovacao');
    return { status: 'ok', refez_arte: false, resumo };
  }
  if (!d.refazer_arte && temArte) { concluir(`Ajustes aplicados pelo time: ${resumo}`, 'aguardando_aprovacao'); return { status: 'ok', refez_arte: false, resumo }; }
  // Peça ainda sem arte: o texto já está ajustado; ela volta para "Em arte" e o Luiz cria a arte (na fila de criativos,
  // que respeita o teto diário e tenta de novo sozinha). Não vai para Aprovação sem arte.
  if (!temArte) { concluir(`Ajustes aplicados pelo time no texto: ${resumo} A arte sai em seguida, já com o ajuste.`, 'em_arte'); return { status: 'ok', refez_arte: false, pendente: 'criativo', resumo }; }
  const laminas = Array.isArray(d.laminas_refazer) ? d.laminas_refazer : [];
  const r = await recriarCriativo(id, by, { laminas, motivo: `Refazendo a arte com o ajuste pedido: ${pedido.slice(0, 200)}`, observacoes: `Ajuste aplicado: ${resumo} Confira antes de aprovar.`, statusSeFalhar: 'ajustes' });
  if (r.status !== 'ok') return r; // aguardando_integracao / aguardando_ia / erro: a fila guarda e tenta de novo
  concluir(`Ajustes aplicados pelo time: ${resumo}`);
  return { status: 'ok', refez_arte: true, laminas: r.laminas, resumo };
}

// Peças que provavelmente saíram erradas: carrossel com UMA imagem só, gerada automaticamente, ainda não aprovado.
export const carrosseisErrados = () => store.content().filter((it) => !it.arquivado && ehCarrosselItem(it) && ['aguardando_aprovacao', 'ajustes'].includes(it.status)
  && (it.arte_urls || []).length < 2 && !!it.arte_url && /gerado automaticamente/i.test(it.arte_nota || ''));
