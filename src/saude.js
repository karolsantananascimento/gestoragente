// Saúde Operacional: o retrato real do sistema para a administração geral. Nada aqui chama API externa paga;
// "testar conexão" é uma ação separada e explícita. Nenhum segredo sai daqui (logs passam por sanitizar()).
import { config, platformStatus, socialStatus } from './config.js';
import { store } from './store.js';
import * as gerente from './ia/gerente.js';
import * as fila from './fila.js';
import * as alertas from './alertas.js';
import { usoDoMes, usoGlobalDoMes } from './saas/uso.js';
import { projetos } from './saas/tenants.js';
import { emailConfigurado } from './notificar.js';

const INICIO = Date.now();
export const AGENTES = [
  { id: 'hugo', nome: 'Hugo (planejamento e texto)', usa_ia: true, origens: ['auto_hugo', 'chat'] },
  { id: 'luiz', nome: 'Luiz (design)', usa_ia: false, origens: ['auto_luiz_roteiro'] },
  { id: 'vitor', nome: 'Vítor (vídeo)', usa_ia: false, origens: [] },
  { id: 'mariana', nome: 'Mariana (publicação)', usa_ia: false, origens: [] },
  { id: 'camila', nome: 'Camila (tráfego pago)', usa_ia: true, origens: ['segmentacao'] },
  { id: 'felipe', nome: 'Felipe (comercial)', usa_ia: true, origens: ['felipe'] },
];

// Remove do que vai para a tela qualquer valor que pareça segredo (tokens, chaves, senhas, cabeçalhos de autenticação).
const CHAVE_SECRETA = /token|secret|senha|password|api[_-]?key|authorization|cookie|pin|refresh/i;
const VALOR_SECRETO = /\b(sk-[A-Za-z0-9_-]{10,}|sk-ant-[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|EAA[A-Za-z0-9]{20,}|ya29\.[A-Za-z0-9_-]{20,}|Bearer\s+[A-Za-z0-9._-]{10,})/g;
export function sanitizar(v, prof = 0) {
  if (prof > 6) return '[…]';
  if (typeof v === 'string') return v.replace(VALOR_SECRETO, '[oculto]');
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => sanitizar(x, prof + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, CHAVE_SECRETA.test(k) ? '[oculto]' : sanitizar(x, prof + 1)]));
  return v;
}

const ultimoAudit = (tipos, filtro = () => true) => store.audit().find((a) => tipos.includes(a.type) && filtro(a))?.at || null;

