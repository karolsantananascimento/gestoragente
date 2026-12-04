import path from 'node:path';
import fs from 'node:fs';
import * as vendas from './vendas.js';
import { atividadeDe } from './atividade.js';
import { catalogo, FORMATOS } from './formatos.js';
import { triar } from './triagem.js';
import { receberMensagem, receberLeadsMeta, receberLeadGenerico } from './vendas.js';
import * as wa from './platforms/whatsapp.js';
import * as metaDm from './platforms/metaDm.js';
import * as emailVendas from './platforms/email.js';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { config, platformStatus, socialStatus, secretFilesUsados } from './config.js';
import { store } from './store.js';
import { salvarAntesDeResponder } from './persistir.js';
import { buildMcpServer } from './mcp.js';
import { diagnostico } from './platforms/social.js';
import * as reddit from './platforms/reddit.js';
import { revisar } from './revisao.js';
import { runTrafego } from './trafegoCmd.js';
import * as linkedin from './platforms/linkedinPost.js';
import { importarPautasDeArquivo, aplicarArtesDeArquivo } from './planilha.js';
import { recursosIA, chat, resetSession, atenderPedidos, criarCriativos, autoDisponivel, autoRodando, rodarTodos, iaStatus, iaComProblema, msgIA, marcarIA, estimarRodada, execucaoDe, previsaoCriativo } from './agent.js';
import { runCommand, pareceProducao } from './commands.js';
import { criarRascunhoDoPedido } from './rascunho.js';
import { verifyGoogleIdToken } from './googleAuth.js';
import { cadastroAutoatendimento, cadastroAberto, diasDeTeste, packDoTeste, planosPublicos } from './saas/cadastro.js';
import { allTools, callTool } from './tools.js';
import { pedirRender, pegarTrabalho, marcarErro, marcarPronto, statusRender } from './renderFila.js';
import { salvarVideo, limparVideos, MAX_VIDEO, TIPOS_VIDEO, MAX_VIDEO_PAUTA, guardarVideoPauta, arquivoDoVideo, apagarVideo, apagarCacheVideo, extDoTipo, VIDEO_URL_RE } from './videos.js';
import { sugerirPublico } from './segmentacao.js';
import { teamInfo } from './team.js';
import { prontidao } from './prontidao.js';
import { cerebroResumo, exportarMemorias, memoriasDoCliente, buscar as buscarCerebro, recarregarCerebro } from './cerebro.js';
import { garantirTenantPadrao, tenantDe, TENANT_PADRAO, ehSuperAdmin, projetoExiste, projetos, tenant as projetoPorId, clientesDoProjeto, projetoDoCliente, criarProjeto, renomearProjeto } from './saas/tenants.js';
import { usoDoMes } from './saas/uso.js';
import { plano } from './saas/planos.js';
import { packs, pack, salvarPack, assinaturas, assinaturaDoCliente, assinaturaDoProjeto, criarAssinatura, editarAssinatura, registrarPagamento, viewAssinatura, resumoAssinaturas, situacao, podePedir, moduloLiberado, modulosDoProjeto, podeCriarCliente, limitesDe, usuariosDoProjeto, convitesDoProjeto, rotinaLiberada, MODULOS, STATUS_ASSINATURA } from './saas/assinaturas.js';
import { verChaves, salvarChaves, validarChavesMeta } from './chaves.js';
import { addSource, refreshSource, removeSource, listSources } from './sources.js';
import { redesDe } from './platforms/social.js';
import { kitCompleto, getCliente, createItem, listItems, editItem, editarLegenda, redistribuirDatas, submitArt, submitVideo, uploadSlides, guardarImagem, requestChanges, createRequest, listRequests, cancelRequest, approveItem, cancelItem, deleteItem, deleteItemsAntes, scheduleItem, tick, planoSemanas, importSeeds, STATUS, reagendarConectados, arquivarItem, restaurarItem, arquivarDoCliente, pautasPedidasHoje, ehVideo, closeRequest } from './content.js';
import { emailDoPedido, emailConfigurado } from './notificar.js';
import { approveAction, rejectAction, pendingActions, proposeAction, recuperarAcoesIncertas } from './guardrails.js';
import * as fila from './fila.js';
import { pedirAtendimento, pedirRecriacao, recriarCarrosseisErrados, pedirAjustes, pedirCriativo, varrerCriativos } from './tarefas.js';
import { ajustarArtesDoItem, ajustarArtesPendentes } from './enquadrar.js';
import * as saude from './saude.js';
import * as alertas from './alertas.js';
import * as gerente from './ia/gerente.js';
import {
  authenticate, loginByVerifiedEmail, signSession, readSession, changePassword,
  listUsers, removeUser, createInvite, inviteInfo, acceptInvite, revokeInvite, pendingInvites, sendInviteEmail,
  signup, pendingSignups, approveSignup,
} from './users.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set('trust proxy', 1); // Render termina o HTTPS num proxy
app.use('/api/media/upload', express.json({ limit: '12mb' }));
app.use('/api/render/:id/capa', express.json({ limit: '12mb' }));
app.use('/api/content/:id/upload', express.json({ limit: '40mb' })); // imagens dos slides em base64
app.use(express.json({ limit: '1mb', verify: (req, _res, buf) => { if (req.originalUrl.startsWith('/hooks/')) req.rawBody = buf; } }));
app.use(salvarAntesDeResponder(store)); // "salvo" na resposta = gravado no banco

const safeEq = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

// --- Autenticação ---
const requireUser = (req, res, next) => {
  const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const user = readSession(token);
  if (!user) return res.status(401).json({ error: 'Sessão inválida ou expirada. Entre novamente.' });
  req.user = user;
  req.tenant = tenantDe(user); // projeto do usuário
  req.projeto = projetoDaRequisicao(req); // projeto em uso nesta requisição
  if (user.role === 'cliente') { const e = escopoCliente(req); if (e) return res.status(e.code || 403).json({ error: e.msg }); }
  else if (req.projeto !== TENANT_PADRAO && !ehSuperAdmin(user)) { const e = escopoProjeto(req); if (e) return res.status(e.code || 403).json({ error: e.msg }); }
  next();
};
// Funções de administradora. O login de cliente passa só nas poucas que a trava abaixo libera (aprovar a própria peça, editar a própria marca).
const requireAdmin = (req, res, next) =>
  req.user.role === 'admin' || req.clientePode ? next() : res.status(403).json({ error: 'Somente administradores podem fazer isso.' });
// Administração geral do SaaS (projetos, assinantes, packs): só os administradores do projeto principal (Disco).
const requireSuper = (req, res, next) => (ehSuperAdmin(req.user) ? next() : res.status(403).json({ error: 'Só a administração geral do Gestor Agent faz isso.' }));

// Projeto em uso: a administração geral escolhe pelo cabeçalho x-projeto (seletor de projeto do painel);
// quem é de um projeto assinante fica sempre preso ao próprio projeto, não importa o que mandar.
function projetoDaRequisicao(req) {
  if (!ehSuperAdmin(req.user)) return req.user.tenant_id || TENANT_PADRAO;
  const p = String(req.get('x-projeto') || '');
  return projetoExiste(p) ? p : TENANT_PADRAO;
}

// Painel de um projeto assinante: só as rotas desta lista, sempre presas aos clientes do próprio projeto.
// Fase 1: conteúdo, pedidos, marca, clientes, equipe e assinatura. Chat livre do time, tráfego, vendas, integrações e chaves
// ficam fora até cada projeto ter as próprias conexões (nunca usam as contas e chaves do Disco).
const ROTAS_PROJETO = [
  { m: 'GET', p: /^\/api\/(me|conta|status|formatos|content|requests|plan|brand|clients|users|render\/status|cerebro\/memorias)$/ },
  { m: 'GET', p: /^\/api\/clients\/([^/]+)(\/sources)?$/, cliente: true },
  { m: 'POST', p: /^\/api\/(password|media\/upload|clients|invites)$/ },
  { m: 'POST', p: /^\/api\/requests$/, modulo: 'conteudo' },
  { m: 'POST', p: /^\/api\/content$/, modulo: 'conteudo' },
  { m: 'POST', p: /^\/api\/content\/(redistribuir|limpar)$/, semId: true, modulo: 'conteudo' },
  { m: 'POST', p: /^\/api\/team\/run$/, modulo: 'conteudo' },
  { m: 'POST', p: /^\/api\/requests\/([^/]+)\/cancel$/, pedido: true },
  { m: 'POST', p: /^\/api\/content\/([^/]+)\/(changes|approve|schedule|cancel|legenda|arquivar|restaurar|upload|art|video|video-upload|renderizar)$/, item: true, modulo: 'conteudo' },
  { m: 'PATCH', p: /^\/api\/content\/([^/]+)$/, item: true, modulo: 'conteudo' },
  { m: 'DELETE', p: /^\/api\/content\/([^/]+)$/, item: true },
  { m: 'POST', p: /^\/api\/clients\/([^/]+)\/(arquivar|restaurar|sources)$/, cliente: true },
  { m: 'POST', p: /^\/api\/clients\/([^/]+)\/sources\/[^/]+\/refresh$/, cliente: true },
  { m: 'DELETE', p: /^\/api\/clients\/([^/]+)\/sources\/[^/]+$/, cliente: true },
  { m: 'PUT', p: /^\/api\/clients\/([^/]+)$/, cliente: true },
  { m: 'PUT', p: /^\/api\/brand$/ },
  { m: 'DELETE', p: /^\/api\/(invites|users)\/[^/]+$/ },
];
const doProjeto = (req, ref) => {
  if (!ref) return null;
  const k = String(ref).trim(); const s = slug(k);
  const l = clientesDoProjeto(req.projeto);
  return l.find((c) => c.id === k) || l.find((c) => slug(c.nome) === s || slug(c.id) === s) || null;
};
function escopoProjeto(req) {
  const r = ROTAS_PROJETO.find((x) => x.m === req.method && x.p.test(req.path));
  if (!r) return { msg: 'Esta função ainda não está disponível no seu projeto.' };
  let id = ''; if (!r.semId) { try { id = decodeURIComponent(r.p.exec(req.path)[1] || ''); } catch { return { code: 400, msg: 'Endereço inválido.' }; } }
  let cid = '';
  if (r.cliente) { const c = doProjeto(req, id); if (!c) return { code: 404, msg: 'Cliente não encontrado.' }; cid = c.id; }
  if (r.item) { const it = store.getContent(id); if (!it || !doProjeto(req, it.cliente_id)) return { code: 404, msg: 'Conteúdo não encontrado.' }; cid = it.cliente_id; }
  if (r.pedido) { const p = store.pedidos().find((x) => x.id === id); if (!p || !doProjeto(req, p.cliente_id)) return { code: 404, msg: 'Pedido não encontrado.' }; cid = p.cliente_id; }
  // Cliente citado na requisição: tem de ser do projeto (vira o id); sem cliente, usa o primeiro do projeto,
  // nunca o cliente padrão do sistema (que é do Disco).
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
  for (const [obj, k] of [[req.query, 'cliente'], [body, 'cliente'], [body, 'cliente_id']]) {
    if (!obj || obj[k] === undefined || obj[k] === '') continue;
    const c = doProjeto(req, obj[k]); if (!c) return { code: 404, msg: 'Cliente não encontrado.' };
    obj[k] = c.id; cid ||= c.id;
  }
  const primeiro = clientesDoProjeto(req.projeto, { arquivados: false })[0] || clientesDoProjeto(req.projeto)[0];
  cid ||= primeiro?.id || '__sem_cliente__';
  if (!req.query.cliente) req.query.cliente = cid;
  if (body && !body.cliente && !/^\/api\/(clients|invites|password|media\/upload)$/.test(req.path)) body.cliente = cid;
  if (r.modulo && cid !== '__sem_cliente__' && !moduloLiberado(cid, r.modulo)) {
    const s = situacao(assinaturaDoCliente(cid));
    return { msg: s.bloqueia ? s.aviso : `O seu pack não inclui ${MODULOS[r.modulo].toLowerCase()}. Fale com a Gestor Agent para mudar de pack.` };
  }
  return null;
}

// Login de cliente (assinante de um pack): só as rotas desta lista, sempre presas ao próprio cliente.
// Tudo o que não está aqui (outros clientes, chat do time, campanhas, chaves, equipe, auditoria) é recusado.
const ROTAS_CLIENTE = [
  { m: 'GET', p: /^\/api\/(me|conta|status|formatos|content|requests|plan|brand|clients)$/ },
  { m: 'GET', p: /^\/api\/clients\/([^/]+)$/, cliente: true },
  { m: 'POST', p: /^\/api\/password$/ },
  { m: 'POST', p: /^\/api\/media\/upload$/ },
  { m: 'POST', p: /^\/api\/requests$/, modulo: 'conteudo' },
  { m: 'POST', p: /^\/api\/requests\/([^/]+)\/cancel$/, pedido: true },
  { m: 'POST', p: /^\/api\/content\/([^/]+)\/changes$/, item: true, modulo: 'conteudo' },
  { m: 'POST', p: /^\/api\/content\/([^/]+)\/approve$/, item: true, modulo: 'conteudo', admin: true },
  { m: 'PUT', p: /^\/api\/brand$/, admin: true },
  { m: 'GET', p: /^\/api\/vendas(\/leads)?$/, modulo: 'vendas' },
];
function escopoCliente(req) {
  const cid = req.user.cliente_id;
  const r = ROTAS_CLIENTE.find((x) => x.m === req.method && x.p.test(req.path));
  if (!r) return { msg: 'Esta função fica com a agência. Pelo seu acesso você envia pedidos, aprova as peças e cuida da sua marca e da sua assinatura.' };
  let id = ''; try { id = decodeURIComponent(r.p.exec(req.path)[1] || ''); } catch { return { code: 400, msg: 'Endereço inválido.' }; }
  if (r.cliente && id !== cid) return { code: 404, msg: 'Cliente não encontrado.' };
  if (r.item && store.getContent(id)?.cliente_id !== cid) return { code: 404, msg: 'Conteúdo não encontrado.' };
  if (r.pedido && store.pedidos().find((p) => p.id === id)?.cliente_id !== cid) return { code: 404, msg: 'Pedido não encontrado.' };
  if (r.modulo && !moduloLiberado(cid, r.modulo)) {
    const s = situacao(assinaturaDoCliente(cid));
    return { msg: s.bloqueia ? s.aviso : `O seu pack não inclui ${MODULOS[r.modulo].toLowerCase()}. Fale com a agência para mudar de pack.` };
  }
  // Qualquer cliente informado na requisição é trocado pelo do próprio login.
  req.query.cliente = cid;
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) { req.body.cliente = cid; delete req.body.cliente_id; }
  req.clientePode = !!r.admin;
  return null;
}

