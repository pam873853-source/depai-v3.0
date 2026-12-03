import { api, setCsrf, icon, esc, $, toast, mountBackButtons } from './core.js';
mountBackButtons();

$('#logo').innerHTML = icon('logo');
const view = $('#view');
const params = new URLSearchParams(location.search);
const next = () => { const n = params.get('next'); return n === 'github' ? '/app#/github' : n && n.startsWith('/') && !n.startsWith('//') ? n : '/app'; };
let githubEnabled = false;
api('/auth/providers').then((r) => { githubEnabled = r.github; if (['login', 'register'].includes(current)) render(current); }).catch(() => {});

const alertBox = (msg, type = 'err') => `<div class="alert ${type}">${icon(type === 'ok' ? 'checkCircle' : 'alert', 'sm')}<span>${esc(msg)}</span></div>`;
const ghBtn = () => githubEnabled ? `<a class="btn full" href="/api/auth/github/start?purpose=login">${icon('github')}Continue with GitHub</a><div class="divider">or</div>` : '';
const pwField = (id, label, auto) => `<div class="field"><label for="${id}">${label}</label><div class="pw"><input class="input" id="${id}" name="${id}" type="password" autocomplete="${auto}" required minlength="${auto === 'new-password' ? 10 : 1}" maxlength="128">
  <button type="button" class="btn ghost sm" data-toggle="${id}" aria-label="Show password">${icon('eye', 'sm')}</button></div></div>`;
const strength = (p) => [p.length >= 10, /[a-z]/.test(p) && /[A-Z]/.test(p), /\d/.test(p), /[^\w]/.test(p) || p.length >= 14].filter(Boolean).length;

const VIEWS = {
  login: () => `<div><h1>Welcome back</h1></div><p class="sub">Sign in to your DEPAI workspace.</p>
    ${params.get('error') ? alertBox(params.get('error')) : ''}${ghBtn()}
    <form class="col" style="gap:14px" novalidate>
      <div class="field"><label for="email">E-mail</label><input class="input" id="email" name="email" type="email" autocomplete="email" required maxlength="254"></div>
      ${pwField('password', 'Password', 'current-password')}
      <div class="msg"></div>
      <button class="btn primary full" type="submit">Sign in</button>
    </form>
    <div class="links"><a href="?view=forgot">Forgot password?</a><a href="?view=register">Create an account</a></div>`,
  register: () => `<div><h1>Create your account</h1></div><p class="sub">Start building with your own AI agent.</p>${ghBtn()}
    <form class="col" style="gap:14px" novalidate>
      <div class="field"><label for="name">Name</label><input class="input" id="name" name="name" autocomplete="name" required maxlength="120"></div>
      <div class="field"><label for="email">E-mail</label><input class="input" id="email" name="email" type="email" autocomplete="email" required maxlength="254"></div>
      ${pwField('password', 'Password', 'new-password')}
      <div class="meter"><i id="meter"></i></div><p class="hint">At least 10 characters with upper- and lower-case letters and a number.</p>
      <div class="msg"></div>
      <button class="btn primary full" type="submit">Create account</button>
    </form>
    <div class="links"><span>Already have an account?</span><a href="?view=login">Sign in</a></div>`,
  forgot: () => `<div><h1>Reset your password</h1></div><p class="sub">We'll e-mail you a reset link if the account exists.</p>
    <form class="col" style="gap:14px" novalidate>
      <div class="field"><label for="email">E-mail</label><input class="input" id="email" name="email" type="email" autocomplete="email" required></div>
      <div class="msg"></div><button class="btn primary full" type="submit">Send reset link</button>
    </form><div class="links"><a href="?view=login">Back to sign in</a></div>`,
  reset: () => `<div><h1>Choose a new password</h1></div><p class="sub">All other sessions will be signed out.</p>
    <form class="col" style="gap:14px" novalidate>${pwField('password', 'New password', 'new-password')}<div class="meter"><i id="meter"></i></div>
      ${pwField('password2', 'Confirm password', 'new-password')}<div class="msg"></div><button class="btn primary full" type="submit">Update password</button></form>
    <div class="links"><a href="?view=login">Back to sign in</a></div>`,
  verify: () => `<div><h1>Verifying your e-mail…</h1></div><div class="msg"><div class="row muted"><span class="spinner"></span>Please wait</div></div>`,
};

