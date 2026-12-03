import { env } from '../config/env.js';

/**
 * Transactional e-mail via Resend HTTP API (works on serverless).
 * When RESEND_API_KEY is not configured the link is written to the server log
 * (never returned to the client) so the operator can still complete the flow.
 */
export async function sendMail(to: string, subject: string, html: string, text: string): Promise<{ delivered: boolean }> {
  if (!env.RESEND_API_KEY) {
    console.warn(`[mail] RESEND_API_KEY not set — e-mail to ${to} not sent. Subject: ${subject}\n${text}`);
    return { delivered: false };
  }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, html, text }),
  });
  if (!r.ok) { console.error('[mail] send failed', r.status, await r.text().catch(() => '')); return { delivered: false }; }
  return { delivered: true };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
export function actionEmail(title: string, intro: string, cta: string, url: string) {
  const html = `<div style="font-family:Inter,Arial,sans-serif;background:#090909;color:#f5f5f5;padding:32px">
  <div style="max-width:520px;margin:auto;background:#151515;border:1px solid #292929;border-radius:14px;padding:28px">
  <h2 style="margin:0 0 12px">${esc(title)}</h2><p style="color:#bdbdbd;line-height:1.6">${esc(intro)}</p>
  <p><a href="${esc(url)}" style="display:inline-block;background:#f5f5f5;color:#090909;padding:10px 18px;border-radius:10px;text-decoration:none;font-weight:600">${esc(cta)}</a></p>
  <p style="color:#929292;font-size:12px">If the button does not work, open: ${esc(url)}</p></div></div>`;
  return { html, text: `${title}\n\n${intro}\n\n${cta}: ${url}` };
}