// Aceita a chave no cabeçalho Authorization: Bearer ... (Claude Code, API) ou no próprio endereço
// /mcp/<chave> (conector personalizado do claude.ai, que não permite cabeçalhos).
const requireMcp = (req, res, next) => {
  if (!config.mcpToken) return res.status(503).json({ error: 'MCP_TOKEN não configurado no servidor.' });
  const bearer = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!safeEq(bearer || req.params.key, config.mcpToken)) return res.status(401).json({ error: 'Chave inválida.' });
  next();
};

// Limite de tentativas de login: 8 por 15 min por IP+e-mail
const attempts = new Map();
const limited = (key) => {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || now > a.reset) return false;
  return a.count >= 8;
};
const fail = (key) => {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || now > a.reset) attempts.set(key, { count: 1, reset: now + 15 * 60 * 1000 });
  else a.count++;
};

// Health check do Render: barato (sem banco, sem API externa). O detalhe fica na Saúde Operacional (/api/saude).
app.get('/health', (_req, res) => { const w = fila.worker; res.json({ ok: true, modo: config.dryRun ? 'dry-run' : 'real', worker: w.ativo ? (Date.now() - Date.parse(w.ultimo_ciclo || 0) < 120e3 ? 'ok' : 'atrasado') : 'parado', ia: gerente.algumDisponivel() ? 'ok' : gerente.algumConfigurado() ? 'indisponivel' : 'sem_provedor' }); });

// --- Felipe Macedo (vendas): webhooks públicos (assinados / com chave) e painel ---
const hookLimite = new Map();
const hookOk = (req) => { const k = req.ip; const now = Date.now(); const a = hookLimite.get(k); if (!a || now > a.reset) { hookLimite.set(k, { n: 1, reset: now + 60e3 }); return true; } return ++a.n <= 240; };
app.get(['/hooks/whatsapp', '/hooks/meta-leads', '/hooks/meta-dm'], (req, res) => { const c = wa.verificarChallenge(req.query); return c === null ? res.status(403).end() : res.type('text/plain').send(c); });
app.post('/hooks/whatsapp', (req, res) => {
  if (!hookOk(req)) return res.status(429).end();
  if (!wa.assinaturaValida(req.rawBody, req.get('x-hub-signature-256'))) return res.status(401).end();
  res.sendStatus(200); // responde já; a Meta reenvia se demorar
  for (const m of wa.extrairMensagens(req.body)) receberMensagem(m).catch((e) => console.error('[felipe]', e.message));
});
app.post('/hooks/meta-dm', (req, res) => {
  if (!hookOk(req)) return res.status(429).end();
  if (!wa.assinaturaValida(req.rawBody, req.get('x-hub-signature-256'))) return res.status(401).end();
  res.sendStatus(200);
  for (const m of metaDm.extrairMensagens(req.body)) receberMensagem(m).catch((e) => console.error('[felipe]', e.message));
  // Comentários em posts/anúncios (resposta privada) e Lead Ads, quando a Página aponta só para este webhook.
  (async () => { for (const c of metaDm.extrairComentarios(req.body)) await vendas.receberComentario(c); })().catch((e) => console.error('[felipe]', e.message));
  if (req.body?.object === 'page' && (req.body.entry || []).some((e) => (e.changes || []).some((c) => c.field === 'leadgen'))) receberLeadsMeta(req.body).catch((e) => console.error('[felipe]', e.message));
});
// E-mail: respostas dos leads (Resend Inbound assinado com Svix, ou outro serviço com a chave do webhook).
app.post('/hooks/email', async (req, res) => {
  if (!hookOk(req)) return res.status(429).end();
  const k = req.get('x-hook-key') || req.query.key;
  const porChave = config.vendas.hookKey && safeEq(k, config.vendas.hookKey);
  const porSvix = emailVendas.assinaturaSvixValida(req.rawBody, { 'svix-id': req.get('svix-id'), 'svix-timestamp': req.get('svix-timestamp'), 'svix-signature': req.get('svix-signature') });
  if (!porChave && !porSvix) return res.status(401).json({ error: 'Assinatura ou chave inválida.' });
  if (req.body?.type && req.body.type !== 'email.received') return res.json({ ignorado: req.body.type });
  try {
    const m = await emailVendas.extrairRecebido(req.body);
    if (!m) return res.json({ ignorado: 'sem remetente' });
    res.json({ ok: true });
    receberMensagem({ canal: 'email', id: m.id || undefined, de: m.de, nome: m.nome, texto: m.texto, assunto: m.assunto, message_id: m.message_id }).catch((e) => console.error('[felipe]', e.message));
  } catch (e) { if (!res.headersSent) res.status(400).json({ error: e.message }); }
});
// Descadastro do e-mail. GET mostra a confirmação (leitores de link não descadastram sozinhos); POST confirma (inclui "one-click" do Gmail).
const paginaSair = (titulo, corpo) => `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titulo}</title><body style="font-family:Arial,sans-serif;max-width:480px;margin:60px auto;padding:0 16px;color:#222;background:#fff"><h1 style="font-size:20px">${titulo}</h1>${corpo}</body></html>`;
app.get('/hooks/email/sair', (req, res) => {
  const l = String(req.query.l || ''), t = String(req.query.t || '');
  if (!emailVendas.tokenSairValido(l, t)) return res.status(400).type('html').send(paginaSair('Link inválido', '<p>Este link de descadastro não é válido.</p>'));
  const q = new URLSearchParams({ l, t }).toString();
  res.type('html').send(paginaSair('Parar de receber e-mails?', `<form method="post" action="/hooks/email/sair?${q}"><p>Confirme e não enviaremos mais e-mails comerciais para você.</p><button style="padding:10px 18px;font-size:15px">Confirmar descadastro</button></form>`));
});
app.post('/hooks/email/sair', express.urlencoded({ extended: false }), (req, res) => {
  if (!hookOk(req)) return res.status(429).end();
  const r = vendas.sairEmail(String(req.query.l || ''), String(req.query.t || ''));
  if (r.error) return res.status(400).type('html').send(paginaSair('Link inválido', '<p>Este link de descadastro não é válido.</p>'));
  res.type('html').send(paginaSair('Pronto', `<p>Você não vai mais receber e-mails comerciais${r.empresa ? ' da ' + r.empresa.replace(/[<>&"]/g, '') : ''}.</p>`));
});
app.post('/hooks/meta-leads', (req, res) => {
  if (!hookOk(req)) return res.status(429).end();
  if (!wa.assinaturaValida(req.rawBody, req.get('x-hub-signature-256'))) return res.status(401).end();
  res.sendStatus(200);
  receberLeadsMeta(req.body).catch((e) => console.error('[felipe]', e.message));
});
app.post('/hooks/lead', (req, res) => {
  if (!hookOk(req)) return res.status(429).end();
  const k = req.get('x-hook-key') || req.query.key;
  if (!config.vendas.hookKey || !safeEq(k, config.vendas.hookKey)) return res.status(401).json({ error: 'Chave inválida.' });
  res.json(receberLeadGenerico(req.body));
});
const vOut = (res, r) => (r.error ? res.status(400).json({ error: r.error }) : res.json(r.lead ? { lead: vendas.viewLead(r.lead) } : r));
app.get('/api/vendas', requireUser, (req, res) => res.json(vendas.painel(req.query.cliente)));
app.get('/api/vendas/leads', requireUser, (req, res) => res.json({ leads: vendas.listarLeads({ cliente: req.query.cliente || store.cliente()?.id, status: req.query.status }).slice(0, 300).map(vendas.viewLead) }));
app.get('/api/vendas/leads/:id', requireUser, (req, res) => { const l = vendas.getLead(req.params.id); return l ? res.json({ lead: { ...vendas.viewLead(l), mensagens: l.mensagens, etapa: l.etapa, motivo_humano: l.motivo_humano } }) : res.status(404).json({ error: 'Lead não encontrado.' }); });
app.get('/api/vendas/meta-dm', requireUser, requireAdmin, async (_req, res) => { try { res.json(await metaDm.status()); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/vendas/meta-dm/vincular', requireUser, requireAdmin, async (req, res) => {
  try { const r = await metaDm.vincular(config.publicUrl); store.log({ type: 'meta_dm_vinculado', by: req.user.email }); res.json({ ...r, status: await metaDm.status() }); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/vendas/leads', requireUser, requireAdmin, (req, res) => vOut(res, vendas.addLead({ ...req.body, origem: 'manual', consentimento: req.body?.consentimento === true }, req.user.email)));
app.post('/api/vendas/import', requireUser, requireAdmin, (req, res) => {
  if (req.body?.consentimento !== true) return res.status(400).json({ error: 'Confirme que estes contatos autorizaram receber mensagens (LGPD).' });
  vOut(res, vendas.importarCsv(req.body.cliente, req.body.csv, { consentimento: true, by: req.user.email, canal: req.body.canal === 'email' ? 'email' : '' }));
});
app.post('/api/vendas/leads/:id/mensagem', requireUser, requireAdmin, async (req, res) => vOut(res, await vendas.responderManual(req.params.id, req.body?.texto, req.user.email)));
app.post('/api/vendas/leads/:id/humano', requireUser, requireAdmin, (req, res) => vOut(res, vendas.definirHumano(req.params.id, req.body?.humano !== false, req.user.email)));
app.post('/api/vendas/leads/:id/status', requireUser, requireAdmin, (req, res) => vOut(res, vendas.marcarStatus(req.params.id, req.body?.status, req.user.email)));
app.post('/api/vendas/leads/:id/contatar', requireUser, requireAdmin, async (req, res) => vOut(res, await vendas.contatarAgora(req.params.id)));
app.post('/api/vendas/leads/:id/email', requireUser, requireAdmin, async (req, res) => vOut(res, await vendas.contatarPorEmail(req.params.id)));
app.put('/api/vendas/config', requireUser, requireAdmin, (req, res) => vOut(res, vendas.salvarConfig(req.body?.cliente, req.body || {})));
// CRM: consultar a situação dos leads com a mesma chave do webhook de entrada (x-hook-key).
app.get('/hooks/leads', (req, res) => {
  if (!hookOk(req)) return res.status(429).end();
  const k = req.get('x-hook-key') || req.query.key;
  if (!config.vendas.hookKey || !safeEq(k, config.vendas.hookKey)) return res.status(401).json({ error: 'Chave inválida.' });
  const desde = req.query.desde ? String(req.query.desde) : '';
  res.json({ leads: vendas.listarLeads({ cliente: req.query.cliente, status: req.query.status }).filter((l) => !desde || String(l.atualizado_em) > desde).slice(0, 500).map((l) => ({ ...vendas.viewLead(l), qualificacao: l.qualificacao })) });
});
app.post('/api/vendas/disparos', requireUser, (req, res) => vOut(res, vendas.proporDisparo({ cliente: req.body?.cliente, nome: req.body?.nome, filtro: req.body?.filtro || {}, template: req.body?.template, canal: req.body?.canal === 'email' ? 'email' : 'whatsapp', by: req.user.email })));
app.post('/api/vendas/disparos/:id/aprovar', requireUser, requireAdmin, (req, res) => vOut(res, vendas.decidirDisparo(req.params.id, true, req.user.email)));
app.post('/api/vendas/disparos/:id/cancelar', requireUser, requireAdmin, (req, res) => vOut(res, vendas.decidirDisparo(req.params.id, false, req.user.email)));

// --- MCP (conectar no Claude como conector personalizado) ---
app.post(['/mcp', '/mcp/:key'], requireMcp, async (req, res) => {
  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { transport.close(); server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error('[mcp]', e);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Erro interno' }, id: null });
  }
});
app.all(['/mcp', '/mcp/:key'], requireMcp, (_req, res) => res.status(405).json({ error: 'Use POST.' }));

// --- Login, convites e conta ---
app.get('/api/config', (_req, res) =>
  res.json({ googleClientId: config.googleLoginClientId || null, passwordLogin: !config.disablePasswordLogin }));

app.post('/api/login/google', async (req, res) => {
  const key = `${req.ip}|google`;
  if (limited(key)) return res.status(429).json({ error: 'Muitas tentativas. Aguarde 15 minutos.' });
  try {
    const g = await verifyGoogleIdToken(req.body?.credential);
    const user = loginByVerifiedEmail(g.email);
    if (!user) {
      fail(key);
      store.log({ type: 'login_denied', email: g.email, via: 'google' });
      return res.status(403).json({ error: `${g.email} ainda não tem conta. Crie a sua na página inicial (teste grátis) ou peça um convite à administradora.` });
    }
    attempts.delete(key);
    store.log({ type: 'login', email: user.email, via: 'google' });
    res.json({ token: signSession(user, !!req.body?.remember), user: { email: user.email, role: user.role } });
  } catch (e) {
    fail(key);
    res.status(401).json({ error: e.message });
  }
});

// Página de vendas: planos à venda e cadastro com Google (cria projeto em teste grátis, ou só entra se já tiver conta).
app.get('/api/planos', (_req, res) => res.json({ planos: planosPublicos(), cadastro: { aberto: cadastroAberto(), dias_teste: diasDeTeste(), pack: pack(packDoTeste())?.nome || packDoTeste() }, google: !!config.googleLoginClientId }));
app.post('/api/cadastro/google', async (req, res) => {
  const key = `${req.ip}|cadastro`;
  if (limited(key)) return res.status(429).json({ error: 'Muitas tentativas. Aguarde 15 minutos.' });
  try {
    const g = await verifyGoogleIdToken(req.body?.credential);
    const r = cadastroAutoatendimento({ email: g.email, nome: g.name, empresa: req.body?.empresa });
    if (r.error) { if (!r.pedir_empresa) fail(key); return res.status(r.pedir_empresa ? 400 : 403).json(r); }
    const user = loginByVerifiedEmail(r.email);
    if (!user) return res.status(403).json({ error: 'Seu acesso está desativado. Fale com a gente pelo WhatsApp.' });
    store.log({ type: 'login', email: user.email, via: r.novo ? 'cadastro_google' : 'google' });
    res.json({ token: signSession(user, true), novo: r.novo, projeto: r.projeto || null });
  } catch (e) { fail(key); res.status(401).json({ error: e.message }); }
});

// Cadastro com e-mail e senha pela página de vendas: mesmo resultado do Google (projeto, primeiro cliente e teste grátis).
app.post('/api/cadastro', (req, res) => {
  if (config.disablePasswordLogin) return res.status(403).json({ error: 'Cadastro por senha desativado. Use "Continuar com o Google".' });
  const key = `${req.ip}|cadastro`;
  if (limited(key)) return res.status(429).json({ error: 'Muitas tentativas. Aguarde 15 minutos.' });
  const b = req.body || {};
  const r = cadastroAutoatendimento({ email: b.email, nome: b.nome, empresa: b.empresa, senha: String(b.password || '') });
  if (r.error) { fail(key); return res.status(r.ja_existe ? 409 : 400).json(r); }
  const user = loginByVerifiedEmail(r.email);
  store.log({ type: 'login', email: user.email, via: 'cadastro_senha' });
  res.json({ token: signSession(user, true), novo: true, projeto: r.projeto });
});

app.post('/api/accept-invite-google', async (req, res) => {
  try {
    const g = await verifyGoogleIdToken(req.body?.credential);
    const r = acceptInvite(req.body?.token, null, g.email);
    if (r.error) return res.status(400).json({ error: r.error });
    res.json({ token: signSession(r.user, !!req.body?.remember), user: { email: r.user.email, role: r.user.role } });
  } catch (e) {
    res.status(401).json({ error: e.message });
  }
});

app.post('/api/login', (req, res) => {
  if (config.disablePasswordLogin) return res.status(403).json({ error: 'Login por senha desativado. Use "Continuar com Google".' });
  const { email, password } = req.body || {};
  const key = `${req.ip}|${String(email || '').toLowerCase()}`;
  if (limited(key)) return res.status(429).json({ error: 'Muitas tentativas. Aguarde 15 minutos.' });
  const user = authenticate(email, password);
  if (user?.pendente) return res.status(403).json({ error: 'Seu cadastro foi recebido e está aguardando a liberação da administradora.' });
  if (!user) { fail(key); store.log({ type: 'login_failed', email: String(email || '').slice(0, 120) }); return res.status(401).json({ error: 'E-mail ou senha inválidos.' }); }
  attempts.delete(key);
  res.json({ token: signSession(user, !!req.body?.remember), user: { email: user.email, role: user.role } });
});

app.post('/api/signup', (req, res) => {
  if (config.disablePasswordLogin) return res.status(403).json({ error: 'Cadastro por senha desativado.' });
  const key = `${req.ip}|signup`;
  if (limited(key)) return res.status(429).json({ error: 'Muitas tentativas. Aguarde 15 minutos.' });
  fail(key);
  const r = signup(req.body || {});
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ ok: true });
});

app.get('/api/invite-info', (req, res) => {
  const info = inviteInfo(req.query.token);
  if (!info) return res.status(404).json({ error: 'Convite inválido, expirado ou já usado.' });
  res.json(info);
});

app.post('/api/accept-invite', (req, res) => {
  if (config.disablePasswordLogin) return res.status(403).json({ error: 'Cadastro por senha desativado. Use "Continuar com Google".' });
  const { token, password } = req.body || {};
  const r = acceptInvite(token, password);
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ token: signSession(r.user, !!req.body?.remember), user: { email: r.user.email, role: r.user.role } });
});

