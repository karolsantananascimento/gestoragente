// Tarefas da fila persistente (src/fila.js). Cada tipo diz o que precisa (IA, integração) e o que fazer quando falta:
// nada é descartado; a tarefa espera no estado certo e volta sozinha quando a dependência volta.
import { registrar, enfileirar, reprocessar, cutucar, AguardarIA, AguardarIntegracao, Adiar } from './fila.js';
import * as gerente from './ia/gerente.js';
import { atenderPedidos, recriarCriativo, criarCriativos, carrosseisErrados, aplicarAjustes } from './agent.js';
import { listRequests, listItems, ehVideo } from './content.js';
import { config } from './config.js';
import { criarRascunhoDoPedido } from './rascunho.js';
import { rotinaLiberada } from './saas/assinaturas.js';
import { projetoDoCliente } from './saas/tenants.js';
import { store } from './store.js';

const rascunhoSemIA = () => process.env.RASCUNHO_SEM_IA === 'true';

// Hugo atende os pedidos abertos (e, na rotina diária, completa a meta). Idempotente: só trabalha em pedidos ainda
// abertos, então repetir depois de um reinício não duplica pauta.
registrar('pedidos.atender', async ({ cliente, completarMeta = false }) => {
  if (completarMeta && !rotinaLiberada(cliente)) return { status: 'fora_da_assinatura' };
  if (!gerente.algumConfigurado()) throw new AguardarIA('Nenhum provedor de IA configurado (ANTHROPIC_API_KEY, OPENAI_API_KEY ou GEMINI_API_KEY).', Date.now() + 30 * 60e3);
  if (!gerente.algumDisponivel()) return semIA(cliente, gerente.motivoIndisponivel());
  const r = await atenderPedidos(cliente, { completarMeta });
  // Criativo que não saiu na rodada (teto do dia, erro da OpenAI, reinício) entra na fila e é refeito até sair.
  for (const c of r.criativos || []) if (c.status !== 'ok') pedirCriativo(c.id, { por: 'auto:hugo' });
  if (r.status === 'ja_rodando') throw new Adiar('O time já está numa rodada para este cliente; entra logo em seguida.', Date.now() + 15e3);
  if (r.status === 'aguardando_ia' || r.status === 'sem_chave') return semIA(cliente, r.erro || 'IA indisponível');
  if (r.status === 'limite') throw new AguardarIA(r.erro, Date.now() + 60 * 60e3);
  if (r.status === 'erro') throw new Error(r.erro);
  return r;
}, { agente: 'hugo', idempotente: true, timeoutMs: 45 * 60e3, maxTentativas: 4, concorrencia: 2 });

// Sem IA: com RASCUNHO_SEM_IA=true o pedido vira rascunho na hora (sem tokens); senão a tarefa espera a IA voltar.
async function semIA(cliente, motivo) {
  if (rascunhoSemIA()) {
    const ids = [];
    for (const p of listRequests('aberto', cliente).filter((x) => !x.fonte_id)) { const d = criarRascunhoDoPedido(p); if (d.item) ids.push(d.item.id); store.log({ type: 'pedido_rascunho_fallback', id: p.id, motivo, ok: !d.error }); }
    if (ids.length) { for (const id of ids) pedirCriativo(id, { por: 'auto:rascunho' }); return { status: 'rascunho_sem_ia', criadas: ids.length }; }
  }
  throw new AguardarIA(motivo, gerente.proximaDisponibilidade());
}

// Luiz recria a arte de uma peça (ex.: carrossel que veio como uma imagem só). Gera imagem (custo), mas não publica nada:
// repetir depois de um reinício é seguro (a peça volta para aprovação de qualquer forma).
registrar('criativo.recriar', async ({ id, by }) => {
  const r = await recriarCriativo(id, by || 'auto:luiz');
  if (r.status === 'aguardando_integracao') throw new AguardarIntegracao(r.erro, Date.now() + 30 * 60e3);
  if (r.status === 'aguardando_ia') throw new AguardarIA(r.erro, gerente.proximaDisponibilidade());
  if (r.status === 'erro' && /Teto diário/i.test(r.erro || '')) throw new Adiar(`${r.erro} Continua sozinho amanhã.`, fimDoDiaUTC());
  if (r.status === 'erro') { if (r.definitivo) return r; throw new Error(r.erro); }
  return r;
}, { agente: 'luiz', idempotente: true, timeoutMs: 20 * 60e3, maxTentativas: 3, concorrencia: 1 });

