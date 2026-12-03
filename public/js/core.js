// DEPAI V3.0 — shared frontend core: API client, SSE reader, icons, toasts, modals, markdown, reveal animations.
const P = {
  logo: '<path d="M4 4h7a7 7 0 0 1 0 14H4z"/><path d="M14 18l6 2"/><circle cx="10" cy="11" r="1.6" fill="currentColor" stroke="none"/>',
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M9 17h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  code: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4M14 4l-4 16"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  folderOpen: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1H7.5a2 2 0 0 0-1.9 1.4L3 19z"/><path d="M3 19h15.5l2.4-7.5"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  zip: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M10 7h1M10 10h1M10 13h1M10 16h1v2h-1z"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  github: '<path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12 12 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/>',
  plug: '<path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0zM12 17v5"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  chart: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.3-9.3M17 6l3 3M14 9l2 2"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.4 8.5 8 9 4.6-.5 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>', arrowLeft: '<path d="M19 12H5M12 19l-7-7 7-7"/>', arrowUp: '<path d="M12 19V5M5 12l7-7 7 7"/>', chevronRight: '<path d="m9 18 6-6-6-6"/>', chevronDown: '<path d="m6 9 6 6 6-6"/>',
  send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  paperclip: '<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  refresh: '<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
  upload: '<path d="M12 21V9M7 14l5-5 5 5M5 3h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  play: '<path d="m6 4 14 8-14 8z"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  brain: '<path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1"/>',
  route: '<circle cx="6" cy="19" r="3"/><circle cx="18" cy="5" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  alert: '<path d="M12 3 2 21h20z"/><path d="M12 10v5M12 18h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10M18 9a8 8 0 0 1-8 8H8"/>',
  sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 21h4"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  save: '<path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v5h8M7 21v-7h10v7"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  wrench: '<path d="M14.7 6.3a4 4 0 0 0 5 5L22 14l-8 8-2.3-2.3a4 4 0 0 0-5-5L2 10l8-8z"/>',
  package: '<path d="m16.5 9.4-9-5.2M21 16V8l-9-5-9 5v8l9 5z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/>',
};
export function icon(name, cls = '') { return `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[name] || P.info}</svg>`; }