// Quem está logado e em que projeto. A administração geral recebe também a lista de projetos (seletor do painel).
app.get('/api/me', requireUser, (req, res) => {
  const super_ = ehSuperAdmin(req.user);
  const p = projetoPorId(req.projeto); const a = assinaturaDoProjeto(req.projeto);
  res.json({
    email: req.user.email, role: req.user.role, nome: req.user.nome || '',
    ...(req.user.role === 'cliente' ? { cliente_id: req.user.cliente_id, cliente: getCliente(req.user.cliente_id)?.nome || '' } : {}),
    super: super_,
    projeto: { id: p.id, nome: p.nome, principal: p.id === TENANT_PADRAO, modulos: modulosDoProjeto(p.id), contas: a ? limitesDe(a).contas : null, situacao: a ? situacao(a) : null, pack: a ? pack(a.pack)?.nome || a.pack : null },
    ...(super_ ? { projetos: projetos().map((t) => ({ id: t.id, nome: t.nome, principal: t.id === TENANT_PADRAO })) } : {}),
  });
});

app.post('/api/password', requireUser, (req, res) => {
  const r = changePassword(req.user.email, req.body?.current, req.body?.next);
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ ok: true });
});

// --- Equipe (somente admin) ---
// Cada projeto vê e convida só a própria equipe (projeto em uso). Cadastros abertos são só da administração geral.
const principal = (req) => req.projeto === TENANT_PADRAO;
app.get('/api/users', requireUser, requireAdmin, (req, res) => res.json({ users: listUsers(req.projeto), invites: pendingInvites(req.projeto),
  cadastros: principal(req) && ehSuperAdmin(req.user) ? pendingSignups() : [], link_cadastro: principal(req) ? `${config.publicUrl || `${req.protocol}://${req.get('host')}`}/painel?cadastro=1` : '',
  limite_usuarios: (() => { const a = assinaturaDoProjeto(req.projeto); return a ? limitesDe(a).usuarios : null; })() }));

// Convite para o painel do projeto em uso, respeitando o número de acessos do pack.
async function convidarParaProjeto(req, projetoId, email, role = 'admin') {
  if (!['admin', 'member'].includes(role)) return { error: 'Papel inválido.' };
  const a = assinaturaDoProjeto(projetoId);
  if (a) {
    const lim = limitesDe(a).usuarios; const e = String(email || '').trim().toLowerCase();
    const ocupados = usuariosDoProjeto(projetoId).length + convitesDoProjeto(projetoId).filter((i) => i.email !== e).length;
    if (ocupados >= lim) return { error: `O pack ${pack(a.pack)?.nome || a.pack} permite ${lim} acesso(s) e todos já estão em uso. Remova um acesso ou mude o pack.` };
  }
  const r = createInvite({ email, role, by: req.user.email, tenant_id: projetoId });
  if (r.error) return r;
  const link = `${baseUrl(req)}/painel?invite=${r.token}`;
  const nomeP = projetoId === TENANT_PADRAO ? '' : projetoPorId(projetoId).nome;
  const mail = await sendInviteEmail({ to: r.invite.email, link, by: req.user.email, role: r.invite.role, projeto: nomeP });
  return { convite: { id: r.invite.id, email: r.invite.email, papel: r.invite.role, expira: r.invite.expiresAt, link, email_enviado: mail.sent, email_nota: mail.reason || null } };
}
app.post('/api/invites', requireUser, requireAdmin, async (req, res) => {
  const { email, role } = req.body || {};
  const r = await convidarParaProjeto(req, req.projeto, email, role || 'member');
  if (r.error) return res.status(400).json({ error: r.error });
  const c = r.convite;
  res.json({ id: c.id, email: c.email, role: c.papel, expiresAt: c.expira, link: c.link, emailSent: c.email_enviado, emailNote: c.email_nota });
});

app.delete('/api/invites/:id', requireUser, requireAdmin, (req, res) => {
  if (!pendingInvites(req.projeto).some((i) => i.id === req.params.id)) return res.status(404).json({ error: 'Convite não encontrado.' });
  const r = revokeInvite(req.params.id, req.user.email);
  if (r.error) return res.status(404).json({ error: r.error });
  res.json(r);
});

app.post('/api/users/:email/approve', requireUser, requireSuper, (req, res) => {
  const r = approveSignup(req.params.email, req.body?.role || 'member', req.user.email);
  if (r.error) return res.status(400).json({ error: r.error });
  res.json(r);
});

app.delete('/api/users/:email', requireUser, requireAdmin, (req, res) => {
  if (!listUsers(req.projeto).some((u) => u.email === String(req.params.email).toLowerCase())) return res.status(404).json({ error: 'Usuário não encontrado neste projeto.' });
  const r = removeUser(req.params.email, req.user.email);
  if (r.error) return res.status(400).json({ error: r.error });
  res.json(r);
});