// O time aplica os ajustes pedidos numa peça (texto pelo Hugo, arte pelo Luiz) e devolve para Aprovação.
// Idempotente: só age em peça com status "ajustes"; a decisão do texto fica guardada entre tentativas.
registrar('ajustes.aplicar', async ({ id, by }) => {
  if (!gerente.algumConfigurado()) throw new AguardarIA('Nenhum provedor de IA configurado (ANTHROPIC_API_KEY, OPENAI_API_KEY ou GEMINI_API_KEY).', Date.now() + 30 * 60e3);
  const r = await aplicarAjustes(id, by || 'auto:time');
  if (r.status === 'aguardando_integracao') throw new AguardarIntegracao(r.erro, Date.now() + 30 * 60e3);
  if (r.status === 'aguardando_ia') throw new AguardarIA(r.erro, gerente.proximaDisponibilidade());
  // teto diário de imagens: o texto já foi ajustado (decisão guardada); a arte é refeita sozinha no dia seguinte
  if (r.status === 'erro' && /Teto diário/i.test(r.erro || '')) throw new Adiar(`${r.erro} Continua sozinho amanhã.`, fimDoDiaUTC());
  if (r.status === 'erro') { if (r.definitivo) return r; throw new Error(r.erro); }
  // peça ainda sem arte: o Luiz cria a arte já com o ajuste
  if (r.pendente === 'criativo') pedirCriativo(id, { por: by || 'auto:time' });
  return r;
}, { agente: 'luiz', idempotente: true, timeoutMs: 20 * 60e3, maxTentativas: 3, concorrencia: 2 });

// Luiz cria o criativo de uma pauta de imagem (arte única ou uma imagem por lâmina do carrossel) e a peça vai para
// Aprovação. Antes era uma chamada solta: se falhasse (teto diário, erro da OpenAI, reinício do servidor), a peça ficava
// parada em "Em arte" para sempre. Agora a tarefa é persistente e só termina quando a arte sai.
// Idempotente: peça que já tem arte (ou saiu de "Em arte") encerra sem gerar nada.
export const fimDoDiaUTC = (agora = Date.now()) => { const d = new Date(agora); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 5); };
registrar('criativo.criar', async ({ id, semTeto = false }) => {
  const it = store.getContent(id);
  if (!it || it.arquivado || it.status !== 'em_arte' || it.arte_url || ehVideo(it)) return { status: 'nada_a_fazer' };
  if (!config.openaiKey) throw new AguardarIntegracao('OPENAI_API_KEY não configurada: o criativo sai assim que a chave for configurada.', Date.now() + 30 * 60e3);
  if (config.dryRun) throw new AguardarIntegracao('Modo simulação (DRY_RUN): nenhuma imagem é gerada.', Date.now() + 30 * 60e3);
  const [r] = await criarCriativos([id], { semTeto });
  if (!r || r.status === 'ok') return r || { status: 'nada_a_fazer' };
  const erro = String(r.erro || r.status || 'erro');
  if (/Teto diário/i.test(erro)) throw new Adiar(`${erro} Continua sozinho amanhã.`, fimDoDiaUTC());
  if (/OPENAI_API_KEY|PUBLIC_URL/.test(erro)) throw new AguardarIntegracao(erro, Date.now() + 30 * 60e3);
  if (/sem IA/i.test(erro)) throw new AguardarIA(erro, gerente.proximaDisponibilidade());
  throw new Error(erro);
}, { agente: 'luiz', idempotente: true, timeoutMs: 25 * 60e3, maxTentativas: 6, concorrencia: 2 });

