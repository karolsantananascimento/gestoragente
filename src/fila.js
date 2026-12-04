// Fila persistente de tarefas + worker. As tarefas ficam gravadas no mesmo armazenamento do sistema (Postgres ou
// arquivo em DATA_DIR): nenhuma some quando o servidor reinicia, quando a API externa falha ou quando a IA está fora.
//
// Estados: pendente → em_execucao → concluida
//                     ↘ nova_tentativa (falha transitória, com backoff) → em_execucao …
//                     ↘ aguardando_ia (nenhum provedor de IA / teto de gasto) → volta sozinha quando a IA voltar
//                     ↘ aguardando_integracao (chave ou conta externa ausente) → volta sozinha / reprocessar
//                     ↘ falhou (esgotou as tentativas = "dead letter": fica guardada para reprocessar à mão)
//          cancelada (por uma pessoa). agendada = pendente com horário futuro.
//
// Garantias:
//  - Idempotência: enfileirar com a mesma `chave` devolve a tarefa já existente (não duplica trabalho).
//  - Trava de execução: a tarefa em execução tem dono (boot) e prazo (lease). Ao reiniciar, tarefas que estavam em
//    execução são recuperadas: tipo idempotente volta para nova tentativa; não idempotente chama `verificar` (consulta o
//    estado externo) e, sem como verificar, vai para falhou com "resultado incerto" — nunca é repetida às cegas.
//  - Concorrência: limite global, por tipo e no máximo 1 tarefa do mesmo tipo por cliente ao mesmo tempo.
//  - Pausa de emergência e pausa por agente (Saúde Operacional) seguram a fila sem perder nada.
import crypto from 'node:crypto';
import { store } from './store.js';

export const ESTADOS = {
  pendente: 'Pendente', em_planejamento: 'Em planejamento', aguardando_aprovacao: 'Aguardando aprovação', agendada: 'Agendada',
  em_execucao: 'Em execução', aguardando_integracao: 'Aguardando integração', aguardando_ia: 'Aguardando disponibilidade de IA',
  nova_tentativa: 'Em nova tentativa', concluida: 'Concluída', falhou: 'Falhou', cancelada: 'Cancelada',
};
const FINAIS = new Set(['concluida', 'falhou', 'cancelada']);
const PRONTOS = new Set(['pendente', 'agendada', 'nova_tentativa', 'aguardando_ia', 'aguardando_integracao']);
export const BOOT = crypto.randomUUID().slice(0, 8); // identifica este processo nas travas
const MIN = 60e3;

// Erros que mudam o destino da tarefa sem gastar tentativa.
export class AguardarIA extends Error { constructor(msg, ateMs) { super(msg); this.aguardar = 'aguardando_ia'; this.ateMs = ateMs; } }
export class AguardarIntegracao extends Error { constructor(msg, ateMs) { super(msg); this.aguardar = 'aguardando_integracao'; this.ateMs = ateMs; } }
export class Adiar extends Error { constructor(msg, ateMs) { super(msg); this.aguardar = 'adiar'; this.ateMs = ateMs; } }

const tipos = new Map(); // tipo -> { handler, agente, idempotente, verificar, timeoutMs, maxTentativas, concorrencia }
export function registrar(tipo, handler, opts = {}) {
  tipos.set(tipo, { handler, agente: opts.agente || 'sistema', idempotente: opts.idempotente !== false, verificar: opts.verificar, timeoutMs: opts.timeoutMs || 15 * MIN, maxTentativas: opts.maxTentativas || 5, concorrencia: opts.concorrencia || 2, esperaMaxIaMs: opts.esperaMaxIaMs || 7 * 24 * 60 * MIN });
}
export const tiposRegistrados = () => [...tipos.entries()].map(([tipo, t]) => ({ tipo, agente: t.agente, idempotente: t.idempotente, concorrencia: t.concorrencia, max_tentativas: t.maxTentativas }));

const lista = () => store.bag('fila');
const agora = () => new Date().toISOString();
function marcar(t, estado, msg, extra = {}) {
  t.estado = estado; t.atualizado_em = agora(); Object.assign(t, extra);
  (t.historico ||= []).push({ at: t.atualizado_em, estado, msg: String(msg || '').slice(0, 300) });
  if (t.historico.length > 40) t.historico = t.historico.slice(-40);
  store.touch();
}