// --- Projetos e assinaturas (administração geral do SaaS). Cada assinante tem um projeto com painel próprio. ---
const baseUrl = (req) => config.publicUrl || `${req.protocol}://${req.get('host')}`;
// Cria um cliente dentro de um projeto. O id é único no sistema inteiro (dois projetos podem ter clientes com o mesmo nome).
function novoClienteNoProjeto(projetoId, nome, meta, by, via) {
  let id = slug(nome) || 'cliente';
  if (store.clientes().some((c) => c.id === id) && projetoId !== TENANT_PADRAO) id = `${id}-${projetoId}`.slice(0, 60);
  for (let i = 2; store.clientes().some((c) => c.id === id); i++) id = `${slug(nome)}-${i}`;
  const c = store.addCliente({ id, nome, tenant_id: projetoId, meta_semanal: meta, padrao: false, contas: {}, marca: { nome }, criado_em: new Date().toISOString() });
  store.log({ type: 'cliente_criado', id: c.id, projeto: projetoId, by, ...(via ? { via } : {}) });
  return c;
}
const viewProjeto = (t) => {
  const a = assinaturaDoProjeto(t.id);
  return { id: t.id, nome: t.nome, principal: t.id === TENANT_PADRAO, criado_em: t.criado_em || null,
    clientes: clientesDoProjeto(t.id, { arquivados: false }).length, usuarios: usuariosDoProjeto(t.id).length,
    assinatura: a ? { id: a.id, pack: pack(a.pack)?.nome || a.pack, status: a.status, situacao: situacao(a) } : null };
};
const aOut = (res, r) => (r.error ? res.status(400).json({ error: r.error }) : res.json({ ...r, ...(r.assinatura ? { assinatura: viewAssinatura(r.assinatura) } : {}) }));
app.get('/api/projetos', requireUser, requireSuper, (_req, res) => res.json({ projetos: projetos().map(viewProjeto) }));
// Projeto interno (sem cobrança). Nasce com um primeiro cliente para o painel do projeto já abrir funcionando.
app.post('/api/projetos', requireUser, requireSuper, (req, res) => {
  const r = criarProjeto({ nome: req.body?.nome, by: req.user.email, plano: 'interno' }); if (r.error) return res.status(400).json(r);
  novoClienteNoProjeto(r.projeto.id, String(req.body?.primeiro_cliente || r.projeto.nome).trim().slice(0, 80), 3, req.user.email, 'projeto');
  res.json({ projeto: viewProjeto(r.projeto) });
});
app.patch('/api/projetos/:id', requireUser, requireSuper, (req, res) => { const r = renomearProjeto(req.params.id, req.body?.nome, req.user.email); return r.error ? res.status(400).json(r) : res.json({ projeto: viewProjeto(r.projeto) }); });
app.get('/api/assinaturas', requireUser, requireSuper, (_req, res) => {
  const com = new Set(assinaturas().filter((a) => a.status !== 'cancelada').map((a) => a.projeto_id));
  res.json({ resumo: resumoAssinaturas(), assinaturas: assinaturas().map((a) => viewAssinatura(a)), packs: Object.values(packs()), modulos: MODULOS, status: STATUS_ASSINATURA,
    projetos_sem_assinatura: projetos().filter((t) => t.id !== TENANT_PADRAO && !com.has(t.id)).map((t) => ({ id: t.id, nome: t.nome })) });
});
// Novo assinante: cria (ou usa) o projeto, a assinatura, o primeiro cliente (com o nome do projeto, se o projeto não tiver
// nenhum) e o convite do dono do projeto como administrador do painel dele.
app.post('/api/assinaturas', requireUser, requireSuper, async (req, res) => {
  const b = req.body || {}; let pid = String(b.projeto_id || '');
  const email = String(b.email || '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'E-mail do assinante inválido.' });
  if (!pack(b.pack)) return res.status(400).json({ error: 'Escolha um pack válido.' });
  let novoP = null, novoC = null;
  if (!pid) {
    const r = criarProjeto({ nome: b.novo_projeto, by: req.user.email });
    if (r.error) return res.status(400).json({ error: r.error === 'Informe o nome do projeto.' ? 'Escolha um projeto ou informe o nome do novo assinante.' : r.error });
    novoP = r.projeto; pid = novoP.id;
  }
  if (pid === TENANT_PADRAO) return res.status(400).json({ error: 'O projeto principal não tem assinatura.' });
  const r = criarAssinatura({ ...b, projeto_id: pid }, req.user.email);
  if (r.error) { if (novoP) { const l = store.bag('tenants'); l.splice(l.indexOf(novoP), 1); store.touch(); } return res.status(400).json({ error: r.error }); }
  if (!clientesDoProjeto(pid).length) novoC = novoClienteNoProjeto(pid, String(b.primeiro_cliente || projetoPorId(pid).nome).trim().slice(0, 80), 3, req.user.email, 'assinatura');
  if (novoC && pack(b.pack)?.modulos.includes('conteudo')) { novoC.meta_semanal = Math.min(21, Math.max(1, Math.round((limitesDe(r.assinatura).posts_mes || 4) / 4.3))); store.saveClientes(); }
  const c = email ? await convidarParaProjeto(req, pid, email, 'admin') : null;
  res.json({ assinatura: viewAssinatura(r.assinatura), ...(c?.convite ? { convite: c.convite } : {}), ...(c?.error ? { aviso: `Assinatura criada, mas o convite não saiu: ${c.error}` } : {}) });
});
app.patch('/api/assinaturas/:id', requireUser, requireSuper, (req, res) => aOut(res, editarAssinatura(req.params.id, req.body || {}, req.user.email)));
app.post('/api/assinaturas/:id/pagamentos', requireUser, requireSuper, (req, res) => aOut(res, registrarPagamento(req.params.id, req.body || {}, req.user.email)));
app.post('/api/assinaturas/:id/convites', requireUser, requireSuper, async (req, res) => {
  const a = assinaturas().find((x) => x.id === req.params.id); if (!a) return res.status(404).json({ error: 'Assinatura não encontrada.' });
  const r = await convidarParaProjeto(req, a.projeto_id, req.body?.email, req.body?.papel || 'admin');
  return r.error ? res.status(400).json(r) : res.json({ ...r, assinatura: viewAssinatura(a) });
});
app.delete('/api/assinaturas/:id/usuarios/:email', requireUser, requireSuper, (req, res) => {
  const a = assinaturas().find((x) => x.id === req.params.id); if (!a) return res.status(404).json({ error: 'Assinatura não encontrada.' });
  const e = String(req.params.email).toLowerCase();
  const inv = convitesDoProjeto(a.projeto_id).find((i) => i.email === e);
  if (inv) { revokeInvite(inv.id, req.user.email); return res.json({ assinatura: viewAssinatura(a) }); }
  if (!usuariosDoProjeto(a.projeto_id).some((u) => u.email === e)) return res.status(404).json({ error: 'Acesso não encontrado neste projeto.' });
  const r = removeUser(e, req.user.email);
  return r.error ? res.status(400).json(r) : res.json({ assinatura: viewAssinatura(a) });
});
app.put('/api/packs/:id', requireUser, requireSuper, (req, res) => { const r = salvarPack(req.params.id, req.body || {}, req.user.email); return r.error ? res.status(400).json(r) : res.json({ ...r, packs: Object.values(packs()) }); });
// Minha assinatura: o projeto em uso (pack, contas, saldo do mês por conta e pagamentos).
// O login de cliente final (portal) só recebe se o pedido está liberado, sem valores nem dados da assinatura do projeto.
app.get('/api/conta', requireUser, (req, res) => {
  if (req.user.role === 'cliente') {
    const c = getCliente(req.user.cliente_id); if (!c) return res.status(404).json({ error: 'Cliente não encontrado.' });
    const a = assinaturaDoCliente(c.id); const s = situacao(a);
    return res.json({ cliente: { id: c.id, nome: c.nome, kit_completo: kitCompleto(c.marca) }, assinatura: null, situacao: { codigo: s.bloqueia ? 'bloqueada' : 'ok', bloqueia: s.bloqueia, aviso: s.bloqueia ? 'Os pedidos estão pausados no momento. Fale com a agência.' : '' }, modulos: MODULOS, modulos_ativos: modulosDoProjeto(projetoDoCliente(c.id)) });
  }
  const p = projetoPorId(req.projeto); const a = assinaturaDoProjeto(p.id);
  res.json({ projeto: { id: p.id, nome: p.nome }, assinatura: a ? viewAssinatura(a, { admin: false }) : null, situacao: situacao(a), modulos: MODULOS, modulos_ativos: modulosDoProjeto(p.id) });
});

// --- Agente e fila de aprovação ---
app.get('/api/status', requireUser, (req, res) =>
  res.json({ modo: config.dryRun ? 'SIMULAÇÃO' : 'REAL', tetos: config.caps, plataformas: platformStatus(), redes: redesDe(req.query.cliente), armazenamento: store.mode(), chat: autoDisponivel(), automacao: autoDisponivel(), ia_erro: iaComProblema() ? iaStatus.erro : '', rodando: autoRodando(store.cliente(req.query.cliente)?.id), execucao: execucaoDe(store.cliente(req.query.cliente)?.id) }));

// Prontidão do fluxo por etapa. ?testar=1 pergunta às APIs (Anthropic, OpenAI, Meta) se as chaves valem.
// Consumo de IA do mês, recursos de economia ligados e o segundo cérebro (pré-estrutura do SaaS).
app.get('/api/saas/uso', requireUser, requireAdmin, (req, res) => { const t = tenantDe(req.user); res.json({ empresa: { id: t.id, nome: t.nome, plano: t.plano, plano_detalhes: plano(t.plano) }, uso: usoDoMes(t.id), ia: recursosIA(), cerebro: cerebroResumo() }); });
app.get('/api/cerebro/memorias', requireUser, (req, res) => res.json({ memorias: req.query.busca ? buscarCerebro(String(req.query.busca), { cliente: req.query.cliente }) : memoriasDoCliente(req.query.cliente, 50) }));
app.get('/api/cerebro/exportar', requireUser, requireAdmin, (req, res) => res.json({ arquivos: exportarMemorias() }));
app.post('/api/cerebro/recarregar', requireUser, requireAdmin, (req, res) => res.json({ notas: recarregarCerebro() }));
app.get('/api/prontidao', requireUser, requireAdmin, async (req, res) => { try { res.json(await prontidao(req.query.cliente, { testar: req.query.testar === '1' })); } catch (e) { res.status(500).json({ error: e.message }); } });
app.get('/api/social/check', requireUser, requireAdmin, async (req, res) => { try { res.json(await diagnostico(store.cliente(req.query.cliente)?.id)); } catch (e) { res.status(500).json({ error: e.message }); } });

// ---- Reddit (OAuth: a senha da usuária nunca passa pelo sistema; só o token de acesso é guardado) ----
const redditRedirect = (req) => `${config.publicUrl || `${req.protocol}://${req.get('host')}`}/api/reddit/callback`;
app.get('/api/reddit/status', requireUser, requireAdmin, async (req, res) => { try { res.json(await reddit.status(store.cliente(req.query.cliente)?.id)); } catch (e) { res.status(500).json({ error: e.message }); } });
app.post('/api/reddit/auth-url', requireUser, requireAdmin, (req, res) => {
  if (!reddit.appConfigured()) return res.status(400).json({ error: 'Faltam REDDIT_CLIENT_ID e REDDIT_CLIENT_SECRET no Render (crie o app em reddit.com/prefs/apps).' });
  res.json({ url: reddit.authUrl(req.user.email, redditRedirect(req)), redirect_uri: redditRedirect(req) });
});
app.post('/api/reddit/disconnect', requireUser, requireAdmin, (req, res) => { store.setInteg('reddit', null); reddit.limparToken(); store.log({ type: 'reddit_desconectado', by: req.user.email }); res.json({ ok: true }); });
app.get('/api/reddit/callback', async (req, res) => {
  try { const who = await reddit.callback(String(req.query.state || ''), String(req.query.code || ''), String(req.query.error || ''), redditRedirect(req)); store.log({ type: 'reddit_conectado', by: who.by, usuario: who.usuario }); res.redirect('/painel?reddit=ok'); }
  catch (e) { res.redirect('/painel?reddit=' + encodeURIComponent(e.message)); }
});

// ---- LinkedIn (OAuth) ----
const liRedirect = (req) => `${config.publicUrl || `${req.protocol}://${req.get('host')}`}/api/linkedin/callback`;
app.get('/api/linkedin/status', requireUser, requireAdmin, async (req, res) => { try { res.json(await linkedin.status(store.cliente(req.query.cliente)?.id)); } catch (e) { res.status(500).json({ error: e.message }); } });
app.post('/api/linkedin/auth-url', requireUser, requireAdmin, (req, res) => {
  if (!linkedin.appConfigured()) return res.status(400).json({ error: 'Faltam LINKEDIN_CLIENT_ID e LINKEDIN_CLIENT_SECRET no Render (crie o app em linkedin.com/developers).' });
  res.json({ url: linkedin.authUrl(req.user.email, liRedirect(req), req.body?.paginas === true), redirect_uri: liRedirect(req) });
});
app.post('/api/linkedin/disconnect', requireUser, requireAdmin, (req, res) => { linkedin.limpar(); store.log({ type: 'linkedin_desconectado', by: req.user.email }); res.json({ ok: true }); });
app.get('/api/linkedin/callback', async (req, res) => {
  try { const who = await linkedin.callback(String(req.query.state || ''), String(req.query.code || ''), String(req.query.error || ''), liRedirect(req)); store.log({ type: 'linkedin_conectado', by: who.by, usuario: who.usuario }); res.redirect('/painel?linkedin=ok'); }
  catch (e) { res.redirect('/painel?linkedin=' + encodeURIComponent(e.message)); }
});

app.post('/api/chat', requireUser, async (req, res) => {
  const { sessionId = 'default', message, cliente, pedir } = req.body || {};
  if (!message || typeof message !== 'string') return res.status(400).json({ error: 'Mensagem vazia.' });
  try {
    // 0) Triagem pela IA: o prompt livre vira pedidos de pauta e ajustes nas peças certas, e o time age sozinho
    //    (sem depender de palavras exatas nem de citar o título da peça). Sem IA, valem as regras fixas abaixo.
    const tri = await triar({ texto: message, cliente }).catch(() => null);
    if (tri && (tri.pedidos.length || tri.ajustes.length || (tri.duvida && !tri.conversa))) return res.json(executarTriagem(tri, req.user));
    const conversa = !!tri?.conversa; // a IA leu e é conversa/pergunta: não força virar pedido
    // 1) comandos de conteúdo (criar pauta, ajustar criativo, listar) funcionam mesmo sem IA
    const cmd = conversa ? { handled: false } : runCommand({ texto: message, cliente, by: req.user.email });
    if (cmd.handled) {
      let reply = cmd.reply;
      const bloqueados = []; let iniciou = false;
      for (const ped of cmd.pedidos || (cmd.pedido ? [cmd.pedido] : [])) {
        const d = dispararPedido(ped);
        if (d.modo === 'ia') iniciou = true;
        // vários pedidos no mesmo comando: a rodada que acabou de começar já pega todos, então não repete o aviso de fila
        if (d.modo === 'fila' && iniciou) continue;
        if (d.modo === 'bloqueado') bloqueados.push(d.texto); else if (!reply.includes(d.texto)) reply += ' ' + d.texto;
      }
      if (bloqueados.length) reply += ' Ainda não começou: ' + bloqueados.join(' ');
      if (cmd.ajuste) { const d = dispararAjuste(cmd.ajuste, req.user.email); reply += ' ' + d.texto; }
      store.log({ type: 'comando', by: req.user.email, cliente: cmd.cliente_id || null });
      return res.json({ reply, pending: pendingActions(), comando: true });
    }
    // 2) comandos de tráfego (pausar/ativar/orçamento no Meta) viram propostas para aprovação
    const tr = await runTrafego({ texto: message, by: req.user.email });
    if (tr.handled) return res.json({ reply: tr.reply, acao: tr.acao, pending: pendingActions(), comando: true });
    // 3) caixa "Peça algo ao seu time" (visão geral): o que não é comando fixo vira PEDIDO registrado e entra em produção,
    //    em vez de virar só conversa com a IA (que podia responder sem registrar nada).
    if (pedir || (!conversa && pareceProducao(message))) {
      const cl = getCliente(cliente);
      if (!cl) return res.status(400).json({ error: 'Escolha o cliente no topo do painel para o time saber para quem produzir.' });
      if (!ehSuperAdmin(req.user)) { const l = podePedir(cl?.id); if (l.error) return res.status(403).json(l); }
      const r = createRequest({ cliente: cl?.id, texto: message }, req.user.email);
      if (r.error) return res.status(400).json({ error: r.error });
      const d = dispararPedido(r.pedido);
      store.log({ type: 'comando', by: req.user.email, cliente: r.pedido.cliente_id });
      return res.json({ reply: `Pedido registrado para ${cl.nome}. ${d.texto || ''}`.trim(), pedido: r.pedido, automatico: d.modo, pending: pendingActions(), comando: true });
    }
    res.json(await chat(`${req.user.email}:${sessionId}`, message, req.user.email, getCliente(cliente)?.nome));
  } catch (e) {
    console.error('[chat]', e);
    marcarIA(e);
    res.status(500).json({ error: msgIA(e) });
  }
});
app.post('/api/reset', requireUser, (req, res) => { resetSession(`${req.user.email}:${req.body?.sessionId || 'default'}`); res.json({ ok: true }); });

// Consultas diretas (sem IA) para os botões do painel. Somente ferramentas de leitura.
const NO_PANEL = new Set(['aprovar_acao', 'rejeitar_acao']);
app.post('/api/tool', requireUser, async (req, res) => {
  const { name, args } = req.body || {};
  const t = allTools.find((x) => x.name === name);
  if (!t || t.risk !== 'read' || t.mcpOnly || NO_PANEL.has(name)) return res.status(400).json({ error: 'Ferramenta não disponível neste painel.' });
  res.json(await callTool(name, args && typeof args === 'object' ? args : {}, `painel:${req.user.email}`));
});

// Colaboradores e administradores PROPÕEM ajustes de anúncios do Meta; só administradores aprovam (botão), e os tetos de segurança valem.
const PROPOSTAS = new Set(['meta_pausar_ativar', 'meta_ajustar_orcamento', 'meta_ajustar_publico', 'meta_ajustar_datas', 'meta_criar_campanha', 'meta_subir_campanha_completa', 'meta_ativar_estrutura']);
app.post('/api/meta/propor', requireUser, async (req, res) => {
  const { name, args } = req.body || {};
  if (!PROPOSTAS.has(name)) return res.status(400).json({ error: 'Ajuste não disponível.' });
  const t = allTools.find((x) => x.name === name);
  const r = await proposeAction(t, args && typeof args === 'object' ? args : {}, `painel:${req.user.email}`);
  res.json({ ...r, pending: pendingActions() });
});

app.get('/api/pending', requireUser, (_req, res) => res.json(pendingActions()));
app.get('/api/actions', requireUser, (_req, res) => res.json(store.actions().slice(0, 50)));
app.get('/api/audit', requireUser, requireAdmin, (_req, res) => res.json(store.audit().slice(0, 100)));
// Gastar dinheiro é decisão de administrador: colaboradores propõem, administradores aprovam.
app.post('/api/approve/:id', requireUser, requireAdmin, async (req, res) => res.json(await approveAction(req.params.id, req.user.email)));
app.post('/api/reject/:id', requireUser, requireAdmin, (req, res) => res.json(rejectAction(req.params.id, req.user.email)));


// --- Time, conteúdo e marca ---
app.get('/api/formatos', requireUser, (_req, res) => res.json(catalogo()));
app.get('/api/team', requireUser, (_req, res) => res.json(teamInfo()));
app.get('/api/team/:id/atividade', requireUser, (req, res) => { if (!/^[a-z]+$/.test(req.params.id)) return res.status(404).end(); res.json(atividadeDe(req.params.id)); });

// Arquivados ficam fora do quadro; ?arquivados=1 lista só eles.
app.get('/api/content', requireUser, (req, res) => { const arq = req.query.arquivados === '1'; res.json({ status: STATUS, items: listItems(req.query.status, req.query.cliente).filter((i) => !!i.arquivado === arq).map((i) => ({ ...i, revisao: revisar(i) })) }); });
app.post('/api/content/:id/arquivar', requireUser, requireAdmin, async (req, res) => { const r = await arquivarItem(req.params.id, req.user.email); if (r.error) return res.status(400).json({ error: r.error }); res.json({ item: r.item, avisos: r.avisos || [] }); });
app.post('/api/content/:id/restaurar', requireUser, requireAdmin, (req, res) => out(res, restaurarItem(req.params.id, req.user.email)));
const out = (res, r, code = 400) => (r.error ? res.status(code).json({ error: r.error }) : res.json(r.item ? { item: r.item, ...(r.aviso ? { aviso: r.aviso, repetidos: r.repetidos } : {}) } : r));
app.post('/api/content', requireUser, (req, res) => {
  if (!ehSuperAdmin(req.user)) { const l = podePedir(getCliente(req.body?.cliente)?.id, req.body?.formato_midia); if (l.error) return res.status(403).json(l); }
  out(res, createItem(req.body || {}, req.user.email));
});
app.patch('/api/content/:id', requireUser, (req, res) => out(res, editItem(req.params.id, req.body || {}, req.user.email)));
app.post('/api/media/upload', requireUser, async (req, res) => out(res, await guardarImagem(req.body?.file, { temp: req.body?.efemera === true })));
app.post('/api/content/:id/upload', requireUser, async (req, res) => out(res, await uploadSlides(req.params.id, req.body?.files, req.body?.observacoes, req.user.email)));
app.post('/api/content/:id/art', requireUser, async (req, res) => out(res, await submitArt(req.params.id, req.body || {}, req.user.email)));
app.post('/api/content/:id/video', requireUser, (req, res) => out(res, submitVideo(req.params.id, req.body || {}, req.user.email)));
// Vídeo da pauta enviado como arquivo (MP4/MOV): o corpo é o próprio arquivo. Fica guardado e ganha link público /video/<id>.mp4.
async function receberVideoPauta(req, res, by, depois) {
  const it = store.getContent(req.params.id);
  if (!it) return res.status(404).json({ error: 'Conteúdo não encontrado.' });
  if (!['em_video', 'em_arte', 'ajustes'].includes(it.status)) return res.status(400).json({ error: `Este conteúdo está "${STATUS[it.status]}"; só recebe vídeo quando está em vídeo, em arte ou com ajustes.` });
  const tipo = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!TIPOS_VIDEO.includes(tipo)) return res.status(400).json({ error: 'Envie um vídeo MP4 ou MOV.' });
  if (Number(req.headers['content-length'] || 0) > MAX_VIDEO_PAUTA) return res.status(413).json({ error: `O vídeo passa de ${MAX_VIDEO_PAUTA / 1048576} MB. Comprima ou corte antes de enviar.` });
  if (!config.publicUrl) return res.status(400).json({ error: 'PUBLIC_URL não está configurada: não há como gerar o link do vídeo.' });
  let tmp;
  try {
    tmp = await salvarVideo(req, MAX_VIDEO_PAUTA);
    const vid = await guardarVideoPauta(tmp.id, tipo, store);
    const antigo = VIDEO_URL_RE.exec(it.video_url || '')?.[1];
    let nome = ''; try { nome = decodeURIComponent(String(req.headers['x-file-name'] || '')); } catch {}
    const capa = String(req.headers['x-capa-url'] || '').trim();
    const r = submitVideo(it.id, { video_url: `${config.publicUrl}/video/${vid}.${extDoTipo(tipo)}`, video_arquivo: nome || `video.${extDoTipo(tipo)}`, capa_url: capa.startsWith('https://') || capa.startsWith(`${config.publicUrl}/media/`) ? capa : '', observacoes: req.headers['x-observacoes'] ? decodeURIComponent(String(req.headers['x-observacoes'])) : '' }, by);
    if (r.error) { await store.blobDel(vid); apagarCacheVideo(vid); return res.status(400).json(r); }
    if (antigo && antigo !== vid) { store.blobDel(antigo).catch(() => {}); apagarCacheVideo(antigo); }
    if (depois) depois(it.id);
    res.json({ ...r, mb: Math.round(tmp.bytes / 1048576 * 10) / 10 });
  } catch (e) { if (tmp) apagarVideo(tmp.id); if (!res.headersSent) res.status(400).json({ error: e.message }); }
}
app.post('/api/content/:id/video-upload', requireUser, (req, res) => receberVideoPauta(req, res, req.user.email));
// --- Render automático de vídeo (docs/RENDER.md) ---
// O painel/Vítor pede; o worker (GitHub Actions, PC ou servidor) usa RENDER_WORKER_TOKEN para pegar o trabalho e devolver o MP4.
const requireWorker = (req, res, next) => {
  if (!config.renderWorkerToken) return res.status(503).json({ error: 'RENDER_WORKER_TOKEN não configurado no servidor.' });
  const bearer = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!safeEq(bearer, config.renderWorkerToken)) return res.status(401).json({ error: 'Token do worker inválido.' });
  next();
};
app.post('/api/content/:id/renderizar', requireUser, async (req, res) => out(res, await pedirRender(req.params.id, req.body?.plano, req.user.email)));
app.get('/api/render/status', requireUser, (_req, res) => res.json(statusRender()));
app.post('/api/render/pegar', requireWorker, (req, res) => { const t = pegarTrabalho(req.body?.id ? String(req.body.id) : ''); return t ? res.json(t) : res.status(204).end(); });
app.post('/api/render/:id/capa', requireWorker, async (req, res) => out(res, await guardarImagem(req.body?.file)));
app.post('/api/render/:id/erro', requireWorker, (req, res) => out(res, marcarErro(req.params.id, req.body?.erro)));
app.post('/api/render/:id/video', requireWorker, (req, res) => receberVideoPauta(req, res, 'vitor (render automático)', marcarPronto));
// Botão de aprovação humana: só administradores. Aprovar dispara o agendamento da Mariana.
app.post('/api/content/:id/approve', requireUser, requireAdmin, async (req, res) => out(res, await approveItem(req.params.id, req.user.email, { canais: req.body?.canais, modo: req.body?.modo })));
app.post('/api/content/:id/changes', requireUser, (req, res) => {
  const r = requestChanges(req.params.id, req.body?.nota, req.user.email);
  if (r.error) return out(res, r);
  const d = dispararAjuste(r.item.id, req.user.email);
  res.json({ ...r, automatico: d.modo, mensagem: d.texto, tarefa: d.tarefa });
});
app.post('/api/content/:id/schedule', requireUser, requireAdmin, async (req, res) => out(res, await scheduleItem(req.params.id, req.user.email, { agora: req.body?.modo === 'agora', data: req.body?.data })));
app.post('/api/content/:id/cancel', requireUser, requireAdmin, (req, res) => out(res, cancelItem(req.params.id, req.user.email)));
app.delete('/api/content/:id', requireUser, requireAdmin, (req, res) => out(res, deleteItem(req.params.id, req.user.email)));
app.post('/api/content/redistribuir', requireUser, requireAdmin, (req, res) => out(res, redistribuirDatas({ cliente: req.body?.cliente }, req.user.email)));
app.post('/api/content/:id/legenda', requireUser, (req, res) => out(res, editarLegenda(req.params.id, req.body?.legenda, req.user.email)));
app.post('/api/content/limpar', requireUser, requireAdmin, (req, res) => out(res, deleteItemsAntes({ cliente: req.body?.cliente, antes: req.body?.antes }, req.user.email)));

