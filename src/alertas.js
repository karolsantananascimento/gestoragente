// Alertas preventivos. A cada minuto as condições são reavaliadas: cada condição ativa vira um INCIDENTE identificado
// por uma chave estável. Mesmo incidente não gera notificação repetida (só ao abrir e, se continuar aberto, de novo
// depois de ALERT_RENOTIFY_H horas). Quando a condição some, o incidente é resolvido e fica no histórico.
import { store } from './store.js';
import { config } from './config.js';
import { httpJson } from './http.js';
import * as gerente from './ia/gerente.js';
import * as fila from './fila.js';
import { usoDoMes } from './saas/uso.js';
import { projetos } from './saas/tenants.js';

const H = 3600e3;
const incidentes = () => store.bag('incidentes');
export const limiares = () => { const l = store.settings().alerta_limiares; return Array.isArray(l) && l.length ? l.map(Number).filter((x) => x > 0 && x <= 100).sort((a, b) => a - b) : [70, 85, 95]; };
const mesAtual = () => new Date().toISOString().slice(0, 7);
const hoje = () => new Date().toISOString().slice(0, 10);

// Condições ativas agora: [{ chave, tipo, severidade: critico|alerta|info, titulo, detalhe }]
export function condicoes() {
  const out = [];
  const add = (chave, tipo, severidade, titulo, detalhe = '') => out.push({ chave, tipo, severidade, titulo, detalhe: String(detalhe).slice(0, 400) });

  // IA: crédito, chave, instabilidade e indisponibilidade total
  const est = gerente.estado();
  for (const p of est.provedores.filter((x) => x.configurado && x.autorizado)) {
    const d = p.disjuntor;
    if (d.estado === 'fechado') continue;
    if (d.tipo === 'credito') add(`ia_credito:${p.id}`, 'ia_credito', 'critico', `${p.nome} sem crédito`, `Saldo desconhecido; o provedor recusou por faturamento. ${d.motivo}`);
    else if (d.tipo === 'auth') add(`ia_auth:${p.id}`, 'ia_auth', 'critico', `Chave de ${p.nome} recusada`, d.motivo);
    else add(`ia_instavel:${p.id}`, 'ia_instavel', 'alerta', `${p.nome} instável (${gerente.rotuloErro(d.tipo)})`, d.motivo);
  }
  if (gerente.algumConfigurado() && !gerente.algumDisponivel()) add('ia_indisponivel', 'ia_indisponivel', 'critico', 'Nenhum provedor de IA disponível', `Tarefas de IA ficam guardadas em "Aguardando IA"; publicação, métricas, leads e regras seguem funcionando. ${gerente.motivoIndisponivel()}`);

  // Orçamento de IA: 70/85/95% (configurável) do teto de cada projeto
  const lims = limiares();
  for (const p of projetos()) {
    const u = usoDoMes(p.id);
    if (!u.teto_usd) continue;
    const pct = (u.custo_usd / u.teto_usd) * 100;
    const nivel = [...lims].reverse().find((l) => pct >= l);
    if (nivel) add(`orcamento:${p.id}:${mesAtual()}:${nivel}`, 'orcamento', nivel >= 95 ? 'critico' : 'alerta', `${p.nome}: ${Math.round(pct)}% do teto de IA do mês`, `US$ ${u.custo_usd.toFixed(2)} de US$ ${u.teto_usd} (custo estimado pelos tokens).`);
    // consumo anormal: hoje > 3× a média diária dos dias anteriores do mês (com pelo menos 3 dias de histórico)
    const dias = Object.entries(u.por_dia || {}).filter(([d]) => d !== hoje());
    const hj = u.por_dia?.[hoje()] || 0;
    if (dias.length >= 3) { const media = dias.reduce((a, [, v]) => a + v, 0) / dias.length; if (hj > Math.max(1, media * 3)) add(`consumo_anormal:${p.id}:${hoje()}`, 'consumo_anormal', 'alerta', `${p.nome}: consumo de IA anormal hoje`, `US$ ${hj.toFixed(2)} hoje contra média de US$ ${media.toFixed(2)}/dia.`); }
  }

  // Worker e fila
  const r = fila.resumo();
  if (r.worker.ativo && Date.now() - Date.parse(r.worker.ultimo_ciclo || 0) > 2 * 60e3) add('worker_parado', 'worker', 'critico', 'Worker da fila parado', `Último ciclo: ${r.worker.ultimo_ciclo}.`);
  const abertas = r.por_estado.pendente + r.por_estado.nova_tentativa + r.por_estado.agendada;
  if (r.atraso_max_min > 30 || abertas > 50) add('fila_congestionada', 'fila', 'alerta', 'Fila de tarefas congestionada', `${abertas} tarefa(s) aguardando; a mais atrasada há ${r.atraso_max_min} min.`);
  for (const t of fila.listar({ estado: 'falhou', limite: 20 }).filter((x) => x.precisa_intervencao && Date.now() - Date.parse(x.atualizado_em) < 3 * 24 * H)) add(`tarefa_falhou:${t.id}`, 'tarefa', 'alerta', `Tarefa com falha: ${t.tipo}`, t.erro || '');
  if (r.por_estado.aguardando_ia > 0 && !gerente.algumDisponivel()) add('tarefas_aguardando_ia', 'tarefa', 'info', `${r.por_estado.aguardando_ia} tarefa(s) aguardando IA`, 'Voltam sozinhas quando um provedor ficar disponível.');

  // Publicações: token expirado, resultado incerto, erro, atraso
  for (const it of store.content()) {
    if (it.arquivado || !it.data_publicacao || Date.now() - Date.parse(it.data_publicacao) > 7 * 24 * H) continue;
    for (const [canal, cs] of Object.entries(it.canais_status || {})) {
      if (cs?.token_expirado) add(`token_expirado:${it.cliente_id}:${canal}`, 'integracao', 'critico', `Token de ${canal} expirado (${it.marca || it.cliente_id})`, 'Reconecte a conta na aba Integrações / Chaves do cliente.');
      else if (cs?.status === 'incerto') add(`publicacao_incerta:${it.id}:${canal}`, 'publicacao', 'alerta', `Publicação incerta: "${it.titulo}" (${canal})`, cs.detalhe);
      else if (cs?.status === 'erro') add(`publicacao_erro:${it.id}:${canal}`, 'publicacao', 'alerta', `Falha ao publicar "${it.titulo}" (${canal})`, cs.detalhe);
      else if (cs?.status === 'na_fila' && Date.now() - Date.parse(it.data_publicacao) > 30 * 60e3) add(`publicacao_atrasada:${it.id}:${canal}`, 'publicacao', 'alerta', `Publicação atrasada: "${it.titulo}" (${canal})`, cs.detalhe || 'Na fila há mais de 30 min depois do horário.');
    }
  }
  for (const a of store.actions().filter((x) => x.status === 'uncertain').slice(0, 10)) add(`acao_incerta:${a.id}`, 'campanha', 'alerta', `Alteração de campanha incerta: ${a.summary}`, a.error || '');
  if (fila.emergenciaAtiva()) add('emergencia', 'governanca', 'info', 'Automações pausadas (emergência)', `Pausadas por ${store.settings().automacoes_pausadas_por || '?'} em ${store.settings().automacoes_pausadas_em || '?'}.`);
  return out;
}