export function enfileirar(tipo, payload = {}, { chave, cliente, tenant, prioridade = 5, quando, maxTentativas, por = 'sistema', refazer = false } = {}) {
  if (!tipos.has(tipo)) throw new Error(`Tipo de tarefa desconhecido: ${tipo}`);
  if (chave) {
    const ex = lista().find((t) => t.chave === chave && !FINAIS.has(t.estado));
    if (ex) return { tarefa: ex, existente: true };
    if (!refazer) { const feita = lista().find((t) => t.chave === chave && t.estado === 'concluida' && t.unica); if (feita) return { tarefa: feita, existente: true }; }
  }
  const t = {
    id: crypto.randomUUID().slice(0, 12), tipo, chave: chave || null, cliente_id: cliente || null, tenant_id: tenant || null,
    payload, prioridade, tentativas: 0, max_tentativas: maxTentativas || tipos.get(tipo).maxTentativas,
    proxima_em: quando ? new Date(quando).toISOString() : agora(), criado_em: agora(), por, historico: [],
  };
  lista().push(t);
  marcar(t, quando && new Date(quando).getTime() > Date.now() ? 'agendada' : 'pendente', `criada por ${por}`);
  return { tarefa: t, existente: false };
}

export const tarefa = (id) => lista().find((t) => t.id === id);
export function listar({ estado, tipo, cliente, limite = 200 } = {}) {
  return lista().filter((t) => (!estado || t.estado === estado) && (!tipo || t.tipo === tipo) && (!cliente || t.cliente_id === cliente))
    .sort((a, b) => Date.parse(b.atualizado_em) - Date.parse(a.atualizado_em)).slice(0, limite);
}
export function cancelar(id, por = 'admin') {
  const t = tarefa(id); if (!t) return { error: 'Tarefa não encontrada.' };
  if (FINAIS.has(t.estado)) return { error: `A tarefa já está "${ESTADOS[t.estado]}".` };
  if (t.estado === 'em_execucao') { t.cancelar = true; store.touch(); return { ok: true, aviso: 'A tarefa está em execução: será cancelada assim que a etapa atual terminar.' }; }
  marcar(t, 'cancelada', `cancelada por ${por}`, { lock: null });
  store.log({ type: 'tarefa_cancelada', id, tipo: t.tipo, by: por });
  return { ok: true, tarefa: t };
}
export function reprocessar(id, por = 'admin') {
  const t = tarefa(id); if (!t) return { error: 'Tarefa não encontrada.' };
  if (!['falhou', 'cancelada', 'aguardando_ia', 'aguardando_integracao', 'nova_tentativa'].includes(t.estado)) return { error: `Não dá para reprocessar uma tarefa "${ESTADOS[t.estado]}".` };
  marcar(t, 'pendente', `reprocessada por ${por}`, { tentativas: 0, proxima_em: agora(), erro: null, lock: null, cancelar: false });
  store.log({ type: 'tarefa_reprocessada', id, tipo: t.tipo, by: por });
  cutucar();
  return { ok: true, tarefa: t };
}

/* ------------------------------------------------------------------ pausa */
const pausas = () => { const s = store.settings(); return { emergencia: !!s.automacoes_pausadas, agentes: s.agentes_pausados || [] }; };
export const emergenciaAtiva = () => pausas().emergencia;
export const agentePausado = (agente) => pausas().emergencia || pausas().agentes.includes(agente);
export function pausarEmergencia(on, por = 'admin') {
  store.setSettings({ automacoes_pausadas: !!on, automacoes_pausadas_em: on ? agora() : null, automacoes_pausadas_por: on ? por : null });
  store.log({ type: on ? 'emergencia_pausar' : 'emergencia_retomar', by: por });
  if (!on) cutucar();
  return { ok: true, pausado: !!on };
}
export function pausarAgente(agente, on, por = 'admin') {
  const l = new Set(store.settings().agentes_pausados || []);
  if (on) l.add(agente); else l.delete(agente);
  store.setSettings({ agentes_pausados: [...l] });
  store.log({ type: on ? 'agente_pausado' : 'agente_retomado', agente, by: por });
  if (!on) cutucar();
  return { ok: true, agentes_pausados: [...l] };
}