// Cada pedido entra na fila persistente (src/tarefas.js → pedidos.atender): com IA o Hugo escreve; sem IA a tarefa
// espera em "Aguardando IA" e roda sozinha quando um provedor voltar. Uma rodada por cliente por vez.
const horaRecife = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Recife' });
// O criativo de imagem só nasce sozinho com a chave da OpenAI e fora do modo simulação; vídeo é sempre com o Vítor.
const criativoAuto = () => !!config.openaiKey && !config.dryRun;
const textoCriativo = (pedido) => ehVideo(pedido)
  ? 'É vídeo: o roteiro vai para o Vítor, que entrega o vídeo para aprovação.'
  : criativoAuto() ? 'O criativo é gerado em seguida e o post entra sozinho em Aprovação.'
  : 'A geração automática de imagem está desligada no servidor: a arte fica com o Luiz e o post entra em Aprovação quando ela for registrada.';
const rascunhoSemIA = () => process.env.RASCUNHO_SEM_IA === 'true';
const textoEmail = () => (emailConfigurado() ? ' A solicitação foi enviada por e-mail para a administração.' : ' (O envio por e-mail não está configurado no servidor: faltam RESEND_API_KEY e MAIL_FROM.)');
// Ajuste pedido numa peça volta para o time: o Hugo ajusta o texto e o Luiz refaz a arte; a peça volta para Aprovação.
// Executa o que a triagem encontrou: cada pedido entra na fila do Hugo (e o Luiz faz a arte em seguida) e cada ajuste
// entra na fila do time, que aplica e devolve a peça para Aprovação. Nada é aprovado nem publicado aqui.
const dataBR = (d) => String(d).slice(0, 10).split('-').reverse().join('/');
function executarTriagem(tri, user) {
  const by = user.email; const partes = []; const comRodada = new Set(); const feitos = { pedidos: [], ajustes: [] };
  for (const p of tri.pedidos) {
    const cl = getCliente(p.cliente_id);
    if (!ehSuperAdmin(user)) { const l = podePedir(cl.id, p.formato_midia); if (l.error) { partes.push(`${cl.nome}: ${l.error}`); continue; } }
    const r = createRequest({ cliente: cl.id, texto: p.texto, canais: p.canais, formato_midia: p.formato_midia, data_publicacao: p.data_publicacao }, by);
    if (r.error) { partes.push(`${cl.nome}: ${r.error}`); continue; }
    const d = dispararPedido(r.pedido);
    feitos.pedidos.push(r.pedido.id);
    const desc = `${p.quantidade} × ${FORMATOS[p.formato_midia]?.nome || p.formato_midia} para ${cl.nome}${p.data_publicacao ? ` (data ${dataBR(p.data_publicacao)})` : ''}`;
    // vários pedidos do mesmo cliente: a rodada que começou já pega todos, então o aviso não se repete
    partes.push(`Pedido: ${desc}.${comRodada.has(cl.id) && d.modo !== 'bloqueado' ? '' : ' ' + (d.texto || '')}`.trim());
    if (d.modo !== 'bloqueado') comRodada.add(cl.id);
  }
  for (const a of tri.ajustes) {
    const r = requestChanges(a.item_id, a.instrucao, by);
    if (r.error) { partes.push(`"${a.titulo}": ${r.error}`); continue; }
    const d = dispararAjuste(a.item_id, by);
    feitos.ajustes.push(a.item_id);
    partes.push(`Ajuste em "${a.titulo}": ${a.instrucao.replace(/[.!\s]+$/, '')}. ${d.texto}`);
  }
  partes.push(...tri.avisos);
  if (tri.duvida) partes.push(tri.duvida);
  store.log({ type: 'triagem', by, pedidos: feitos.pedidos.length, ajustes: feitos.ajustes.length, avisos: tri.avisos.length });
  return { reply: partes.join('\n\n') || 'Não encontrei nada para o time produzir ou ajustar nessa mensagem.', pending: pendingActions(), comando: true, triagem: feitos };
}
function dispararAjuste(id, por) {
  const it = store.getContent(id);
  const { tarefa } = pedirAjustes(id, { por: por || 'painel' });
  if (!autoDisponivel()) return { modo: 'aguardando_ia', tarefa: tarefa.id, texto: 'Ajuste guardado na fila do time. Nenhuma IA está configurada no servidor: ele é aplicado sozinho quando uma for configurada.' };
  if (iaComProblema()) return { modo: 'aguardando_ia', tarefa: tarefa.id, texto: `Ajuste guardado na fila do time: nenhuma IA está disponível agora (${iaStatus.erro}). Ele é aplicado sozinho quando ela voltar, sem precisar pedir de novo.` };
  if (it && ehVideo(it)) return { modo: 'ia', tarefa: tarefa.id, texto: 'O Hugo já está ajustando o roteiro; o vídeo volta para o Vítor refazer e depois para Aprovação.' };
  // peça ainda sem arte: o texto é ajustado agora e a arte sai depois, já com o ajuste (pela fila de criativos)
  if (it && !it.arte_url && !(it.arte_urls || []).length) return { modo: 'ia', tarefa: tarefa.id, texto: criativoAuto()
    ? 'O Hugo já está ajustando o texto. A peça ainda não tem arte: o Luiz cria a arte já com o ajuste e ela entra em Aprovação quando a arte ficar pronta (se o teto diário de imagens tiver acabado, no dia seguinte).'
    : 'O Hugo já está ajustando o texto. A peça ainda não tem arte e a geração automática de imagem está desligada: a arte fica com o Luiz.' };
  if (criativoAuto()) return { modo: 'ia', tarefa: tarefa.id, texto: 'O time já está aplicando: o Hugo ajusta o texto e o Luiz refaz a arte (no carrossel, só as lâminas afetadas). A peça volta para Aprovação em alguns minutos.' };
  return { modo: 'ia', tarefa: tarefa.id, texto: 'O Hugo já está aplicando o ajuste no texto. A geração automática de imagem está desligada no servidor: se a arte precisar mudar, a peça espera a integração (ou o Luiz) e volta para Aprovação.' };
}
function dispararPedido(pedido) {
  const cl = getCliente(pedido.cliente_id);
  if (cl && !kitCompleto(cl.marca)) return { modo: 'bloqueado', texto: `O kit de marca de ${cl.nome} está incompleto: preencha a aba Marca para o time criar a pauta.` };
  if (autoDisponivel()) {
    // O pedido entra na FILA PERSISTENTE: sobrevive a reinício, espera a IA voltar se nenhum provedor estiver disponível
    // e nunca roda duas vezes ao mesmo tempo para o mesmo cliente. A resposta ao usuário não depende da IA.
    const ocupado = autoRodando(pedido.cliente_id); const atual = execucaoDe(pedido.cliente_id);
    const previsao = estimarRodada(pedido.cliente_id);
    const { tarefa } = pedirAtendimento(pedido.cliente_id, { por: pedido.por || 'painel' });
    if (!iaComProblema()) {
      if (ocupado) {
        const fim = atual?.pronto_em && Date.parse(atual.pronto_em) > Date.now() ? ` (previsão de término dela: ${horaRecife(atual.pronto_em)})` : '';
        return { modo: 'fila', previsao, tarefa: tarefa.id, texto: `O time já está numa rodada para ${cl?.nome || 'este cliente'}${fim}. Seu pedido entra logo em seguida, automaticamente. ${textoCriativo(pedido)}` };
      }
      return { modo: 'ia', previsao, tarefa: tarefa.id, texto: `O Hugo começou agora a escrever a pauta. Previsão: pronto por volta de ${horaRecife(previsao.pronto_em)} (cerca de ${previsao.minutos} min). ${textoCriativo(pedido)} Se a IA falhar, o pedido fica guardado na fila e roda sozinho quando ela voltar.${textoEmail()}` };
    }
    if (!rascunhoSemIA() || pedido.fonte_id) return { modo: 'aguardando_ia', tarefa: tarefa.id, texto: `Solicitação registrada e guardada na fila: nenhum provedor de IA está disponível agora (${iaStatus.erro}). Ela roda sozinha assim que a IA voltar, sem precisar pedir de novo.${textoEmail()}` };
  }
  const aviso = iaComProblema() ? ` (IA indisponível: ${iaStatus.erro})` : '';
  // Sem IA: a solicitação fica registrada (lista "Solicitações enviadas") e vai por e-mail; ninguém recebe rascunho sem sentido.
  if (pedido.fonte_id || !rascunhoSemIA()) {
    // fica na fila persistente esperando a IA: roda sozinho assim que um provedor for configurado, sem pedir de novo
    const { tarefa } = pedirAtendimento(pedido.cliente_id, { por: pedido.por || 'painel' });
    return { modo: 'aguardando_ia', tarefa: tarefa.id, texto: `Solicitação registrada e guardada na fila do time.${textoEmail()} Nenhuma IA está configurada no servidor agora; o pedido roda sozinho assim que uma for configurada (ANTHROPIC_API_KEY, OPENAI_API_KEY ou GEMINI_API_KEY).` };
  }
  const r = criarRascunhoDoPedido(pedido);
  if (r.error) return { modo: 'erro', texto: r.error };
  const comCriativo = !ehVideo(pedido) && criativoAuto();
  if (comCriativo) pedirCriativo(r.item.id, { por: pedido.por || 'painel' });
  const previsao = comCriativo ? previsaoCriativo() : null;
  return { modo: 'rascunho', item: r.item, previsao, texto: `Pauta criada agora como rascunho automático${r.data ? ` (data ${r.data.split('T')[0].split('-').reverse().join('/')})` : ''}: revise o texto, o Hugo com IA pode refinar depois.${aviso} ${comCriativo ? `O criativo está sendo gerado: o post entra em Aprovação por volta de ${horaRecife(previsao.pronto_em)} (cerca de ${previsao.minutos} min).` : textoCriativo(pedido)}` };
}