/* ------------------------------ Back navigation ----------------------------- */
/** Remember where the user came from (e.g. the exact app feature) before leaving the page. */
export function rememberReturn(url = location.href) { try { sessionStorage.setItem('depai_return', url); } catch {} }
/** Return to the page the user came from (same site only), otherwise to `fallback`. */
export function goBack(fallback = '/') {
  let target = '';
  try { target = sessionStorage.getItem('depai_return') || ''; } catch {}
  if (!target && document.referrer) target = document.referrer;
  try {
    const u = new URL(target, location.href);
    if (u.origin === location.origin && u.pathname !== location.pathname) { sessionStorage.removeItem('depai_return'); location.href = u.href; return; }
  } catch {}
  location.href = fallback;
}
/** Wire every [data-back] button (label "Kembali", optional data-fallback). */
export function mountBackButtons(root = document, fallback) {
  root.querySelectorAll('[data-back]:not([data-back-ready])').forEach((b) => {
    b.setAttribute('data-back-ready', '');
    if (!b.innerHTML.trim()) b.innerHTML = `${icon('arrowLeft', 'sm')}<span class="lbl">Kembali</span>`;
    b.addEventListener('click', (e) => { e.preventDefault(); goBack(b.dataset.fallback || fallback || '/'); });
  });
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function h(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }

/* ------------------------------- API client ------------------------------- */
let CSRF = sessionStorage.getItem('depai_csrf') || '';
export function setCsrf(t) { CSRF = t || ''; if (t) sessionStorage.setItem('depai_csrf', t); else sessionStorage.removeItem('depai_csrf'); }
export class ApiError extends Error { constructor(msg, status, code, details) { super(msg); this.status = status; this.code = code; this.details = details; } }

export async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  let body = opts.body;
  if (body && !(body instanceof FormData) && typeof body !== 'string') { body = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  const method = (opts.method || (body ? 'POST' : 'GET')).toUpperCase();
  if (method !== 'GET' && CSRF) headers['X-CSRF-Token'] = CSRF;
  const res = await fetch(`/api${path}`, { method, headers, body, credentials: 'same-origin', signal: opts.signal });
  if (opts.raw) { if (!res.ok) throw await toErr(res); return res; }
  if (res.status === 401 && !opts.allow401) { if (location.pathname.startsWith('/app')) location.href = '/auth?view=login&next=' + encodeURIComponent(location.pathname + location.hash); throw new ApiError('Authentication required', 401); }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (!res.ok) {
    if (typeof data === 'string') {
      const vercel = res.headers.get('x-vercel-error');
      const ref = res.headers.get('x-vercel-id');
      throw new ApiError(vercel ? `Server function crashed (${vercel}). Check Vercel → Logs${ref ? ' — ref ' + ref : ''}.` : `Request failed (${res.status})${data ? ': ' + data.slice(0, 160) : ''}`, res.status, vercel || 'http_error');
    }
    throw new ApiError(data?.error || `Request failed (${res.status})`, res.status, data?.code, data?.details);
  }
  return data;
}
async function toErr(res) { let d = null; try { d = await res.json(); } catch {} return new ApiError(d?.error || `Request failed (${res.status})`, res.status, d?.code); }

/** POST/GET that returns Server-Sent Events; calls onEvent(event, data). Returns when the stream ends. */
export async function stream(path, { body, method = 'POST', onEvent, signal }) {
  const headers = { Accept: 'text/event-stream' };
  if (body) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && CSRF) headers['X-CSRF-Token'] = CSRF;
  const res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin', signal });
  if (!res.ok || !res.body) throw await toErr(res);
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      let ev = 'message'; const data = [];
      for (const line of chunk.split('\n')) { if (line.startsWith('event:')) ev = line.slice(6).trim(); else if (line.startsWith('data:')) data.push(line.slice(5).trimStart()); }
      if (!data.length) continue;
      let parsed; try { parsed = JSON.parse(data.join('\n')); } catch { parsed = data.join('\n'); }
      onEvent(ev, parsed);
    }
  }
}

/* --------------------------------- Toasts --------------------------------- */
export function toast(msg, type = 'info', ms = 4200) {
  let box = $('.toasts'); if (!box) { box = h('<div class="toasts" role="status" aria-live="polite"></div>'); document.body.append(box); }
  const t = h(`<div class="toast ${type}">${icon(type === 'ok' ? 'checkCircle' : type === 'err' ? 'alert' : 'info')}<div class="grow">${esc(msg)}</div></div>`);
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 220); }, ms);
}
export const toastErr = (e) => toast(e?.message || String(e), 'err', 6000);

/* --------------------------------- Modals --------------------------------- */
export function modal({ title, body = '', foot = '', wide = false, onClose } = {}) {
  const back = h(`<div class="modal-back" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal ${wide ? 'wide' : ''}">
    <div class="modal-head"><h3>${esc(title)}</h3><button class="btn ghost icon-btn sm" data-close aria-label="Close">${icon('x')}</button></div>
    <div class="modal-body"></div>${foot !== null ? '<div class="modal-foot"></div>' : ''}</div></div>`);
  const b = $('.modal-body', back); if (typeof body === 'string') b.innerHTML = body; else b.append(body);
  const f = $('.modal-foot', back); if (f) { if (typeof foot === 'string') f.innerHTML = foot; else f.append(foot); if (!foot) f.remove(); }
  const prev = document.activeElement;
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); prev?.focus?.(); onClose?.(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  $$('[data-close]', back).forEach((x) => x.addEventListener('click', close));
  document.addEventListener('keydown', onKey);
  document.body.append(back);
  setTimeout(() => ($('input,textarea,select', back) || $('.btn.primary', back))?.focus(), 30);
  return { el: back, body: b, close };
}
export function confirmDialog(title, message, { confirm = 'Confirm', danger = false } = {}) {
  return new Promise((res) => {
    let done = false;
    const m = modal({ title, body: `<p class="muted">${esc(message)}</p>`, foot: `<button class="btn ghost" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(confirm)}</button>`, onClose: () => { if (!done) res(false); } });
    $('[data-ok]', m.el).addEventListener('click', () => { done = true; m.close(); res(true); });
  });
}
export function promptDialog(title, { label = '', value = '', placeholder = '', confirm = 'Save', textarea = false } = {}) {
  return new Promise((res) => {
    let done = false;
    const fieldHtml = textarea ? `<textarea class="textarea" rows="8" placeholder="${esc(placeholder)}">${esc(value)}</textarea>` : `<input class="input" value="${esc(value)}" placeholder="${esc(placeholder)}">`;
    const m = modal({ title, wide: textarea, body: `<div class="field"><label>${esc(label)}</label>${fieldHtml}</div>`,
      foot: `<button class="btn ghost" data-close>Cancel</button><button class="btn primary" data-ok>${esc(confirm)}</button>`, onClose: () => { if (!done) res(null); } });
    const inp = $('input,textarea', m.body);
    const ok = () => { done = true; const v = inp.value.trim(); m.close(); res(v || null); };
    $('[data-ok]', m.el).addEventListener('click', ok);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (!textarea || e.ctrlKey || e.metaKey)) { e.preventDefault(); ok(); } });
  });
}

