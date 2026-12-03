// Fila de render de vídeo: o Vítor salva o plano (JSON) no card, o vídeo entra na fila e um worker
// (GitHub Actions, o PC da agência ou um servidor próprio) renderiza e devolve o MP4 para aprovação.
import { store } from './store.js';
import { config } from './config.js';
import { normalizarPlano } from '../render/plano.js';
import { ehVideo, STATUS } from './content.js';

const agora = () => new Date().toISOString();
const PARADO_MS = 40 * 60 * 1000; // renderizando há mais de 40 min = worker caiu; volta para a fila

export const motorConfigurado = () => (config.renderGithubRepo && config.renderGithubToken ? 'github' : 'worker');
export const workerConfigurado = () => !!config.renderWorkerToken;

const hist = (it, by, text) => { (it.historico ||= []).push({ at: agora(), by, text }); it.historico = it.historico.slice(-50); it.updatedAt = agora(); };

// Dispara o workflow do GitHub Actions para um card (só quando configurado).
async function dispararGithub(id) {
  const url = `${config.renderGithubApi}/repos/${config.renderGithubRepo}/actions/workflows/${config.renderGithubWorkflow}/dispatches`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.renderGithubToken}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json' },
    body: JSON.stringify({ ref: config.renderGithubRef, inputs: { id } }),
  });
  if (r.status !== 204) { let m = ''; try { m = (await r.json()).message || ''; } catch {} throw new Error(`GitHub recusou o disparo (${r.status}${m ? `: ${m}` : ''}).`); }
}

// Salva o plano e coloca o vídeo na fila. plano pode vir como objeto ou string JSON.
export async function pedirRender(id, planoBruto, by) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  if (!ehVideo(it)) return { error: 'Este item não é de vídeo.' };
  if (!['em_video', 'ajustes'].includes(it.status)) return { error: `Este conteúdo está "${STATUS[it.status]}"; só renderiza vídeo em "Em vídeo" ou com ajustes.` };
  if (!workerConfigurado()) return { error: 'Render automático desligado: configure RENDER_WORKER_TOKEN no servidor (veja docs/RENDER.md).' };
  let plano = it.plano_render;
  if (planoBruto !== undefined && planoBruto !== null && planoBruto !== '') {
    const n = normalizarPlano(planoBruto);
    if (n.error) return { error: `Plano de render inválido: ${n.error}` };
    plano = n.plano;
  }
  if (!plano) return { error: 'Este card ainda não tem plano de render. O Vítor precisa montar o plano (JSON) antes.' };
  if (it.render?.status === 'renderizando' && Date.now() - Date.parse(it.render.inicio || 0) < PARADO_MS) return { error: 'Este vídeo já está sendo renderizado. Aguarde.' };
  it.plano_render = plano;
  const motor = motorConfigurado();
  it.render = { status: 'fila', motor, pedidoEm: agora(), por: by, tentativas: (it.render?.tentativas || 0) };
  hist(it, by, `Vídeo enviado para render automático (${motor === 'github' ? 'GitHub Actions' : 'worker'}).`);
  store.saveContent();
  store.log({ type: 'render_pedido', id, motor, by });
  if (motor === 'github') {
    try { await dispararGithub(id); }
    catch (e) { it.render = { ...it.render, status: 'erro', erro: e.message }; store.saveContent(); return { error: e.message, item: it }; }
  }
  return { item: it, motor };
}

// Worker pega o próximo trabalho (ou um id específico). Marca como "renderizando".
export function pegarTrabalho(id) {
  const lista = store.content().filter((c) => c.plano_render && ['em_video', 'ajustes'].includes(c.status));
  const parado = (c) => c.render?.status === 'renderizando' && Date.now() - Date.parse(c.render.inicio || 0) > PARADO_MS;
  const it = id ? lista.find((c) => c.id === id && (c.render?.status === 'fila' || parado(c) || c.render?.status === 'erro'))
    : lista.filter((c) => c.render?.status === 'fila' || parado(c)).sort((a, b) => String(a.render.pedidoEm).localeCompare(String(b.render.pedidoEm)))[0];
  if (!it) return null;
  it.render = { ...it.render, status: 'renderizando', inicio: agora(), tentativas: (it.render?.tentativas || 0) + 1, erro: undefined };
  store.saveContent();
  const cl = store.cliente(it.cliente_id);
  let logo = cl?.marca?.logo_url || '';
  if (logo.startsWith('/')) logo = `${config.publicUrl}${logo}`;
  return { id: it.id, titulo: it.titulo, cliente: cl?.nome || it.marca, logo_url: logo, plano: it.plano_render };
}

export function marcarErro(id, erro) {
  const it = store.getContent(id);
  if (!it) return { error: 'Conteúdo não encontrado.' };
  it.render = { ...(it.render || {}), status: 'erro', erro: String(erro || 'Falha no render.').slice(0, 400), fim: agora() };
  hist(it, 'render', `Render falhou: ${it.render.erro}`);
  store.saveContent();
  return { item: it };
}

export function marcarPronto(id) {
  const it = store.getContent(id);
  if (!it) return;
  it.render = { ...(it.render || {}), status: 'pronto', fim: agora(), erro: undefined };
  store.saveContent();
}

export const statusRender = () => ({
  ligado: workerConfigurado(), motor: motorConfigurado(),
  fila: store.content().filter((c) => c.render?.status === 'fila').length,
  renderizando: store.content().filter((c) => c.render?.status === 'renderizando').length,
});