// Pedidos ao time: comandos escritos no painel (criar pauta). O time os executa quando roda.
app.get('/api/requests', requireUser, (req, res) => res.json({ pedidos: listRequests(req.query.status, req.query.cliente) }));
app.post('/api/requests', requireUser, (req, res) => {
  // Projeto assinante (e o cliente final dele): assinatura em dia e saldo do mês da conta. A administração geral não tem trava.
  if (!ehSuperAdmin(req.user)) { const l = podePedir(req.user.role === 'cliente' ? req.user.cliente_id : getCliente(req.body?.cliente)?.id, req.body?.formato_midia); if (l.error) return res.status(403).json(l); }
  const r = createRequest(req.body || {}, req.user.email);
  if (r.error) return out(res, r);
  const d = dispararPedido(r.pedido);
  // devolve o pedido, o modo (ia, fila, rascunho, bloqueado) e a mensagem, mesmo quando a pauta já nasce na hora
  res.json({ ...r, automatico: d.modo, mensagem: d.texto, ...(d.item ? { item: d.item } : {}), ...(d.previsao ? { previsao: d.previsao } : {}) });
});
app.post('/api/requests/:id/cancel', requireUser, (req, res) => out(res, cancelRequest(req.params.id, req.user.email)));
// Marca como produzida uma solicitação que foi feita fora do sistema (ex.: copiada do e-mail para a produção do time)
app.post('/api/requests/:id/concluir', requireUser, requireAdmin, (req, res) => {
  const p = store.pedidos().find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'Pedido não encontrado.' });
  if (p.status !== 'aberto') return res.status(400).json({ error: 'Este pedido já foi atendido ou cancelado.' });
  out(res, closeRequest(p.id, null, req.user.email));
});
// Reenvia o e-mail de uma solicitação (ex.: o envio falhou ou o e-mail foi configurado depois)
app.post('/api/requests/:id/email', requireUser, requireAdmin, async (req, res) => {
  const p = store.pedidos().find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'Pedido não encontrado.' });
  const email = await emailDoPedido(p, { cliente: getCliente(p.cliente_id)?.nome || '', por: p.por || '' });
  return email.enviado ? res.json({ email }) : res.status(400).json({ error: email.motivo });
});

// Botão "Rodar agora": o Hugo atende os pedidos e completa a meta do cliente (precisa de ANTHROPIC_API_KEY)
app.post('/api/team/run', requireUser, async (req, res) => {
  const cl = getCliente(req.body?.cliente);
  if (!cl) return res.status(404).json({ error: 'Cliente não encontrado.' });
  if (!ehSuperAdmin(req.user) && !rotinaLiberada(cl.id)) return res.status(403).json({ status: 'fora_da_assinatura', error: 'O saldo de peças do mês desta conta acabou ou a assinatura está bloqueada.' });
  if (!autoDisponivel()) return res.status(400).json({ status: 'sem_chave', error: 'A execução automática precisa de um provedor de IA (ANTHROPIC_API_KEY, OPENAI_API_KEY ou GEMINI_API_KEY) no Render.' });
  if (!kitCompleto(cl.marca)) return res.status(400).json({ status: 'bloqueado', error: `O kit de marca de ${cl.nome} está incompleto. Preencha identidade, tom de voz, estilo visual e estilo de comunicação na aba Marca.` });
  if (autoRodando(cl.id)) return res.json({ status: 'ja_rodando', execucao: execucaoDe(cl.id) });
  // Confere antes de disparar: sem pedidos abertos e com a meta batida, não há o que rodar.
  const previsao = estimarRodada(cl.id, { completarMeta: true });
  if (!previsao.pautas) return res.json({ status: 'nada_a_fazer', previsao });
  const { tarefa } = pedirAtendimento(cl.id, { completarMeta: true, por: req.user.email, prioridade: 2 });
  res.json({ status: iaComProblema() ? 'aguardando_ia' : 'iniciado', previsao, tarefa: tarefa.id, ...(iaComProblema() ? { aviso: `Nenhum provedor de IA disponível agora (${iaStatus.erro}). A rodada fica na fila e começa sozinha quando a IA voltar.` } : {}) });
});

