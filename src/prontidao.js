import { config, platformStatus } from './config.js';
import { store } from './store.js';
import { kitCompleto, listRequests } from './content.js';
import { redesDe, diagnostico } from './platforms/social.js';
import { chaveDe } from './chaves.js';
import { anthropic, iaStatus, msgIA } from './agent.js';

// Prontidão: o que cada etapa do fluxo (pedido → pauta → arte → aprovação → publicação → campanha) precisa para rodar sozinha.
// Cada item: ok = true (pronto), false (bloqueia a etapa) ou null (aviso / passo manual); "como" diz o que fazer.
// Sem "testar", só olha a configuração e o histórico (instantâneo, sem custo). Com "testar", pergunta às APIs se as chaves valem.

const item = (nome, ok, detalhe = '', como = '') => ({ nome, ok, detalhe, como });
const DIA = 86400e3;

// Último erro da IA do time: se a última rodada automática do cliente (ou de qualquer cliente) falhou, a chave/crédito está com problema.
function ultimaRodada(clienteId) {
  const a = store.audit().find((e) => (e.type === 'auto_hugo' || e.type === 'auto_hugo_erro') && (!clienteId || e.cliente === clienteId))
    || store.audit().find((e) => e.type === 'auto_hugo' || e.type === 'auto_hugo_erro');
  return a || null;
}

async function testarAnthropic() {
  try { await anthropic().models.list({ limit: 1 }); return { ok: true }; } catch (e) { return { ok: false, erro: msgIA(e) }; }
}
async function testarOpenAI() {
  try {
    const r = await fetch('https://api.openai.com/v1/models?limit=1', { headers: { Authorization: `Bearer ${config.openaiKey}` }, signal: AbortSignal.timeout(15000) });
    if (r.ok) return { ok: true };
    const j = await r.json().catch(() => ({}));
    return { ok: false, erro: r.status === 401 ? 'A OpenAI recusou a chave (inválida ou revogada).' : (j.error?.message || `HTTP ${r.status}`) };
  } catch (e) { return { ok: null, erro: `Não consegui falar com a OpenAI agora (${e.message}).` }; }
}