async function notificar(inc) {
  const para = String(process.env.ALERT_EMAIL || process.env.PEDIDOS_EMAIL || config.adminEmail || '').trim();
  if (!config.resendKey || !config.mailFrom || !para) return { enviado: false, motivo: 'e-mail não configurado' };
  try {
    await httpJson('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${config.resendKey}` }, body: { from: config.mailFrom, to: [para], subject: `[GestorAgent] ${inc.severidade === 'critico' ? 'CRÍTICO' : 'Alerta'}: ${inc.titulo}`, text: `${inc.titulo}\n\n${inc.detalhe}\n\nAberto em ${inc.aberto_em}. Veja a Saúde Operacional no painel.` } });
    return { enviado: true };
  } catch (e) { return { enviado: false, motivo: String(e.message).slice(0, 200) }; }
}

export async function avaliar() {
  const ativas = condicoes(); const chaves = new Set(ativas.map((c) => c.chave));
  const l = incidentes(); const agora = new Date().toISOString();
  const renotificar = Number(process.env.ALERT_RENOTIFY_H || 24) * H;
  for (const c of ativas) {
    let inc = l.find((x) => x.chave === c.chave && !x.resolvido_em);
    if (!inc) { inc = { id: c.chave.replace(/[^\w:-]/g, '').slice(0, 60) + ':' + Date.now().toString(36), ...c, aberto_em: agora, ultimo_em: agora, contagem: 1 }; l.unshift(inc); store.log({ type: 'incidente_aberto', chave: c.chave, severidade: c.severidade, titulo: c.titulo }); }
    else Object.assign(inc, { ultimo_em: agora, contagem: (inc.contagem || 0) + 1, detalhe: c.detalhe, titulo: c.titulo });
    if (c.severidade === 'critico' && (!inc.notificado_em || Date.now() - Date.parse(inc.notificado_em) > renotificar)) {
      inc.notificado_em = agora; // marca antes: falha de envio não vira tentativa a cada minuto
      notificar(inc).then((r) => { inc.notificacao = r; store.touch(); }).catch(() => {});
    }
  }
  for (const inc of l) if (!inc.resolvido_em && !chaves.has(inc.chave)) { inc.resolvido_em = agora; store.log({ type: 'incidente_resolvido', chave: inc.chave }); }
  // histórico: abertos sempre; resolvidos por 30 dias (no máximo 300)
  const manter = l.filter((x) => !x.resolvido_em || Date.now() - Date.parse(x.resolvido_em) < 30 * 24 * H).slice(0, 300);
  if (manter.length !== l.length) { l.length = 0; l.push(...manter); }
  store.touch();
  return { abertos: l.filter((x) => !x.resolvido_em).length };
}
export const abertos = () => incidentes().filter((x) => !x.resolvido_em);
export const historico = (n = 50) => incidentes().slice(0, n);
