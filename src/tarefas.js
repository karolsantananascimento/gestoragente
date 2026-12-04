// Tarefas da fila persistente (src/fila.js). Cada tipo diz o que precisa (IA, integração) e o que fazer quando falta:
// nada é descartado; a tarefa espera no estado certo e volta sozinha quando a dependência volta.
import { registrar, enfileirar, AguardarIA, AguardarIntegracao, Adiar } from './fila.js';
import * as gerente from './ia/gerente.js';
import { atenderPedidos, recriarCriativo, criarCriativos, carrosseisErrados, aplicarAjustes } from './agent.js';
import { listRequests } from './content.js';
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
    if (ids.length) { criarCriativos(ids).catch(() => {}); return { status: 'rascunho_sem_ia', criadas: ids.length }; }
  }
  throw new AguardarIA(motivo, gerente.proximaDisponibilidade());
}

// Luiz recria a arte de uma peça (ex.: carrossel que veio como uma imagem só). Gera imagem (custo), mas não publica nada:
// repetir depois de um reinício é seguro (a peça volta para aprovação de qualquer forma).
registrar('criativo.recriar', async ({ id, by }) => {
  const r = await recriarCriativo(id, by || 'auto:luiz');
  if (r.status === 'aguardando_integracao') throw new AguardarIntegracao(r.erro, Date.now() + 30 * 60e3);
  if (r.status === 'aguardando_ia') throw new AguardarIA(r.erro, gerente.proximaDisponibilidade());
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
  if (r.status === 'erro') { if (r.definitivo) return r; throw new Error(r.erro); }
  return r;
}, { agente: 'luiz', idempotente: true, timeoutMs: 20 * 60e3, maxTentativas: 3, concorrencia: 2 });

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
// Uma vez por versão: coloca na fila a recriação dos carrosséis que saíram como uma imagem só (antes da correção de 03/12/2026).
export function recriarCarrosseisErrados(por = 'sistema') {
  const ids = carrosseisErrados().map((it) => it.id);
  for (const id of ids) pedirRecriacao(id, { por });
  return ids;
}