function integracoes() {
  const p = platformStatus(); const s = socialStatus();
  const ultimaPublicacao = (canal) => ultimoAudit(['content_published'], (a) => a.canal === canal && a.status === 'publicado');
  const ultimoErro = (canal) => ultimoAudit(['content_published'], (a) => a.canal === canal && a.status === 'erro');
  // Classificação honesta: uma tela de configuração NÃO é prova de funcionamento. Só "validada" com operação real recente.
  const classe = (configurada, { ok, erro, externa, naoImpl } = {}) => {
    if (naoImpl) return 'nao_implementada';
    if (!configurada) return externa ? 'dependente_autorizacao' : 'indisponivel';
    if (ok && (!erro || Date.parse(ok) > Date.parse(erro))) return 'operacional_validada';
    if (ok && erro) return 'parcial';
    if (erro) return 'parcial';
    return 'configurada_nao_validada';
  };
  const itens = [
    { id: 'instagram', nome: 'Instagram (publicação)', configurada: s.instagram, ok: ultimaPublicacao('instagram'), erro: ultimoErro('instagram') },
    { id: 'facebook', nome: 'Facebook (página)', configurada: s.facebook, ok: ultimaPublicacao('facebook'), erro: ultimoErro('facebook') },
    { id: 'linkedin_post', nome: 'LinkedIn (publicação)', configurada: s.linkedin || !!store.integ('linkedin'), ok: ultimaPublicacao('linkedin'), erro: ultimoErro('linkedin'), externa: true },
    { id: 'meta_ads', nome: 'Meta Ads', configurada: p.meta, ok: ultimoAudit(['executed'], (a) => String(a.tool || '').startsWith('meta_')), erro: ultimoAudit(['failed'], (a) => String(a.tool || '').startsWith('meta_')) },
    { id: 'google_ads', nome: 'Google Ads', configurada: p.google, ok: ultimoAudit(['executed'], (a) => String(a.tool || '').startsWith('google_')), erro: ultimoAudit(['failed'], (a) => String(a.tool || '').startsWith('google_')), externa: true },
    { id: 'linkedin_ads', nome: 'LinkedIn Ads', configurada: p.linkedin, externa: true },
    { id: 'whatsapp', nome: 'WhatsApp Business', configurada: p.whatsapp, ok: ultimoAudit(['venda_whatsapp_ok', 'lead_msg_enviada']), externa: true },
    { id: 'email', nome: 'E-mail (Resend)', configurada: emailConfigurado(), ok: ultimoAudit(['pedido_email'], (a) => a.ok), erro: ultimoAudit(['pedido_email'], (a) => a.ok === false) },
    { id: 'imagem', nome: 'Geração de imagem (OpenAI)', configurada: !!config.openaiKey && !config.dryRun, ok: ultimoAudit(['imagem_gerada']) },
    { id: 'video', nome: 'Render de vídeo', configurada: !!config.renderWorkerToken },
    { id: 'tiktok', nome: 'TikTok', configurada: false, naoImpl: true },
    { id: 'google_analytics', nome: 'Google Analytics', configurada: false, naoImpl: true },
    { id: 'crm_externo', nome: 'CRM externo', configurada: false, naoImpl: true, detalhe: 'O CRM é interno (aba Comercial); não há integração com CRM de terceiros.' },
  ];
  return itens.map((i) => ({ id: i.id, nome: i.nome, situacao: classe(i.configurada, i), ultima_operacao_ok: i.ok || null, ultimo_erro: i.erro || null, detalhe: i.detalhe || '' }));
}

function agentes() {
  const pausados = store.settings().agentes_pausados || [];
  const tarefas = fila.listar({ limite: 2000 });
  const tipoDoAgente = Object.fromEntries(fila.tiposRegistrados().map((t) => [t.tipo, t.agente]));
  const sinais = {
    hugo: () => ultimoAudit(['auto_hugo']), luiz: () => ultimoAudit(['auto_criativos', 'criativo_recriado', 'content_art']), vitor: () => ultimoAudit(['content_video', 'render_pronto']),
    mariana: () => ultimoAudit(['content_published'], (a) => a.status === 'publicado'), camila: () => ultimoAudit(['executed', 'simulated']), felipe: () => ultimoAudit(['lead_msg_enviada', 'venda_whatsapp_ok', 'lead_novo']),
  };
  return AGENTES.map((a) => {
    const minhas = tarefas.filter((t) => tipoDoAgente[t.tipo] === a.id);
    const pausado = fila.emergenciaAtiva() || pausados.includes(a.id);
    const dependeIA = a.usa_ia && !gerente.algumDisponivel();
    return {
      ...a, pausado, pausado_por_emergencia: fila.emergenciaAtiva(),
      situacao: pausado ? 'pausado' : dependeIA ? 'operacional_com_limitacoes' : 'operacional',
      ultima_execucao_ok: sinais[a.id]?.() || null,
      tarefas: { pendentes: minhas.filter((t) => ['pendente', 'agendada', 'nova_tentativa'].includes(t.estado)).length, aguardando_ia: minhas.filter((t) => t.estado === 'aguardando_ia').length, falhas: minhas.filter((t) => t.estado === 'falhou').length },
    };
  });
}

