// Aviso por e-mail a cada solicitação de pauta: o texto vai exatamente como foi enviado, para a administradora
// copiar e levar para a produção do time enquanto a IA do servidor estiver indisponível.
// Destinatário: PEDIDOS_EMAIL ou, sem ele, o e-mail da administradora (ADMIN_EMAIL). Envio pelo Resend (RESEND_API_KEY + MAIL_FROM).
import { config } from './config.js';
import { store } from './store.js';
import { httpJson } from './http.js';

export const emailPedidosPara = () => String(process.env.PEDIDOS_EMAIL || config.adminEmail || '').trim();
export const emailConfigurado = () => !!(config.resendKey && config.mailFrom && emailPedidosPara());

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const quandoRecife = (iso) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Recife' });

export async function emailDoPedido(pedido, { cliente = '', por = '', anexo = '' } = {}) {
  const marcar = (email) => { store.updatePedido(pedido.id, { email }); return email; };
  if (!emailConfigurado()) return marcar({ enviado: false, motivo: 'Envio de e-mail não configurado no servidor (RESEND_API_KEY e MAIL_FROM).' });
  const meta = [
    ['Cliente', cliente],
    ['Formato', pedido.formato_midia + (pedido.formato_inferido ? ' (deduzido pelo texto)' : '')],
    ['Redes', (pedido.canais || []).join(', ')],
    ['Data sugerida', pedido.data_publicacao || '—'],
    ['Enviado por', por],
    ['Em', quandoRecife(pedido.em)],
    ['ID do pedido', pedido.id],
  ];
  const text = `${pedido.texto}${anexo ? `\n\n${anexo}` : ''}\n\n---\n${meta.map(([k, v]) => `${k}: ${v}`).join('\n')}`;
  const html = `<p style="margin:0 0 8px;color:#6B7280;font:13px Arial,sans-serif">Nova solicitação de pauta no GestorAgent (${esc(cliente)}):</p>`
    + `<pre style="white-space:pre-wrap;font:14px/1.5 Arial,sans-serif;background:#F5F6FA;border:1px solid #E5E7EB;border-radius:8px;padding:12px;margin:0">${esc(pedido.texto)}</pre>`
    + (anexo ? `<pre style="white-space:pre-wrap;font:13px/1.5 Arial,sans-serif;color:#374151;margin:12px 0 0">${esc(anexo)}</pre>` : '')
    + `<table style="margin-top:12px;font:13px Arial,sans-serif;color:#374151">${meta.map(([k, v]) => `<tr><td style="color:#6B7280;padding:2px 12px 2px 0">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>`;
  try {
    await httpJson('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.resendKey}` },
      body: { from: config.mailFrom, to: [emailPedidosPara()], subject: `Nova solicitação de pauta · ${cliente}`, text, html },
    });
    store.log({ type: 'pedido_email', id: pedido.id, ok: true });
    return marcar({ enviado: true, em: new Date().toISOString() });
  } catch (e) {
    store.log({ type: 'pedido_email', id: pedido.id, ok: false, erro: String(e.message).slice(0, 200) });
    return marcar({ enviado: false, motivo: String(e.message).slice(0, 200) });
  }
}