export async function prontidao(clienteRef, { testar = false } = {}) {
  const cl = store.cliente(clienteRef) || store.cliente();
  const id = cl?.id;
  const etapas = [];

  // 1) Pedido e pauta (Hugo)
  {
    const itens = [];
    if (!config.anthropicKey) itens.push(item('Chave da IA (Anthropic)', false, 'ANTHROPIC_API_KEY não está no servidor: o chat só entende comandos fixos e o Hugo não escreve pautas.', 'Crie uma chave em console.anthropic.com e cadastre ANTHROPIC_API_KEY no Render → Environment.'));
    else if (testar) {
      const t = await testarAnthropic();
      itens.push(item('Chave da IA (Anthropic)', t.ok, t.ok ? 'A Anthropic aceitou a chave agora.' : t.erro, t.ok ? '' : 'Gere uma chave nova em console.anthropic.com (confira o crédito em Plans & Billing) e troque ANTHROPIC_API_KEY no Render.'));
    } else {
      const u = ultimaRodada(id);
      const falhou = u?.type === 'auto_hugo_erro';
      const erro = falhou ? msgIA(u.erro) : (iaStatus.erro || '');
      itens.push(item('Chave da IA (Anthropic)', erro ? false : null,
        erro ? `A última rodada do time falhou (${String(u?.at || '').slice(0, 16).replace('T', ' ')}): ${erro}` : (u ? 'A última rodada do time funcionou. Use "Testar agora" para confirmar a chave.' : 'Chave cadastrada, ainda sem rodada registrada. Use "Testar agora" para confirmar.'),
        erro ? 'Gere uma chave nova em console.anthropic.com (confira o crédito) e troque ANTHROPIC_API_KEY no Render.' : ''));
    }
    const kit = kitCompleto(cl?.marca || {});
    itens.push(item(`Kit de marca${cl ? ` de ${cl.nome}` : ''}`, cl ? kit : false, kit ? 'Identidade, tom de voz, estilo visual e de comunicação preenchidos.' : 'Incompleto: o time recusa pedidos deste cliente.', kit ? '' : 'Preencha a aba Marca (identidade, tom de voz, estilo visual e estilo de comunicação).'));
    const parados = id ? listRequests('aberto', id).filter((p) => Date.now() - Date.parse(p.em || 0) > DIA) : [];
    if (parados.length) itens.push(item('Pedidos parados', null, `${parados.length} pedido(s) aberto(s) há mais de 1 dia.`, 'Rode o time de novo (depois de resolver a IA) ou cancele os que não valem mais.'));
    itens.push(item('Rotina diária (07h)', process.env.AUTO_TEAM_DAILY !== 'false' && config.anthropicKey ? true : null, process.env.AUTO_TEAM_DAILY === 'false' ? 'Desligada (AUTO_TEAM_DAILY=false).' : config.anthropicKey ? 'Completa a meta semanal de cada cliente com kit completo.' : 'Volta a rodar quando a chave da IA estiver cadastrada.'));
    etapas.push({ id: 'pauta', titulo: '1. Pedido e pauta (Hugo)', itens });
  }

  // 2) Arte (Luiz): o criativo automático exige OpenAI, modo real e link público
  {
    const itens = [];
    if (!config.openaiKey) itens.push(item('Geração de imagem (OpenAI)', false, 'OPENAI_API_KEY não está no servidor: a arte não é gerada sozinha e a peça fica em "Em arte" esperando o Luiz/Canva.', 'Crie uma chave em platform.openai.com e cadastre OPENAI_API_KEY no Render → Environment.'));
    else if (testar) { const t = await testarOpenAI(); itens.push(item('Geração de imagem (OpenAI)', t.ok, t.ok ? 'A OpenAI aceitou a chave agora.' : t.erro, t.ok === false ? 'Gere outra chave em platform.openai.com e troque OPENAI_API_KEY no Render.' : '')); }
    else itens.push(item('Geração de imagem (OpenAI)', true, 'Chave cadastrada. Use "Testar agora" para confirmar.'));
    itens.push(item('Modo real', !config.dryRun, config.dryRun ? 'DRY_RUN ligado: nenhuma imagem é gerada e nada é publicado.' : 'Ligado.', config.dryRun ? 'Defina DRY_RUN=false no Render quando terminar os testes.' : ''));
    itens.push(item('Link público (PUBLIC_URL)', !!config.publicUrl, config.publicUrl || 'Sem link público, a imagem gerada não tem endereço para publicar.', config.publicUrl ? '' : 'Defina PUBLIC_URL no Render (ex.: https://gestoragente.onrender.com).'));
    const hoje = new Date().toISOString().slice(0, 10);
    const usadas = store.audit().filter((e) => e.type === 'imagem_gerada' && String(e.at).startsWith(hoje)).length;
    itens.push(item('Teto diário de imagens', usadas < config.imageDailyCap, `${usadas} de ${config.imageDailyCap} usadas hoje.`, usadas < config.imageDailyCap ? '' : 'Aumente IMAGE_DAILY_CAP no Render ou espere até amanhã.'));
    etapas.push({ id: 'arte', titulo: '2. Arte (Luiz)', itens });
  }

  // 3) Vídeo (Vítor): ainda sem geração automática
  etapas.push({ id: 'video', titulo: '3. Vídeo (Vítor)', itens: [item('Edição do vídeo', null, 'O Vítor entrega o roteiro e o plano de edição; o vídeo final ainda é feito fora do sistema.', 'Envie o vídeo pronto pelo card (Enviar vídeo) para ele subir para aprovação.')] });

  // 4) Publicação (Mariana)
  {
    const itens = [];
    const r = id ? redesDe(id) : {};
    const nomes = { instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn' };
    for (const [k, nome] of Object.entries(nomes)) itens.push(item(nome, r[k] ? true : null, r[k] ? 'Conectado.' : 'Sem conta conectada para este cliente: a peça aprovada precisa ser publicada à mão.', r[k] ? '' : (k === 'linkedin' ? 'Marca → Publicação → Conectar LinkedIn.' : 'Cadastre a página/Instagram do cliente na aba Marca (ou Configurações → Chaves).')));
    itens.push(item('TikTok', null, 'Sem integração: publique à mão.'));
    if (testar && id && (r.facebook || r.instagram)) {
      try {
        const d = await diagnostico(id);
        itens.push(item('Token da Meta (publicação)', d.token.ok && !d.permissoes.faltam.length, d.token.ok ? (d.permissoes.faltam.length ? `Faltam permissões: ${d.permissoes.faltam.join(', ')}` : `Válido (${d.token.origem}).`) : (d.token.erro || 'Token inválido.'), (d.dicas || []).join(' ')));
      } catch (e) { itens.push(item('Token da Meta (publicação)', null, `Não consegui testar agora: ${e.message}`)); }
    }
    etapas.push({ id: 'publicacao', titulo: '4. Publicação (Mariana)', itens });
  }

  // 5) Campanhas (Camila)
  {
    const itens = [];
    const tokenMeta = (id && chaveDe(id, 'meta_token')) || config.meta.token;
    const conta = (id && chaveDe(id, 'meta_ad_account_id')) || config.meta.adAccountId;
    itens.push(item('Meta Ads: token', !!tokenMeta, tokenMeta ? (id && chaveDe(id, 'meta_token') ? 'Token próprio do cliente.' : 'Token do servidor (META_ACCESS_TOKEN).') : 'Sem token da Meta.', tokenMeta ? '' : 'Cadastre o token na aba Chaves do cliente ou META_ACCESS_TOKEN no Render.'));
    if (testar && tokenMeta) {
      try {
        const res = await fetch(`https://graph.facebook.com/${config.meta.version}/me?fields=id,name&access_token=${encodeURIComponent(tokenMeta)}`, { signal: AbortSignal.timeout(15000) });
        const j = await res.json().catch(() => ({}));
        itens.push(item('Meta Ads: token válido', res.ok, res.ok ? `A Meta aceitou o token (${j.name || j.id}).` : (j.error?.message || `HTTP ${res.status}`), res.ok ? '' : 'Gere um token novo do Usuário do Sistema (ads_management, ads_read) e atualize.'));
      } catch (e) { itens.push(item('Meta Ads: token válido', null, `Não consegui falar com a Meta agora (${e.message}).`)); }
    }
    itens.push(item('Meta Ads: conta de anúncios', conta ? true : null, conta || 'Sem conta padrão: a Camila pergunta ou lista as contas (meta_listar_contas).', conta ? '' : 'Informe a conta (act_…) na aba Chaves do cliente.'));
    itens.push(item('Camila conversa e monta campanhas', !!config.anthropicKey, config.anthropicKey ? 'Pelo chat, com aprovação antes de criar e antes de ativar.' : 'Sem a chave da IA, só os comandos fixos (pausar, ativar, orçamento).'));
    itens.push(item('Google Ads', platformStatus().google ? true : null, platformStatus().google ? 'Credenciais cadastradas.' : 'Sem credenciais.', platformStatus().google ? '' : 'Peça o developer token na MCC e cadastre as variáveis GOOGLE_ADS_* no Render (veja o SETUP.md).'));
    etapas.push({ id: 'campanhas', titulo: '5. Campanhas (Camila)', itens });
  }

  const bloqueios = etapas.flatMap((e) => e.itens.filter((i) => i.ok === false).map((i) => `${e.titulo}: ${i.nome}`));
  return { cliente: cl?.nome || '', testado: testar, verificado_em: new Date().toISOString(), pronto: !bloqueios.length, bloqueios, etapas };
}