function custos() {
  const g = usoGlobalDoMes();
  const porProjeto = projetos().map((p) => { const u = usoDoMes(p.id); return { id: p.id, nome: p.nome, custo_usd: u.custo_usd, teto_usd: u.teto_usd, chamadas: u.chamadas, tokens: u.input + u.output + u.cache_read + u.cache_write, por_cliente: u.por_cliente, por_agente: u.por_origem, por_provedor: u.por_provedor || {}, aproveitamento_cache: u.aproveitamento_cache }; });
  const nomes = Object.fromEntries(store.clientes().map((c) => [c.id, c.nome]));
  const porCliente = {}; const porAgente = {}; const porProvedor = {};
  for (const p of porProjeto) {
    for (const [k, v] of Object.entries(p.por_cliente || {})) porCliente[k] = (porCliente[k] || 0) + v;
    for (const [k, v] of Object.entries(p.por_agente || {})) porAgente[k] = (porAgente[k] || 0) + v;
    for (const [k, v] of Object.entries(p.por_provedor || {})) porProvedor[k] = (porProvedor[k] || 0) + v;
  }
  const ord = (o, nome = (k) => k) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ id: k, nome: nome(k), custo_usd: +v.toFixed(4) }));
  return { mes: g.mes, total_usd: g.custo_usd, chamadas: g.chamadas, estimado: true, teto_global_usd: gerente.estado().teto_global_usd, por_projeto: porProjeto.map(({ por_cliente, por_agente, por_provedor, ...r }) => r), por_cliente: ord(porCliente, (k) => nomes[k] || k), por_agente: ord(porAgente), por_provedor: ord(porProvedor) };
}

const NIVEL = { operacional: 0, limitado: 1, instavel: 2, indisponivel: 3 };
export async function montar() {
  const banco = await store.ping();
  const r = fila.resumo();
  const ia = gerente.estado();
  const workerOk = r.worker.ativo && Date.now() - Date.parse(r.worker.ultimo_ciclo || 0) < 2 * 60e3;
  const incid = alertas.abertos();
  const componentes = {
    backend: 'operacional',
    banco: banco.ok ? (banco.ms > 1500 ? 'instavel' : 'operacional') : 'indisponivel',
    worker: workerOk ? 'operacional' : 'indisponivel',
    filas: r.atraso_max_min > 30 ? 'instavel' : r.por_estado.falhou && fila.listar({ estado: 'falhou', limite: 50 }).some((t) => Date.now() - Date.parse(t.atualizado_em) < 24 * 3600e3) ? 'limitado' : 'operacional',
    ia: !gerente.algumConfigurado() ? 'limitado' : gerente.algumDisponivel() ? (ia.provedores.some((p) => p.autorizado && p.configurado && p.situacao !== 'operacional') ? 'limitado' : 'operacional') : 'limitado',
  };
  // IA fora deixa o sistema "com limitações" (a execução continua); banco ou worker fora deixa "indisponível".
  let geral = Object.values(componentes).reduce((m, s) => (NIVEL[s] > NIVEL[m] ? s : m), 'operacional');
  if (incid.some((i) => i.severidade === 'critico') && geral === 'operacional') geral = 'limitado';
  return {
    gerado_em: new Date().toISOString(), geral, componentes,
    emergencia: { ativa: fila.emergenciaAtiva(), por: store.settings().automacoes_pausadas_por || null, em: store.settings().automacoes_pausadas_em || null },
    backend: { uptime_s: Math.round((Date.now() - INICIO) / 1000), memoria_mb: Math.round(process.memoryUsage().rss / 1048576), node: process.version, versao: (process.env.RENDER_GIT_COMMIT || '').slice(0, 7) || 'local', modo: config.dryRun ? 'simulação (DRY_RUN)' : 'real', instancia: process.env.RENDER_INSTANCE_ID || null },
    banco,
    fila: { ...r, tipos: fila.tiposRegistrados(), recentes: fila.listar({ limite: 40 }).map((t) => ({ id: t.id, tipo: t.tipo, estado: t.estado, rotulo: fila.ESTADOS[t.estado], cliente: t.cliente_id, tentativas: t.tentativas, max_tentativas: t.max_tentativas, erro: t.erro || null, proxima_em: t.proxima_em, atualizado_em: t.atualizado_em, criado_em: t.criado_em, ms: t.ms || null, incerto: !!t.incerto })) },
    integracoes: integracoes(),
    ia: { ...ia, eventos: ia.eventos.slice(0, 30) },
    agentes: agentes(),
    custos: custos(),
    incidentes: { abertos: incid, historico: alertas.historico(40), limiares: alertas.limiares() },
    acoes_incertas: store.actions().filter((a) => a.status === 'uncertain').map((a) => ({ id: a.id, resumo: a.summary, erro: a.error })),
  };
}

export const logs = (n = 100, tipo) => store.audit().filter((a) => !tipo || a.type === tipo).slice(0, Math.min(500, n)).map((a) => sanitizar(a));