app.get('/api/plan', requireUser, (req, res) => res.json({ semanas: planoSemanas(Math.min(Number(req.query.n) || 3, 8), req.query.cliente) }));
// --- Clientes (áreas de trabalho): kit de marca, meta semanal e contas próprias ---
const BRAND_FIELDS = ['nome', 'identidade', 'posicionamento', 'objetivo_conteudo', 'frentes', 'tom_de_voz', 'estilo_comunicacao', 'legenda_obrigatoria', 'estilo_visual', 'publico', 'cores', 'fontes', 'logo_url', 'regras_visuais', 'proibido', 'links', 'modelo_lista_numerada', 'padrao_de_feed', 'direcao_visual_vigente', 'referencia_site', 'regra_redes'];
const clientView = (c) => ({ id: c.id, nome: c.nome, meta_semanal: c.meta_semanal, padrao: !!c.padrao, arquivado: !!c.arquivado, arquivado_em: c.arquivado_em || null, kit_completo: kitCompleto(c.marca), contas: c.contas || {} });
// Clientes arquivados: saem da lista principal e das rodadas automáticas do time; os dados ficam guardados e dá para restaurar.
function arquivarCliente(c, arquivar, by) {
  if (arquivar && c.padrao) return { error: 'O cliente padrão não pode ser arquivado.' };
  c.arquivado = !!arquivar; if (arquivar) c.arquivado_em = new Date().toISOString(); else delete c.arquivado_em;
  store.saveClientes(); store.log({ type: arquivar ? 'cliente_arquivado' : 'cliente_restaurado', id: c.id, by });
  return { cliente: clientView(c) };
}
// Clientes do projeto em uso (o login de cliente final vê só o próprio).
app.get('/api/clients', requireUser, (req, res) => {
  const l = req.user.role === 'cliente' ? store.clientes().filter((c) => c.id === req.user.cliente_id) : clientesDoProjeto(req.projeto);
  const lim = podeCriarCliente(req.projeto); const a = assinaturaDoProjeto(req.projeto);
  res.json({ clientes: l.map(clientView), limite_contas: a ? limitesDe(a).contas : null, pode_criar: !!lim.ok && req.user.role === 'admin', motivo_limite: lim.error || '' });
});
app.get('/api/clients/:id', requireUser, (req, res) => {
  const c = getCliente(req.params.id);
  return c && (projetoDoCliente(c) === req.projeto || req.user.role === 'cliente') ? res.json({ ...clientView(c), marca: c.marca }) : res.status(404).json({ error: 'Cliente não encontrado.' });
});
const slug = (x) => String(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const cleanMeta = (v) => { const m = Number(v); return Number.isInteger(m) && m >= 1 && m <= 21 ? m : null; };
const cleanContas = (c = {}) => ({ ig_user_id: String(c.ig_user_id || '').replace(/\D/g, '').slice(0, 30), fb_page_id: String(c.fb_page_id || '').replace(/\D/g, '').slice(0, 30), linkedin_author: String(c.linkedin_author || '').trim().replace(/[^\w:\-]/g, '').slice(0, 80), reddit_subreddit: String(c.reddit_subreddit || '').trim().replace(/^\/?(r\/)?/i, '').replace(/[^\w-]/g, '').slice(0, 40) });
app.post('/api/clients/:id/arquivar', requireUser, requireAdmin, (req, res) => { const c = getCliente(req.params.id); if (!c) return res.status(404).json({ error: 'Cliente não encontrado.' }); const r = arquivarCliente(c, true, req.user.email); return r.error ? res.status(400).json(r) : res.json(r); });
app.post('/api/clients/:id/restaurar', requireUser, requireAdmin, (req, res) => {
  const c = getCliente(req.params.id); if (!c) return res.status(404).json({ error: 'Cliente não encontrado.' });
  if (c.arquivado) { const lim = podeCriarCliente(projetoDoCliente(c)); if (lim.error) return res.status(400).json({ error: lim.error }); }
  res.json(arquivarCliente(c, false, req.user.email));
});
// Novo cliente no projeto em uso. Em projeto assinante, só até o número de contas do pack.
app.post('/api/clients', requireUser, requireAdmin, (req, res) => {
  const nome = String(req.body?.nome || '').trim().slice(0, 80);
  if (!nome) return res.status(400).json({ error: 'Informe o nome do cliente.' });
  if (clientesDoProjeto(req.projeto).some((c) => slug(c.nome) === slug(nome))) return res.status(400).json({ error: 'Já existe um cliente com esse nome.' });
  const lim = podeCriarCliente(req.projeto); if (lim.error) return res.status(400).json({ error: lim.error });
  const a = assinaturaDoProjeto(req.projeto);
  const meta = a && pack(a.pack)?.modulos.includes('conteudo') ? Math.min(21, Math.max(1, Math.round((limitesDe(a).posts_mes || 4) / 4.3))) : cleanMeta(req.body?.meta_semanal ?? 3);
  if (!meta) return res.status(400).json({ error: 'Meta semanal precisa ser um número de 1 a 21.' });
  const c = novoClienteNoProjeto(req.projeto, nome, meta, req.user.email);
  res.json(clientView(c));
});
app.put('/api/clients/:id', requireUser, requireAdmin, (req, res) => {
  const c = getCliente(req.params.id);
  if (!c) return res.status(404).json({ error: 'Cliente não encontrado.' });
  const b = req.body || {};
  if (b.meta_semanal !== undefined) { const m = cleanMeta(b.meta_semanal); if (!m) return res.status(400).json({ error: 'Meta semanal precisa ser um número de 1 a 21.' }); c.meta_semanal = m; }
  // Contas das redes (IDs de página/perfil) de projetos assinantes: fase 2, com a conexão própria de cada projeto.
  if (b.contas && !ehSuperAdmin(req.user)) delete b.contas;
  if (b.contas) {
    // Os nomes da página e do Instagram (vindos do seletor de página) continuam enquanto os IDs não mudarem.
    const autorLi = String(b.contas.linkedin_author || '').trim();
    if (autorLi && autorLi !== (c.contas?.linkedin_author || '') && !/^urn:li:(person|organization):[\w-]+$/.test(autorLi)) return res.status(400).json({ error: 'Autor do LinkedIn inválido. Use o URN, não o link da página: "urn:li:organization:NÚMERO" (página) ou "urn:li:person:…" (perfil). Conecte com "Conectar para página" e escolha a página na lista.' });
    const novo = cleanContas(b.contas); const old = c.contas || {};
    if (novo.fb_page_id && novo.fb_page_id === old.fb_page_id) novo.fb_page_nome = old.fb_page_nome || '';
    if (novo.ig_user_id && novo.ig_user_id === old.ig_user_id) novo.ig_usuario = old.ig_usuario || '';
    c.contas = novo;
  }
  if (b.marca) {
    // Mescla: campos que o painel não edita (ex.: referências visuais) são preservados.
    for (const k of BRAND_FIELDS) if (b.marca[k] !== undefined) c.marca[k] = String(b.marca[k]).slice(0, 8000);
    if (c.marca.nome) c.nome = c.marca.nome.slice(0, 80);
  }
  store.saveClientes();
  store.log({ type: 'cliente_atualizado', id: c.id, by: req.user.email });
  if (b.contas) reagendarConectados(c.id).catch(() => {});
  res.json({ ...clientView(c), marca: c.marca });
});
// Chaves de acesso por cliente (tokens de API). Só administradores; o valor dos segredos nunca volta para o navegador.
app.get('/api/clients/:id/chaves', requireUser, requireAdmin, (req, res) => out(res, verChaves(req.params.id)));
app.put('/api/clients/:id/chaves', requireUser, requireAdmin, async (req, res) => {
  const inval = await validarChavesMeta(req.body?.definir);
  if (inval) return res.status(400).json(inval);
  const r = salvarChaves(req.params.id, { definir: req.body?.definir, remover: Array.isArray(req.body?.remover) ? req.body.remover : [] }, req.user.email);
  if (!r.error) reagendarConectados(getCliente(req.params.id)?.id).catch(() => {});
  out(res, r);
});
// Testa o token da Meta do cliente (ou o do Render, se ele não tiver um próprio) sem publicar nada.
app.post('/api/clients/:id/chaves/testar', requireUser, requireAdmin, async (req, res) => {
  const c = getCliente(req.params.id); if (!c) return res.status(404).json({ error: 'Cliente não encontrado.' });
  try { res.json(await diagnostico(c.id)); } catch (e) { res.status(400).json({ error: String(e.message).slice(0, 300) }); }
});
// Página do cliente: lista as Páginas do Facebook (e o Instagram ligado a cada uma) que o token deste cliente enxerga,
// marcando as que já estão em uso por outro cliente; escolher uma grava a página e o Instagram dela no cadastro do cliente.
app.get('/api/clients/:id/paginas', requireUser, requireAdmin, async (req, res) => {
  const c = getCliente(req.params.id); if (!c) return res.status(404).json({ error: 'Cliente não encontrado.' });
  try {
    const r = await diagnostico(c.id);
    const dono = (pid) => store.clientes().filter((x) => x.id !== c.id && x.contas?.fb_page_id === pid).map((x) => x.nome);
    res.json({ token: r.token, dicas: r.dicas, atual: { fb_page_id: c.contas?.fb_page_id || '', ig_user_id: c.contas?.ig_user_id || '', fb_page_nome: c.contas?.fb_page_nome || '', ig_usuario: c.contas?.ig_usuario || '' }, paginas: r.paginas.map((p) => ({ ...p, usada_por: dono(p.id) })) });
  } catch (e) { res.status(400).json({ error: String(e.message).slice(0, 300) }); }
});
app.put('/api/clients/:id/pagina', requireUser, requireAdmin, (req, res) => {
  const c = getCliente(req.params.id); if (!c) return res.status(404).json({ error: 'Cliente não encontrado.' });
  const b = req.body || {}; const pid = String(b.fb_page_id || '').replace(/\D/g, '').slice(0, 30); const ig = String(b.ig_user_id || '').replace(/\D/g, '').slice(0, 30);
  c.contas = { ...(c.contas || {}), fb_page_id: pid, fb_page_nome: pid ? String(b.fb_page_nome || '').slice(0, 120) : '', ig_user_id: ig, ig_usuario: ig ? String(b.ig_usuario || '').replace(/[^\w.]/g, '').slice(0, 60) : '' };
  store.saveClientes();
  store.log({ type: 'cliente_pagina', id: c.id, fb_page_id: pid, ig_user_id: ig, by: req.user.email });
  reagendarConectados(c.id).catch(() => {}); // posts aprovados antes da conexão saem do "sem integração"
  res.json(clientView(c));
});
// Fontes de pauta (links de Google Docs/Sheets)
app.get('/api/clients/:id/sources', requireUser, (req, res) => res.json({ fontes: listSources(req.params.id) }));
app.post('/api/clients/:id/sources', requireUser, async (req, res) => {
  const r = await addSource(req.params.id, req.body || {}, req.user.email);
  if (r.error) return out(res, r);
  // o pedido criado a partir da fonte é executado na hora, como os pedidos da caixa de pauta
  const pedido = r.pedido_id && store.pedidos().find((x) => x.id === r.pedido_id);
  const d = pedido ? dispararPedido(pedido) : null;
  res.json({ ...r, ...(d ? { automatico: d.modo, mensagem: d.texto, ...(d.previsao ? { previsao: d.previsao } : {}) } : {}) });
});
app.post('/api/clients/:id/sources/:sid/refresh', requireUser, async (req, res) => out(res, await refreshSource(req.params.id, req.params.sid)));
app.delete('/api/clients/:id/sources/:sid', requireUser, (req, res) => out(res, removeSource(req.params.id, req.params.sid)));
// Compatibilidade: rotas antigas (cliente padrão ou ?cliente=)
app.get('/api/brand', requireUser, (req, res) => res.json(store.brand(req.query.cliente)));
app.put('/api/brand', requireUser, requireAdmin, (req, res) => {
  const c = getCliente(req.query.cliente);
  if (!c) return res.status(404).json({ error: 'Cliente não encontrado.' });
  for (const k of BRAND_FIELDS) if (req.body?.[k] !== undefined) c.marca[k] = String(req.body[k]).slice(0, 8000);
  if (c.marca.nome) c.nome = c.marca.nome.slice(0, 80);
  store.saveClientes(); store.log({ type: 'brand_updated', by: req.user.email });
  res.json(c.marca);
});
app.put('/api/settings', requireUser, requireAdmin, (req, res) => {
  const m = cleanMeta(req.body?.meta_semanal); const c = getCliente(req.body?.cliente);
  if (!m || !c) return res.status(400).json({ error: 'Informe o cliente e uma meta semanal de 1 a 21.' });
  c.meta_semanal = m; store.saveClientes();
  res.json({ meta_semanal: m });
});

// Imagens das artes (link público e difícil de adivinhar, usado pelas redes sociais)
// --- Saúde Operacional (administração geral) ---
app.get('/api/saude', requireUser, requireSuper, async (_req, res) => { try { res.json(await saude.montar()); } catch (e) { res.status(500).json({ error: e.message }); } });
app.get('/api/saude/logs', requireUser, requireSuper, (req, res) => res.json({ logs: saude.logs(Number(req.query.n) || 100, req.query.tipo ? String(req.query.tipo) : undefined) }));
app.get('/api/saude/tarefas', requireUser, requireSuper, (req, res) => res.json({ tarefas: fila.listar({ estado: req.query.estado, tipo: req.query.tipo, limite: 300 }).map((t) => saude.sanitizar(t)), estados: fila.ESTADOS }));
app.post('/api/saude/tarefas/:id/reprocessar', requireUser, requireSuper, (req, res) => { const r = fila.reprocessar(req.params.id, req.user.email); return r.error ? res.status(400).json(r) : res.json({ ok: true }); });
app.post('/api/saude/tarefas/:id/cancelar', requireUser, requireSuper, (req, res) => { const r = fila.cancelar(req.params.id, req.user.email); return r.error ? res.status(400).json(r) : res.json({ ok: true, aviso: r.aviso }); });
app.post('/api/saude/ia/:id/testar', requireUser, requireSuper, async (req, res) => res.json(await gerente.testar(req.params.id)));
app.post('/api/saude/ia/:id/resetar', requireUser, requireSuper, (req, res) => { const r = gerente.resetar(req.params.id); return r.error ? res.status(400).json(r) : res.json(r); });
app.put('/api/saude/ia', requireUser, requireSuper, (req, res) => { const r = gerente.configurar(req.body || {}, req.user.email); return r.error ? res.status(400).json(r) : res.json(r); });
app.post('/api/saude/agentes/:id/:acao(pausar|retomar)', requireUser, requireSuper, (req, res) => { if (!saude.AGENTES.some((a) => a.id === req.params.id)) return res.status(404).json({ error: 'Agente não encontrado.' }); res.json(fila.pausarAgente(req.params.id, req.params.acao === 'pausar', req.user.email)); });
app.post('/api/saude/emergencia', requireUser, requireSuper, (req, res) => res.json(fila.pausarEmergencia(req.body?.pausar !== false, req.user.email)));
app.put('/api/saude/alertas', requireUser, requireSuper, (req, res) => {
  const l = (Array.isArray(req.body?.limiares) ? req.body.limiares : []).map(Number).filter((x) => x > 0 && x <= 100);
  if (!l.length) return res.status(400).json({ error: 'Informe os limiares em % (ex.: 70, 85, 95).' });
  store.setSettings({ alerta_limiares: [...new Set(l)].sort((a, b) => a - b) }); store.log({ type: 'alertas_config', by: req.user.email, limiares: l });
  res.json({ ok: true, limiares: alertas.limiares() });
});
// Recria a arte de uma peça (ex.: carrossel que saiu como uma imagem só). Vai para a fila: sobrevive a reinício e não duplica.
// Enquadra as artes já prontas em 4:5 (1080x1350) sem gerar de novo: recorta só fundo; com conteúdo na borda, completa as laterais.
app.post('/api/content/:id/enquadrar-artes', requireUser, requireAdmin, async (req, res) => {
  const it = store.getContent(req.params.id); if (!it) return res.status(404).json({ error: 'Conteúdo não encontrado.' });
  if (it.status === 'publicado' || it.arquivado) return res.status(400).json({ error: 'Esta peça já foi publicada.' });
  try { const r = await ajustarArtesDoItem(it, { forcar: !!req.body?.forcar }); await store.flush(); res.json({ ...r, arte_urls: it.arte_urls, arte_url: it.arte_url, mensagem: r.alteradas ? `${r.alteradas} arte(s) ajustada(s) para 1080x1350.` : 'As artes já estão no tamanho do feed.' }); }
  catch (e) { res.status(500).json({ error: `Não foi possível ajustar as artes: ${e.message}` }); }
});
// Gerar o criativo agora, mesmo passando do teto diário de imagens (decisão do administrador; fica no log).
app.post('/api/content/:id/criativo-agora', requireUser, requireAdmin, (req, res) => {
  const it = store.getContent(req.params.id);
  if (!it) return res.status(404).json({ error: 'Conteúdo não encontrado.' });
  if (it.status !== 'em_arte' || it.arte_url || ehVideo(it)) return res.status(400).json({ error: 'Só peça de imagem em "Em arte" e ainda sem arte.' });
  const { tarefa } = pedirCriativo(it.id, { por: req.user.email, agora: true });
  res.json({ ok: true, tarefa: tarefa.id, estado: tarefa.estado });
});
app.post('/api/content/:id/recriar-arte', requireUser, requireAdmin, (req, res) => {
  const it = store.getContent(req.params.id); if (!it) return res.status(404).json({ error: 'Conteúdo não encontrado.' });
  if (['publicado', 'agendado', 'aprovado', 'cancelado'].includes(it.status) || it.arquivado) return res.status(400).json({ error: 'Só dá para recriar a arte antes da aprovação.' });
  const { tarefa, existente } = pedirRecriacao(it.id, { por: req.user.email });
  res.json({ ok: true, tarefa: tarefa.id, estado: tarefa.estado, existente, mensagem: existente ? 'A recriação desta arte já está na fila.' : 'A arte será recriada (uma imagem por lâmina no carrossel) e a peça volta para Aprovação.' });
});

app.get('/media/:id', async (req, res) => {
  const m = /^[a-f0-9]{32}$/.test(req.params.id) && store.media(req.params.id);
  if (!m) return res.status(404).end();
  try {
    const p = await store.mediaFile(req.params.id);
    if (!p) return res.status(404).end();
    res.sendFile(p, { headers: { 'Content-Type': m.type, 'Cache-Control': 'public, max-age=86400' } });
  } catch (e) { console.error('[media]', e.message); if (!res.headersSent) res.status(500).end(); }
});

// Vídeos das pautas (link público e difícil de adivinhar). sendFile responde a Range: o player do painel avança e o Instagram baixa em partes.
app.get('/video/:arquivo', async (req, res) => {
  const m = /^([a-f0-9]{32})\.(mp4|mov)$/.exec(req.params.arquivo);
  if (!m) return res.status(404).end();
  try {
    const p = await arquivoDoVideo(m[1], store);
    if (!p) return res.status(404).end();
    res.sendFile(p, { headers: { 'Content-Type': m[2] === 'mov' ? 'video/quicktime' : 'video/mp4', 'Cache-Control': 'public, max-age=86400' } });
  } catch (e) { console.error('[video]', e.message); if (!res.headersSent) res.status(500).end(); }
});

// Caixa "perfil do público": a IA traduz a descrição em idade, gênero e interesses reais do Meta.
app.post('/api/segmentacao/sugerir', requireUser, async (req, res) => {
  try { const r = await sugerirPublico(req.body?.descricao); res.status(r.error ? 400 : 200).json(r); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// Vídeo de criativo: o corpo é o próprio arquivo (MP4/MOV), gravado em disco em stream. Sobe ao Meta na aprovação e é apagado em seguida.
app.post('/api/media/video', requireUser, async (req, res) => {
  const tipo = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!TIPOS_VIDEO.includes(tipo)) return res.status(400).json({ error: 'Envie um vídeo MP4 ou MOV.' });
  if (Number(req.headers['content-length'] || 0) > MAX_VIDEO) return res.status(413).json({ error: 'O vídeo passa de 100 MB. Comprima ou corte antes de enviar.' });
  try { const v = await salvarVideo(req); res.json({ id: v.id, mb: Math.round(v.bytes / 1048576 * 10) / 10 }); }
  catch (e) { if (!res.headersSent) res.status(400).json({ error: e.message }); }
});

// Endereço principal: página de vendas. Links de convite, cadastro antigo e retorno de integrações seguem para o painel.
const enviar = (arq) => (_req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(here, '..', 'public', arq)); };
app.get('/', (req, res) => (['invite', 'cadastro', 'linkedin', 'reddit'].some((k) => req.query[k] !== undefined) ? enviar('index.html') : enviar('vendas.html'))(req, res));
app.get('/painel', enviar('index.html'));
app.use(express.static(path.join(here, '..', 'public'), { index: false, setHeaders: (res, f) => { if (/\.html$/.test(f)) res.setHeader('Cache-Control', 'no-cache'); } })); // o painel sempre carrega a versão mais nova

// Portal do cliente assinante (login com papel "cliente"): pedidos, aprovações, marca e assinatura.
app.get(['/portal', '/portal/:aba'], (_req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(here, '..', 'public', 'portal.html')); });
// Página de vendas (pública): apresentação, planos e cadastro com Google.
app.get(['/vendas', '/comecar', '/admin'], (_req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(here, '..', 'public', 'vendas.html')); });

