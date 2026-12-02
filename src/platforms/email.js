import crypto from 'node:crypto';
import { config } from '../config.js';
import { httpJson, NotConfigured } from '../http.js';

// E-mail do Felipe (pré-vendas) via Resend. Envio: POST /emails. Respostas: webhook de recebimento (Resend Inbound,
// assinado com Svix) ou qualquer serviço que faça POST com { from, subject, text } e a chave do webhook.
const remetente = () => config.vendas.emailFrom || config.mailFrom;
export const configurado = () => !!(config.resendKey && remetente());
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function normalizarEmail(raw) {
  const m = String(raw ?? '').match(/<([^>]+)>/); const e = (m ? m[1] : String(raw ?? '')).trim().toLowerCase();
  return /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i.test(e) && e.length <= 160 ? e : null;
}

// Link de descadastro assinado: só quem recebeu o e-mail consegue usar.
export const tokenSair = (leadId) => crypto.createHmac('sha256', `${config.sessionSecret}:email-sair`).update(String(leadId)).digest('hex').slice(0, 32);
export const tokenSairValido = (leadId, t) => { const a = Buffer.from(tokenSair(leadId)), b = Buffer.from(String(t || '')); return a.length === b.length && crypto.timingSafeEqual(a, b); };
export const linkSair = (leadId) => `${config.publicUrl}/hooks/email/sair?l=${encodeURIComponent(leadId)}&t=${tokenSair(leadId)}`;

export function montarCorpo(texto, { empresa = '', leadId } = {}) {
  const sair = leadId && config.publicUrl ? linkSair(leadId) : '';
  const rodapeTxt = `\n\n--\nFelipe · assistente virtual (IA)${empresa ? ` da ${empresa}` : ''}\n${sair ? `Não quer mais receber nossos e-mails? ${sair}` : 'Não quer mais receber nossos e-mails? Responda "PARAR".'}`;
  const paras = String(texto).trim().split(/\n{2,}/).map((p) => `<p style="margin:0 0 12px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  const rodapeHtml = `<p style="margin:20px 0 0;color:#666;font-size:12px">Felipe · assistente virtual (IA)${empresa ? ` da ${esc(empresa)}` : ''}<br>${sair ? `Não quer mais receber nossos e-mails? <a href="${esc(sair)}">Descadastrar</a>` : 'Não quer mais receber nossos e-mails? Responda "PARAR".'}</p>`;
  return { text: String(texto).trim() + rodapeTxt, html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#222">${paras}${rodapeHtml}</div>` };
}

export async function enviar({ para, assunto, texto, empresa, leadId, emResposta }) {
  if (!configurado()) throw new NotConfigured('E-mail (Resend)', ['RESEND_API_KEY', 'VENDAS_EMAIL_FROM ou MAIL_FROM']);
  const corpo = montarCorpo(texto, { empresa, leadId });
  const headers = {};
  if (leadId && config.publicUrl) { headers['List-Unsubscribe'] = `<${linkSair(leadId)}>`; headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click'; }
  if (emResposta) { headers['In-Reply-To'] = emResposta; headers.References = emResposta; }
  const body = { from: remetente(), to: [para], subject: String(assunto || '').slice(0, 200), text: corpo.text, html: corpo.html, headers };
  if (config.vendas.emailReplyTo) body.reply_to = config.vendas.emailReplyTo;
  return httpJson('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${config.resendKey}` }, body });
}

// Tira do texto da resposta o e-mail citado ("Em ... escreveu:", linhas com ">", assinatura).
export function limparResposta(t) {
  const linhas = String(t || '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const l of linhas) {
    if (/^\s*>/.test(l)) break;
    if (/^\s*(Em .{4,120}escreveu:?|On .{4,120}wrote:?|-{2,}\s*(Original Message|Mensagem original)|De:\s.+|From:\s.+|Enviado do meu|Sent from my)/i.test(l)) break;
    if (/^--\s*$/.test(l)) break;
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
}
const semHtml = (h) => String(h || '').replace(/<(br|\/p|\/div)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

// Verifica a assinatura Svix do webhook da Resend (RESEND_WEBHOOK_SECRET = whsec_...).
export function assinaturaSvixValida(raw, h = {}) {
  const segredo = config.vendas.resendWebhookSecret; if (!segredo || !raw) return false;
  const id = h['svix-id'], ts = h['svix-timestamp'], sig = h['svix-signature'];
  if (!id || !ts || !sig || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const chave = Buffer.from(segredo.replace(/^whsec_/, ''), 'base64');
  const esperado = crypto.createHmac('sha256', chave).update(`${id}.${ts}.${raw.toString('utf8')}`).digest('base64');
  return String(sig).split(' ').some((p) => { const v = p.split(',')[1] || ''; const a = Buffer.from(v), b = Buffer.from(esperado); return a.length === b.length && crypto.timingSafeEqual(a, b); });
}

// Converte o payload de recebimento em { id, de, nome, assunto, texto, message_id }. Aceita Resend (email.received),
// Postmark (From/TextBody) e formato simples ({ from, subject, text }).
export async function extrairRecebido(body = {}) {
  const d = body?.type === 'email.received' ? (body.data || {}) : body;
  const fromRaw = d.from?.email || d.from || d.From || d.sender || '';
  const de = normalizarEmail(typeof fromRaw === 'object' ? fromRaw.address : fromRaw);
  if (!de) return null;
  let texto = d.text || d.TextBody || d['stripped-text'] || d.plain || '';
  let html = d.html || d.HtmlBody || '';
  const id = d.email_id || d.id || d.MessageID || d['message-id'] || '';
  if (!texto && !html && d.email_id && config.resendKey) { // Resend: o webhook traz só os metadados; o conteúdo vem da API de recebimento
    try { const r = await httpJson(`https://api.resend.com/emails/receiving/${encodeURIComponent(d.email_id)}`, { headers: { Authorization: `Bearer ${config.resendKey}` } }); texto = r.text || ''; html = r.html || ''; } catch { /* sem conteúdo */ }
  }
  const nomeM = String(typeof fromRaw === 'string' ? fromRaw : '').match(/^\s*"?([^"<]+?)"?\s*</);
  const hdr = d.headers || {};
  const messageId = d.message_id || (Array.isArray(d.Headers) ? d.Headers.find((x) => /^message-id$/i.test(x.Name))?.Value : '') || hdr['message-id'] || hdr['Message-ID'] || '';
  return { id: String(id).slice(0, 200), de, nome: nomeM ? nomeM[1].trim().slice(0, 120) : (d.FromName || ''), assunto: String(d.subject || d.Subject || '').slice(0, 200), texto: limparResposta(texto || semHtml(html)), message_id: String(messageId).slice(0, 300) };
}