/* -------------------------------- Markdown -------------------------------- */
export function renderMarkdown(src) {
  const raw = window.marked ? window.marked.parse(src || '', { gfm: true, breaks: false }) : `<p>${esc(src).replace(/\n/g, '<br>')}</p>`;
  const clean = window.DOMPurify ? window.DOMPurify.sanitize(raw, { USE_PROFILES: { html: true } }) : esc(src);
  const wrap = document.createElement('div'); wrap.innerHTML = clean;
  wrap.querySelectorAll('a').forEach((a) => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
  wrap.querySelectorAll('pre > code').forEach((code) => {
    const lang = (code.className.match(/language-([\w+-]+)/) || [])[1] || '';
    if (window.hljs) { try { if (lang && hljs.getLanguage(lang)) code.innerHTML = hljs.highlight(code.textContent, { language: lang }).value; else hljs.highlightElement(code); } catch {} }
    const pre = code.parentElement;
    const block = h(`<div class="codeblock"><div class="codeblock-head"><span>${esc(lang || 'code')}</span><button class="btn ghost sm" data-copy-code>${icon('copy', 'sm')}Copy</button></div></div>`);
    pre.replaceWith(block); block.append(pre);
  });
  return wrap.innerHTML;
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy-code]'); if (!b) return;
  const code = b.closest('.codeblock').querySelector('code').textContent;
  await copyText(code); b.innerHTML = `${icon('check', 'sm')}Copied`; setTimeout(() => (b.innerHTML = `${icon('copy', 'sm')}Copy`), 1500);
});
export async function copyText(t) {
  try { await navigator.clipboard.writeText(t); } catch { const ta = h('<textarea style="position:fixed;opacity:0"></textarea>'); ta.value = t; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
}

/* ------------------------------- Formatters ------------------------------- */
export function fmtBytes(n) { n = Number(n || 0); if (n < 1024) return `${n} B`; if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`; return `${(n / 1048576).toFixed(1)} MB`; }
export function fmtNum(n) { n = Number(n || 0); return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : n.toLocaleString(); }
export function timeAgo(d) {
  if (!d) return '—'; const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 45) return 'just now'; if (s < 3600) return `${Math.round(s / 60)}m ago`; if (s < 86400) return `${Math.round(s / 3600)}h ago`; if (s < 604800) return `${Math.round(s / 86400)}d ago`;
  return new Date(d).toLocaleDateString();
}
export const fmtCtx = (n) => (n ? (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}k`) : '—');

/* --------------------- Reveal animations (both directions) ---------------- */
export function initReveal(root = document) {
  const els = $$('.reveal', root);
  if (!('IntersectionObserver' in window)) { els.forEach((e) => e.classList.add('in')); return; }
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) en.target.classList.toggle('in', en.isIntersecting);
  }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
  els.forEach((e) => io.observe(e));
  return io;
}