// Link direto por cliente: /disco, /operizy, /senhorita-moca… abrem o painel já na área daquele cliente.
// Endereço de cada página do painel: /<cliente>/<página>[/<visão>] (ex.: /disco/conteudo/calendario, /disco/assinantes).
const PAGINAS_PAINEL = ['visao-geral', 'conteudo', 'trafego', 'comercial', 'solicitacoes', 'time', 'marca', 'integracoes', 'assinantes', 'saude-operacional', 'configuracoes'];
app.get(['/:cliente', '/:cliente/:pagina', '/:cliente/:pagina/:visao'], (req, res, next) => {
  if (!/^[a-z0-9-]{2,60}$/i.test(req.params.cliente) || !store.cliente(req.params.cliente)) return next();
  if (req.params.pagina && !PAGINAS_PAINEL.includes(req.params.pagina)) return next();
  if (req.params.visao && !/^[a-z0-9-]{2,30}$/.test(req.params.visao)) return next();
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(here, '..', 'public', 'index.html'));
});

await store.init().then((m) => console.log(`[store] armazenamento: ${m}`));
garantirTenantPadrao();
{ // criativos de campanha enviados e nunca usados somem em 48 h
  const limpar = () => { try { const v = limparVideos(48 * 3600e3); if (v) console.log(`[media] ${v} vídeo(s) temporário(s) apagado(s)`); const n = store.limparMediaTemp(48 * 3600e3); if (n) console.log(`[media] ${n} criativo(s) temporário(s) apagado(s)`); } catch (e) { console.error('[media]', e.message); } };
  limpar(); setInterval(limpar, 3600e3).unref();
}
if (!store.settings().cliente_ju_almeida_cordeiro_20261202) { // ajuste único pedido em 02/12/2026: cria o cliente Ju Almeida Cordeiro (meta padrão do painel: 3/semana)
  const nome = 'Ju Almeida Cordeiro';
  if (!getCliente(nome)) { const c = store.addCliente({ id: slug(nome), nome, meta_semanal: 3, padrao: false, contas: {}, marca: { nome }, criado_em: new Date().toISOString() }); store.log({ type: 'cliente_criado', id: c.id, by: 'sistema' }); console.log(`[clientes] criado: ${nome}`); }
  store.setSettings({ cliente_ju_almeida_cordeiro_20261202: true });
}
if (!store.settings().kit_ju_almeida_cordeiro_20261202) { // ajuste único pedido em 02/12/2026: aplica o kit da Ju (moodboard + Canva) por cima do que estiver no painel
  const c = getCliente('ju-almeida-cordeiro');
  if (c) {
    const kit = JSON.parse(fs.readFileSync(path.join(here, 'kits', 'ju-almeida-cordeiro.json'), 'utf8'));
    c.marca = { ...(c.marca || {}), ...kit, nome: c.nome };
    store.saveClientes(); store.log({ type: 'brand_updated', id: c.id, by: 'sistema' }); console.log(`[clientes] kit de marca aplicado: ${c.nome}`);
  }
  store.setSettings({ kit_ju_almeida_cordeiro_20261202: true });
}
if (!store.settings().kit_ju_rider_waite_20261202) { // ajuste único pedido em 02/12/2026: a Ju lê pelo Rider-Waite-Smith (XI = A Justiça); atualiza identidade e tom de voz no painel
  const c = getCliente('ju-almeida-cordeiro');
  if (c) {
    const kit = JSON.parse(fs.readFileSync(path.join(here, 'kits', 'ju-almeida-cordeiro.json'), 'utf8'));
    c.marca = { ...(c.marca || {}), identidade: kit.identidade, tom_de_voz: kit.tom_de_voz };
    store.saveClientes(); store.log({ type: 'brand_updated', id: c.id, by: 'sistema' }); console.log(`[clientes] baralho Rider-Waite-Smith registrado: ${c.nome}`);
  }
  store.setSettings({ kit_ju_rider_waite_20261202: true });
}
if (!store.settings().kit_ju_sem_logo_20261203) { // ajuste único pedido em 03/12/2026: posts da Ju assinam só com o nome (sem "Taróloga") e sem o logo NUMA
  const c = getCliente('ju-almeida-cordeiro');
  if (c) {
    const kit = JSON.parse(fs.readFileSync(path.join(here, 'kits', 'ju-almeida-cordeiro.json'), 'utf8'));
    c.marca = { ...(c.marca || {}), identidade: kit.identidade, estilo_visual: kit.estilo_visual, regras_visuais: kit.regras_visuais, proibido: kit.proibido };
    store.saveClientes(); store.log({ type: 'brand_updated', id: c.id, by: 'sistema' }); console.log(`[clientes] assinatura sem profissão e sem logo: ${c.nome}`);
  }
  store.setSettings({ kit_ju_sem_logo_20261203: true });
}
if (!store.settings().clientes_arquivados_20261201) { // ajuste único pedido em 01/12/2026: arquiva Operizy, Senhorita Moça e ContraFluxo Pratas
  const feitos = [];
  for (const id of ['operizy', 'senhorita-moca', 'contrafluxo-pratas']) { const c = getCliente(id); if (c && !c.arquivado && !arquivarCliente(c, true, 'sistema').error) feitos.push(c.nome); }
  store.setSettings({ clientes_arquivados_20261201: true });
  console.log(`[clientes] arquivados: ${feitos.join(', ') || 'nenhum'}`);
}
if (!store.settings().arquivo_disco_20261201) { // ajuste único pedido em 01/12/2026: arquiva os criativos da Disco, menos a pauta pedida nesse dia
  const manter = pautasPedidasHoje('disco', '2026-12-01');
  const r = await arquivarDoCliente('disco', { manter }, 'sistema');
  store.setSettings({ arquivo_disco_20261201: true });
  console.log(`[conteudo] Disco: ${r.arquivados ?? 0} post(s) arquivado(s), ${manter.length} mantido(s)`, r.error || '', r.avisos?.length ? JSON.stringify(r.avisos) : '');
}
if (!store.settings().datas_1_por_dia_20261124) { // ajuste único pedido em 23/11/2026: 1 post por dia a partir de 24/11
  const r = redistribuirDatas({}, 'sistema'); store.setSettings({ datas_1_por_dia_20261124: true }); console.log(`[conteudo] datas redistribuídas: ${r.movidos} post(s)`, JSON.stringify(r.resumo));
}
{ const n = await importSeeds(); if (n) console.log(`[conteudo] ${n} pauta(s) inicial(is) criada(s)`); }
{ // pautas prontas da agência (src/pautas/*.csv): entram os próximos 7 dias, na partida e todo dia
  const rodar = () => { try { for (const r of importarPautasDeArquivo()) if (r.criados) console.log(`[pauta] ${r.cliente}: ${r.criados} pauta(s) importada(s) de ${r.arquivo}`); const a = aplicarArtesDeArquivo(); if (a) console.log(`[artes] ${a} arte(s) entregue(s) para aprovação`); } catch (e) { console.error('[pauta]', e.message); } };
  rodar(); setInterval(rodar, 6 * 3600e3).unref();
}
// --- Camada de execução contínua (independe da IA e do navegador aberto) ---
{ const n = recuperarAcoesIncertas(); if (n.length) console.log(`[acoes] ${n.length} ação(ões) marcadas como incertas após reinício`); }
fila.iniciarWorker();
// O time sempre termina: peça de imagem parada em "Em arte" sem arte entra na fila do Luiz (na partida e a cada 5 min).
{ const varrer = () => { try { const v = varrerCriativos(); if (v.enfileiradas.length) console.log(`[criativos] ${v.enfileiradas.length} peça(s) sem arte na fila do Luiz`); } catch (e) { console.error('[criativos]', e.message); } };
  setTimeout(varrer, 30_000).unref(); setInterval(varrer, 5 * 60e3).unref(); }
// Pedidos abertos de todos os clientes entram na fila na partida (se a IA estiver fora, esperam nela).
const agendarTodos = (completarMeta) => { const out = []; for (const c of store.clientes()) { if (c.arquivado || (completarMeta && !rotinaLiberada(c.id))) continue; if (!completarMeta && !listRequests('aberto', c.id).length) continue; out.push(pedirAtendimento(c.id, { completarMeta, por: completarMeta ? 'rotina 07h' : 'partida' }).tarefa.id); } return out; };
if (autoDisponivel()) setTimeout(() => { try { const ids = agendarTodos(false); if (ids.length) console.log(`[fila] ${ids.length} cliente(s) com pedidos abertos na fila`); } catch (e) { console.error('[fila]', e.message); } }, 20_000).unref();
// Rotina diária às 07h (Recife). O "já rodou hoje" fica GRAVADO: reinício depois das 7h não repete nem pula o dia.
setInterval(() => {
  if (process.env.AUTO_TEAM_DAILY === 'false' || !autoDisponivel()) return;
  const r = new Date(Date.now() - 3 * 3600e3); const dia = r.toISOString().slice(0, 10);
  if (r.getUTCHours() >= 7 && store.settings().rotina_diaria_ultima !== dia) { store.setSettings({ rotina_diaria_ultima: dia }); const ids = agendarTodos(true); store.log({ type: 'rotina_diaria', dia, tarefas: ids.length }); }
}, 60_000).unref();
// Alertas preventivos (deduplicados) a cada minuto.
setInterval(() => alertas.avaliar().catch((e) => console.error('[alertas]', e.message)), 60_000).unref();
setTimeout(() => alertas.avaliar().catch((e) => console.error('[alertas]', e.message)), 15_000).unref();
if (!store.settings().enquadrar_45_20261204) { // ajuste único pedido em 04/12/2026: lâminas geradas em 2:3 passam para 4:5 (1080x1350)
  store.setSettings({ enquadrar_45_20261204: true });
  setTimeout(() => ajustarArtesPendentes().then((f) => console.log(`[conteudo] artes enquadradas em 4:5: ${f.length ? f.map((x) => `${x.id} (${x.alteradas})`).join(', ') : 'nenhuma'}`)).catch((e) => console.error('[enquadrar]', e.message)), 25_000).unref();
}
if (!store.settings().carrossel_errado_20261203) { // ajuste único pedido em 03/12/2026: recria os carrosséis que saíram como uma imagem só
  const ids = recriarCarrosseisErrados('sistema'); store.setSettings({ carrossel_errado_20261203: true });
  console.log(`[conteudo] carrossel(éis) para recriar: ${ids.length ? ids.join(', ') : 'nenhum'}`);
}
setTimeout(() => tick().catch((e) => console.error('[agendador]', e.message)), 10_000).unref(); // recupera posts vencidos após reinício
setInterval(() => tick().catch((e) => console.error('[agendador]', e.message)), 60_000).unref();
setInterval(() => vendas.tick().catch((e) => console.error('[felipe]', e.message)), 60_000).unref();
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => store.flush().finally(() => process.exit(0)));

app.listen(config.port, () => {
  console.log(`traffic-agent na porta ${config.port} · modo ${config.dryRun ? 'SIMULAÇÃO (dry-run)' : 'REAL'} · admin ${config.adminEmail}`);
if (secretFilesUsados.length) console.log(`[config] variáveis lidas de Secret Files: ${secretFilesUsados.join(', ')}`);
  if (!config.appPassword) console.warn('APP_PASSWORD ausente: o administrador não conseguirá entrar até que seja definida.');
  if (!config.mcpToken) console.warn('MCP_TOKEN ausente: o endpoint /mcp ficará bloqueado.');
});