/* ------------------------------------------------------------------ worker */
const rodando = new Map(); // id -> promessa
export const worker = { ativo: false, ultimo_ciclo: null, ultimo_sucesso: null, ciclos: 0, iniciado_em: null, boot: BOOT };
const LIMITE_GLOBAL = () => Math.max(1, Number(process.env.WORKER_CONCURRENCY || 4));
const LEASE_FOLGA = 2 * MIN;
const backoff = (n) => Math.min(6 * 60 * MIN, 30e3 * 2 ** Math.max(0, n - 1)) + Math.floor(Math.random() * 5000);

function podeRodar(t) {
  const def = tipos.get(t.tipo); if (!def) return false;
  if (agentePausado(def.agente)) return false;
  const doTipo = [...rodando.keys()].map(tarefa).filter((x) => x?.tipo === t.tipo);
  if (doTipo.length >= def.concorrencia) return false;
  if (t.cliente_id && doTipo.some((x) => x.cliente_id === t.cliente_id)) return false; // 1 por cliente e tipo
  return true;
}

async function executar(t) {
  const def = tipos.get(t.tipo);
  t.tentativas++;
  marcar(t, 'em_execucao', `tentativa ${t.tentativas} de ${t.max_tentativas}`, { iniciado_em: agora(), lock: { boot: BOOT, ate: new Date(Date.now() + def.timeoutMs + LEASE_FOLGA).toISOString() } });
  await store.flush(); // a marca "em execução" precisa estar gravada ANTES do efeito externo (base da recuperação)
  const t0 = Date.now(); let timer;
  try {
    const r = await Promise.race([
      def.handler(t.payload, t),
      new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error(`tempo esgotado (${Math.round(def.timeoutMs / 1000)} s)`), { timeout: true })), def.timeoutMs); }),
    ]);
    if (t.cancelar) { marcar(t, 'cancelada', 'cancelada durante a execução', { lock: null, resultado: r ?? null }); return; }
    marcar(t, 'concluida', 'concluída', { lock: null, resultado: r ?? null, concluido_em: agora(), ms: Date.now() - t0, erro: null });
    worker.ultimo_sucesso = agora();
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 400);
    if (e?.aguardar) {
      // não gasta tentativa: a causa é externa (IA fora, integração ausente, recurso ocupado)
      t.tentativas = Math.max(0, t.tentativas - 1);
      const desde = t.aguardando_desde || agora();
      if (e.aguardar !== 'adiar' && Date.now() - Date.parse(desde) > def.esperaMaxIaMs) { marcar(t, 'falhou', `esperou demais: ${msg}`, { lock: null, erro: msg, precisa_intervencao: true }); return; }
      const ate = e.ateMs && e.ateMs > Date.now() ? e.ateMs : Date.now() + (e.aguardar === 'adiar' ? 30e3 : 5 * MIN);
      marcar(t, e.aguardar === 'adiar' ? 'nova_tentativa' : e.aguardar, msg, { lock: null, erro: msg, proxima_em: new Date(ate).toISOString(), aguardando_desde: e.aguardar === 'adiar' ? t.aguardando_desde : desde });
      return;
    }
    if (t.tentativas >= t.max_tentativas) {
      marcar(t, 'falhou', `falhou após ${t.tentativas} tentativa(s): ${msg}`, { lock: null, erro: msg, precisa_intervencao: true });
      store.log({ type: 'tarefa_falhou', id: t.id, tipo: t.tipo, cliente: t.cliente_id, erro: msg });
    } else {
      marcar(t, 'nova_tentativa', msg, { lock: null, erro: msg, proxima_em: new Date(Date.now() + backoff(t.tentativas)).toISOString() });
    }
  } finally { clearTimeout(timer); }
}

export async function ciclo() {
  worker.ultimo_ciclo = agora(); worker.ciclos++;
  const now = Date.now();
  // trava vencida de outro boot (ou deste, por timeout perdido): recupera
  for (const t of lista()) if (t.estado === 'em_execucao' && !rodando.has(t.id) && (t.lock?.boot !== BOOT || Date.parse(t.lock?.ate || 0) < now)) await recuperar(t);
  const prontas = lista().filter((t) => PRONTOS.has(t.estado) && Date.parse(t.proxima_em || 0) <= now)
    .sort((a, b) => a.prioridade - b.prioridade || Date.parse(a.criado_em) - Date.parse(b.criado_em));
  for (const t of prontas) {
    if (rodando.size >= LIMITE_GLOBAL()) break;
    if (!podeRodar(t)) continue;
    const p = executar(t).catch((e) => console.error('[fila]', t.tipo, e.message)).finally(() => rodando.delete(t.id));
    rodando.set(t.id, p);
  }
  podar();
}