let current = 'login';
function render(v) {
  current = VIEWS[v] ? v : 'login';
  document.title = `${{ login: 'Sign in', register: 'Create account', forgot: 'Forgot password', reset: 'Reset password', verify: 'Verify e-mail' }[current]} — DEPAI V3.0`;
  view.innerHTML = VIEWS[current]();
  view.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', () => { const i = $('#' + b.dataset.toggle); i.type = i.type === 'password' ? 'text' : 'password'; }));
  const pw = $('#password'); const meter = $('#meter');
  if (pw && meter) pw.addEventListener('input', () => { const s = strength(pw.value); meter.style.width = `${s * 25}%`; meter.style.background = ['var(--err)', 'var(--err)', 'var(--warn)', 'var(--blue)', 'var(--ok)'][s]; });
  const form = view.querySelector('form'); if (form) form.addEventListener('submit', submit);
  if (current === 'verify') verify();
  view.querySelector('input')?.focus();
}

async function submit(e) {
  e.preventDefault();
  const f = e.currentTarget; const msg = f.querySelector('.msg'); const btn = f.querySelector('button[type=submit]');
  const data = Object.fromEntries(new FormData(f));
  msg.innerHTML = '';
  if (!f.checkValidity()) { msg.innerHTML = alertBox('Please fill in all fields correctly.'); return; }
  const label = btn.textContent; btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>${esc(label)}`;
  try {
    if (current === 'login') {
      const r = await api('/auth/login', { body: { email: data.email, password: data.password }, allow401: true });
      setCsrf(r.csrf_token); location.href = next(); return;
    }
    if (current === 'register') {
      const r = await api('/auth/register', { body: { name: data.name, email: data.email, password: data.password } });
      if (r.verification_required) { view.innerHTML = `<h1>Check your inbox</h1>${alertBox(r.email_sent ? 'We sent a verification link to your e-mail.' : 'Account created, but e-mail delivery is not configured on this server. Ask the administrator to verify your account.', r.email_sent ? 'ok' : 'err')}<a class="btn full" href="?view=login">Back to sign in</a>`; return; }
      setCsrf(r.csrf_token); location.href = '/app#/dashboard?welcome=1'; return;
    }
    if (current === 'forgot') { await api('/auth/forgot-password', { body: { email: data.email } }); msg.innerHTML = alertBox('If an account exists for that e-mail, a reset link has been sent.', 'ok'); f.reset(); }
    if (current === 'reset') {
      if (data.password !== data.password2) throw new Error('Passwords do not match');
      await api('/auth/reset-password', { body: { token: params.get('token') || '', password: data.password } });
      view.innerHTML = `<h1>Password updated</h1>${alertBox('You can now sign in with your new password.', 'ok')}<a class="btn primary full" href="?view=login">Sign in</a>`; return;
    }
  } catch (err) {
    const det = Array.isArray(err.details) ? err.details.map((d) => d.message).join(' · ') : '';
    msg.innerHTML = alertBox(det || err.message);
  }
  btn.disabled = false; btn.textContent = label;
}

async function verify() {
  const msg = view.querySelector('.msg');
  try { await api('/auth/verify-email', { body: { token: params.get('token') || '' } }); view.innerHTML = `<h1>E-mail verified</h1>${alertBox('Your e-mail address is confirmed.', 'ok')}<a class="btn primary full" href="/app">Open dashboard</a>`; }
  catch (e) { msg.innerHTML = alertBox(e.message) + '<a class="btn full" href="?view=login" style="margin-top:12px">Back to sign in</a>'; }
}

// Already signed in? Go straight to the dashboard (except reset/verify flows).
api('/auth/me', { allow401: true }).then((me) => { if (me.authenticated && ['login', 'register'].includes(current)) { setCsrf(me.csrf_token); location.replace(next()); } }).catch(() => {});
render(params.get('view') || 'login');
addEventListener('popstate', () => render(new URLSearchParams(location.search).get('view') || 'login'));
view.addEventListener('click', (e) => { const a = e.target.closest('a[href^="?view="]'); if (!a) return; e.preventDefault(); history.pushState(null, '', a.getAttribute('href')); const p = new URLSearchParams(a.getAttribute('href')); render(p.get('view')); });
