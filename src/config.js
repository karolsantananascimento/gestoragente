import fs from 'node:fs';
import path from 'node:path';

// Render "Secret Files": um arquivo com nome de variável (ex.: WHATSAPP_TOKEN) em /etc/secrets vale como variável
// de ambiente, se ela não estiver definida. Variável de ambiente sempre tem prioridade.
export function carregarSecretFiles(dir = process.env.SECRETS_DIR || '/etc/secrets') {
  const usados = [];
  let nomes = []; try { nomes = fs.readdirSync(dir); } catch { return usados; }
  for (const nome of nomes) {
    if (!/^[A-Z][A-Z0-9_]{1,80}$/.test(nome) || (process.env[nome] ?? '') !== '') continue;
    try { const v = fs.readFileSync(path.join(dir, nome), 'utf8').trim(); if (v && v.length < 20000) { process.env[nome] = v; usados.push(nome); } } catch {}
  }
  return usados;
}
export const secretFilesUsados = carregarSecretFiles();

const num = (v, d) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d);

export const config = {
  port: num(process.env.PORT, 3000),
  // Seguro por padrão: só sai do modo simulação com DRY_RUN=false explícito
  dryRun: process.env.DRY_RUN !== 'false',
  appPassword: process.env.APP_PASSWORD || '',
  // Conta administradora principal. Entra com este e-mail + APP_PASSWORD até definir a própria senha no painel.
  adminEmail: (process.env.ADMIN_EMAIL || 'knasck@gmail.com').trim().toLowerCase(),
  // Administração geral do SaaS além da conta principal (ex.: sócios): e-mails separados por vírgula em SUPER_ADMINS.
  // Essas contas são sempre administradoras do projeto principal (Disco) e veem e controlam todos os assinantes.
  superAdmins: (process.env.SUPER_ADMINS || '').split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean),
  // Assina as sessões. Se não definido, deriva de APP_PASSWORD + MCP_TOKEN (sessões sobrevivem a reinícios).
  sessionSecret: process.env.SESSION_SECRET || `derived:${process.env.APP_PASSWORD || ''}:${process.env.MCP_TOKEN || ''}`,
  publicUrl: (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, ''),
  // Envio opcional de e-mail de convite (Resend). Sem isso, o painel mostra o link para você copiar.
  resendKey: process.env.RESEND_API_KEY || '',
  mailFrom: process.env.MAIL_FROM || '',
  // "Entrar com Google": Client ID OAuth (tipo Web). Não é segredo. Sem ele, o botão não aparece.
  googleLoginClientId: (process.env.GOOGLE_LOGIN_CLIENT_ID || '').trim(),
  // Quando o Google estiver funcionando, defina DISABLE_PASSWORD_LOGIN=true para aceitar só Google.
  disablePasswordLogin: process.env.DISABLE_PASSWORD_LOGIN === 'true',
  mcpToken: process.env.MCP_TOKEN || '',
  // Render automático de vídeo (docs/RENDER.md). O worker se identifica com RENDER_WORKER_TOKEN.
  // Com repo + token do GitHub, cada pedido dispara o workflow render-video.yml; sem eles, um worker local busca a fila.
  renderWorkerToken: process.env.RENDER_WORKER_TOKEN || '',
  renderGithubRepo: (process.env.RENDER_GITHUB_REPO || '').trim(),
  renderGithubToken: process.env.RENDER_GITHUB_TOKEN || '',
  renderGithubRef: process.env.RENDER_GITHUB_REF || 'main',
  renderGithubWorkflow: process.env.RENDER_GITHUB_WORKFLOW || 'render-video.yml',
  renderGithubApi: (process.env.RENDER_GITHUB_API || 'https://api.github.com').replace(/\/$/, ''),
  approvalPin: process.env.APPROVAL_PIN || '',
  anthropicKey: process.env.ANTHROPIC_API_KEY || '',
  model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
  dataDir: process.env.DATA_DIR || './data',
  // Opcional: Postgres para os dados não se perderem em reinícios (Render, Supabase, Neon...).
  databaseUrl: process.env.DATABASE_URL || '',
  openaiKey: process.env.OPENAI_API_KEY || '',
  // Provedor de IA alternativo (texto). Opcional: entra no fallback quando configurado (src/ia/gerente.js).
  geminiKey: process.env.GEMINI_API_KEY || '',
  openaiImageModel: process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2', // gpt-image-1 foi desligado pela OpenAI em 23/10/2026
  openaiImageQuality: process.env.OPENAI_IMAGE_QUALITY || 'medium',
  openaiImageQualityFinal: process.env.OPENAI_IMAGE_QUALITY_FINAL || 'high',
  openaiImageSizes: { retrato: process.env.OPENAI_SIZE_RETRATO || '', quadrado: '', paisagem: '' },
  imageDailyCap: Number(process.env.IMAGE_DAILY_CAP || 20),
  // Redes sociais (Mariana). Todas opcionais; sem credencial o canal fica como "sem integração".
  social: {
    fbPageId: process.env.META_PAGE_ID || '',
    fbPageToken: process.env.META_PAGE_ACCESS_TOKEN || '',
    igUserId: process.env.INSTAGRAM_USER_ID || '',
    linkedinToken: process.env.LINKEDIN_ACCESS_TOKEN || '',
    linkedinAuthor: process.env.LINKEDIN_AUTHOR_URN || '', // urn:li:organization:123 ou urn:li:person:abc
    tiktokToken: process.env.TIKTOK_ACCESS_TOKEN || '',
  },
  // WhatsApp Business Cloud API (oficial, Meta) e vendas (Felipe Macedo)
  whatsapp: {
    token: process.env.WHATSAPP_TOKEN || '',
    phoneId: process.env.WHATSAPP_PHONE_ID || '',
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || '',
    appId: process.env.META_APP_ID || '',
    appSecret: process.env.WHATSAPP_APP_SECRET || process.env.META_APP_SECRET || '',
    template: process.env.WHATSAPP_TEMPLATE || '',
    templateLang: process.env.WHATSAPP_TEMPLATE_LANG || 'pt_BR',
  },
  vendas: {
    hookKey: process.env.VENDAS_HOOK_KEY || '',
    crmWebhook: process.env.VENDAS_CRM_WEBHOOK || '', // o CRM recebe aqui as mudanças de situação dos leads
    maxDisparosDia: Number(process.env.VENDAS_MAX_DISPAROS_DIA || 50),
    clientePadrao: process.env.VENDAS_CLIENTE_PADRAO || '',
    // E-mail do Felipe (Resend). Remetente num domínio verificado; respostas chegam pelo webhook /hooks/email.
    emailFrom: process.env.VENDAS_EMAIL_FROM || '',
    emailReplyTo: process.env.VENDAS_EMAIL_REPLY_TO || '',
    maxEmailsDia: Number(process.env.VENDAS_MAX_EMAILS_DIA || 50),
    maxComentariosDia: Number(process.env.VENDAS_MAX_COMENTARIOS_DIA || 100), // respostas privadas a comentários (Instagram/Facebook)
    resendWebhookSecret: process.env.RESEND_WEBHOOK_SECRET || '',
  },
  reddit: { clientId: process.env.REDDIT_CLIENT_ID || '', clientSecret: process.env.REDDIT_CLIENT_SECRET || '', userAgent: process.env.REDDIT_USER_AGENT || 'web:gestoragente:1.0 (by /u/' + (process.env.REDDIT_USERNAME || 'gestoragente') + ')' },
  caps: {
    maxDailyBudgetBRL: num(process.env.MAX_DAILY_BUDGET_BRL, 300),
    maxBudgetIncreasePct: num(process.env.MAX_BUDGET_INCREASE_PCT, 20),
    maxActivationsPerDay: num(process.env.MAX_ACTIVATIONS_PER_DAY, 5),
  },
  google: {
    developerToken: process.env.GOOGLE_ADS_DEVELOPER_TOKEN || '',
    clientId: process.env.GOOGLE_ADS_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_ADS_CLIENT_SECRET || '',
    refreshToken: process.env.GOOGLE_ADS_REFRESH_TOKEN || '',
    loginCustomerId: (process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID || '').replace(/-/g, ''),
    version: process.env.GOOGLE_ADS_API_VERSION || 'v21',
  },
  meta: {
    token: process.env.META_ACCESS_TOKEN || '',
    adAccountId: process.env.META_AD_ACCOUNT_ID || '',
    version: process.env.META_API_VERSION || 'v23.0',
    pixelId: process.env.META_PIXEL_ID || '',
  },
  linkedin: {
    token: process.env.LINKEDIN_ACCESS_TOKEN || '',
    adAccountId: process.env.LINKEDIN_AD_ACCOUNT_ID || '',
    version: process.env.LINKEDIN_API_VERSION || '202510',
  },
};

export function socialStatus() {
  const s = config.social;
  return {
    facebook: !!(s.fbPageId && s.fbPageToken),
    instagram: !!(s.igUserId && (s.fbPageToken || config.meta.token)),
    linkedin: !!(s.linkedinToken && s.linkedinAuthor),
    tiktok: false, // exige app aprovado pelo TikTok; ainda não implementado
  };
}

export function platformStatus() {
  const g = config.google, m = config.meta, l = config.linkedin;
  return {
    google: !!(g.developerToken && g.clientId && g.clientSecret && g.refreshToken),
    meta: !!m.token,
    linkedin: !!(l.token && l.adAccountId),
    whatsapp: !!(config.whatsapp.token && config.whatsapp.phoneId),
  };
}