async function recuperar(t) {
  const def = tipos.get(t.tipo);
  if (!def) { marcar(t, 'falhou', 'tipo de tarefa não existe mais nesta versão', { lock: null }); return; }
  if (def.idempotente) { marcar(t, 'nova_tentativa', 'recuperada após reinício do servidor (tarefa idempotente: segura para repetir)', { lock: null, proxima_em: agora() }); return; }
  if (def.verificar) {
    try {
      const v = await def.verificar(t.payload, t);
      if (v?.feito) { marcar(t, 'concluida', 'recuperada após reinício: a plataforma externa confirma que já foi feito', { lock: null, resultado: v }); return; }
      if (v?.nao_feito) { marcar(t, 'nova_tentativa', 'recuperada após reinício: a plataforma externa confirma que não foi feito', { lock: null, proxima_em: agora() }); return; }
    } catch (e) { /* sem como verificar agora: cai no incerto */ }
  }
  marcar(t, 'falhou', 'resultado incerto: o servidor reiniciou durante a execução. Confira na plataforma externa antes de reprocessar.', { lock: null, incerto: true, precisa_intervencao: true });
  store.log({ type: 'tarefa_incerta', id: t.id, tipo: t.tipo, cliente: t.cliente_id });
}

// Guarda as tarefas finalizadas por 14 dias (no máximo 500) para auditoria; as abertas nunca são apagadas.
function podar() {
  const l = lista(); const finais = l.filter((t) => FINAIS.has(t.estado));
  if (finais.length <= 500 && !finais.some((t) => Date.now() - Date.parse(t.atualizado_em) > 14 * 24 * 60 * MIN)) return;
  const manter = new Set(finais.sort((a, b) => Date.parse(b.atualizado_em) - Date.parse(a.atualizado_em)).filter((t) => Date.now() - Date.parse(t.atualizado_em) <= 14 * 24 * 60 * MIN).slice(0, 500).map((t) => t.id));
  const nova = l.filter((t) => !FINAIS.has(t.estado) || manter.has(t.id));
  l.length = 0; l.push(...nova); store.touch();
}

let intervalo = null; let pendenteCutucar = null;
export function cutucar() { if (!worker.ativo || pendenteCutucar) return; pendenteCutucar = setTimeout(() => { pendenteCutucar = null; ciclo().catch((e) => console.error('[fila]', e.message)); }, 50); pendenteCutucar.unref?.(); }
export function iniciarWorker(ms = Number(process.env.WORKER_INTERVAL_MS || 5000)) {
  if (worker.ativo) return;
  worker.ativo = true; worker.iniciado_em = agora();
  ciclo().catch((e) => console.error('[fila]', e.message));
  intervalo = setInterval(() => ciclo().catch((e) => console.error('[fila]', e.message)), ms); intervalo.unref?.();
}
export function pararWorker() { worker.ativo = false; clearInterval(intervalo); }
export const emExecucao = () => [...rodando.keys()];

export function resumo() {
  const l = lista(); const por = {}; for (const k of Object.keys(ESTADOS)) por[k] = 0;
  for (const t of l) por[t.estado] = (por[t.estado] || 0) + 1;
  const abertas = l.filter((t) => PRONTOS.has(t.estado));
  const maisAntiga = abertas.reduce((m, t) => Math.min(m, Date.parse(t.proxima_em || t.criado_em)), Infinity);
  const concl = l.filter((t) => t.estado === 'concluida' && t.ms > 0).slice(-50);
  return {
    por_estado: por, total: l.length, em_execucao: rodando.size,
    atraso_max_min: Number.isFinite(maisAntiga) && maisAntiga < Date.now() ? Math.round((Date.now() - maisAntiga) / MIN) : 0,
    tempo_medio_ms: concl.length ? Math.round(concl.reduce((a, t) => a + t.ms, 0) / concl.length) : null,
    worker: { ...worker, em_execucao: rodando.size, limite: LIMITE_GLOBAL() },
  };
}