/* ------------------------------------------------------------------ atalhos para o resto do sistema */
// Uma tarefa aberta por cliente basta (ela atende TODOS os pedidos abertos). Se a que existe já está em execução, ela
// leu a lista no início e não vê o pedido novo: aí entra uma segunda, que roda logo depois (nunca duas ao mesmo tempo).
export function pedirAtendimento(cliente, { completarMeta = false, por = 'sistema', prioridade } = {}) {
  const base = `pedidos:${cliente}:${completarMeta ? 'meta' : 'abertos'}`;
  const atual = store.bag('fila').find((t) => t.chave === base && t.estado === 'em_execucao');
  return enfileirar('pedidos.atender', { cliente, completarMeta }, { chave: atual ? `${base}:seguinte` : base, cliente, tenant: projetoDoCliente(cliente), prioridade: prioridade ?? (completarMeta ? 6 : 3), por });
}
export function pedirRecriacao(id, { por = 'sistema' } = {}) {
  const it = store.getContent(id);
  return enfileirar('criativo.recriar', { id, by: por }, { chave: `recriar:${id}`, cliente: it?.cliente_id, tenant: it ? projetoDoCliente(it.cliente_id) : null, prioridade: 4, por });
}
// Ajuste pedido numa peça: entra na fila do time. Se já houver uma aplicação rodando para a mesma peça, entra outra logo
// depois (ela vê o ajuste novo somado ao anterior).
export function pedirAjustes(id, { por = 'sistema' } = {}) {
  const it = store.getContent(id);
  const base = `ajustes:${id}`;
  const atual = store.bag('fila').find((t) => t.chave === base && t.estado === 'em_execucao');
  return enfileirar('ajustes.aplicar', { id, by: por }, { chave: atual ? `${base}:seguinte` : base, cliente: it?.cliente_id, tenant: it ? projetoDoCliente(it.cliente_id) : null, prioridade: 2, por });
}
// agora=true: decisão de um administrador de gerar já, mesmo passando do teto diário (a tarefa que esperava o teto
// é reaproveitada e roda na hora; o excesso fica registrado no log).
export function pedirCriativo(id, { por = 'sistema', agora = false } = {}) {
  const it = store.getContent(id);
  if (agora) {
    const r = enfileirar('criativo.criar', { id, semTeto: true }, { chave: `criativo:${id}`, cliente: it?.cliente_id, tenant: it ? projetoDoCliente(it.cliente_id) : null, prioridade: 1, por });
    if (r.existente && r.tarefa.estado !== 'em_execucao' && r.tarefa.estado !== 'concluida') { r.tarefa.payload = { ...r.tarefa.payload, semTeto: true }; r.tarefa.prioridade = 1; reprocessar(r.tarefa.id, por); }
    else cutucar();
    store.log({ type: 'criativo_agora', id, por, tarefa: r.tarefa.id });
    return r;
  }
  return enfileirar('criativo.criar', { id }, { chave: `criativo:${id}`, cliente: it?.cliente_id, tenant: it ? projetoDoCliente(it.cliente_id) : null, prioridade: 3, por });
}
// Varredura: toda peça de imagem parada em "Em arte" sem arte entra na fila do Luiz (a chave impede duplicar).
// Fica de fora: peça arquivada, de vídeo (é do Vítor), da planilha da agência (a arte vem da agência) e com data de
// publicação já passada (gerar arte para um post vencido gasta imagem à toa: precisa de data nova antes).
export function varrerCriativos({ agora = Date.now(), por = 'varredura' } = {}) {
  if (!config.openaiKey || config.dryRun) return { enfileiradas: [], vencidas: [] };
  const enfileiradas = [], vencidas = [];
  for (const it of listItems('em_arte')) {
    if (it.arquivado || it.arte_url || ehVideo(it) || /planilha/i.test(it.objetivo || '')) continue;
    if (it.data_publicacao && Date.parse(it.data_publicacao) < agora) { vencidas.push(it.id); continue; }
    // Falhou todas as tentativas há pouco (ex.: a IA de imagem recusa o briefing): espera 12 h antes de tentar de novo,
    // para não gastar imagem em loop. O painel de saúde mostra a falha para alguém olhar.
    const falha = store.bag('fila').find((t) => t.chave === `criativo:${it.id}` && t.estado === 'falhou' && agora - Date.parse(t.atualizado_em || 0) < 12 * 3600e3);
    if (falha) continue;
    const { tarefa, existente } = pedirCriativo(it.id, { por });
    if (!existente) enfileiradas.push(tarefa.id);
  }
  return { enfileiradas, vencidas };
}

// Uma vez por versão: coloca na fila a recriação dos carrosséis que saíram como uma imagem só (antes da correção de 03/12/2026).
export function recriarCarrosseisErrados(por = 'sistema') {
  const ids = carrosseisErrados().map((it) => it.id);
  for (const id of ids) pedirRecriacao(id, { por });
  return ids;
}
