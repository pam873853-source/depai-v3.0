import { api, setCsrf, icon, esc, $, $$, toast, toastErr, confirmDialog, rememberReturn } from './core.js';

/* Global app state shared by views */
export const state = { me: null, settings: {}, user: null };

const NAV = [
  ['GENERAL', [['dashboard', 'Dashboard', 'home'], ['agent', 'AI Agent', 'bot'], ['chat/new', 'New Chat', 'plus'], ['history', 'Chat History', 'history']]],
  ['AI WORKSPACE', [['coding', 'AI Coding', 'code'], ['builder', 'Project Builder', 'layers'], ['files', 'File Manager', 'folder'], ['terminal', 'Terminal', 'terminal'], ['editor', 'Code Editor', 'edit'], ['zip', 'ZIP Manager', 'zip']]],
  ['INTEGRATIONS', [['models', 'AI Models', 'cpu'], ['opencode', 'OpenCode', 'box'], ['github', 'GitHub', 'github'], ['connections', 'API Connections', 'plug']]],
  ['MANAGEMENT', [['projects', 'Projects', 'briefcase'], ['tasks', 'Tasks', 'list'], ['analytics', 'Usage Analytics', 'chart'], ['docs', 'Documentation', 'book']]],
  ['ACCOUNT', [['profile', 'Profile', 'user'], ['api-settings', 'API Settings', 'key'], ['security', 'Security', 'shield'], ['preferences', 'Preferences', 'sliders'], ['logout', 'Logout', 'logout']]],
];

/* route → [module, title] ; params via #/name/arg?query */
const ROUTES = {
  dashboard: ['dashboard', 'Dashboard'], agent: ['chat', 'AI Agent'], chat: ['chat', 'Chat'], history: ['history', 'Chat History'],
  coding: ['workspace', 'AI Coding'], workspace: ['workspace', 'Workspace'], files: ['workspace', 'File Manager'], terminal: ['workspace', 'Terminal'], editor: ['workspace', 'Code Editor'],
  builder: ['builder', 'Project Builder'], zip: ['zip', 'ZIP Manager'],
  models: ['models', 'AI Models'], opencode: ['opencode', 'OpenCode'], github: ['github', 'GitHub'], connections: ['connections', 'API Connections'],
  projects: ['projects', 'Projects'], tasks: ['tasks', 'Tasks'], analytics: ['analytics', 'Usage Analytics'], docs: ['docs', 'Documentation'],
  profile: ['account', 'Profile'], 'api-settings': ['account', 'API Settings'], security: ['account', 'Security'], preferences: ['account', 'Preferences'],
};

const shell = $('#shell'); const sidebar = $('#sidebar'); const view = $('#view');

function renderSidebar() {
  const u = state.user || {};
  const name = u.display_name || u.email || '';
  const av = u.avatar_url || u.github_avatar;
  sidebar.innerHTML = `<div class="sb-head"><a href="#/dashboard" class="brand"><span class="brand-mark">${icon('logo', 'sm')}</span><span class="brand-text">DEPAI <span class="badge blue">V3.0</span></span></a>
      <button class="btn ghost icon-btn sm sb-collapse" id="sbCollapse" aria-label="Collapse sidebar">${icon('chevronLeft')}</button></div>
    <nav class="sb-nav">${NAV.map(([g, items]) => `<div class="sb-group"><div class="sb-label">${g}</div>${items.map(([r, l, i]) =>
      `<${r === 'logout' ? 'button' : 'a'} class="sb-item" ${r === 'logout' ? 'data-logout' : `href="#/${r}"`} data-route="${r}" data-tip="${l}">${icon(i)}<span class="lbl">${l}</span></${r === 'logout' ? 'button' : 'a'}>`).join('')}</div>`).join('')}</nav>
    <div class="sb-foot"><a href="#/profile" class="avatar" aria-label="Profile">${av ? `<img src="${esc(av)}" alt="">` : esc(name.slice(0, 1).toUpperCase())}</a>
      <div class="who"><b class="truncate">${esc(u.display_name || 'Account')}</b><small class="truncate" style="display:block">${esc(u.email || '')}</small></div></div>`;
  $('#sbCollapse').addEventListener('click', toggleCollapse);
  $('[data-logout]', sidebar).addEventListener('click', logout);
  setupTips();
}

function toggleCollapse() {
  const c = !shell.classList.contains('collapsed');
  shell.classList.toggle('collapsed', c);
  $('#sbCollapse').innerHTML = icon(c ? 'chevronRight' : 'chevronLeft');
  api('/account/settings', { method: 'PATCH', body: { sidebar_collapsed: c } }).catch(() => {});
}

let tipEl;
function setupTips() {
  $$('.sb-item', sidebar).forEach((el) => {
    el.addEventListener('mouseenter', () => {
      if (!shell.classList.contains('collapsed') || innerWidth <= 900) return;
      const r = el.getBoundingClientRect();
      tipEl = document.createElement('div'); tipEl.className = 'tip'; tipEl.textContent = el.dataset.tip;
      tipEl.style.left = `${r.right + 10}px`; tipEl.style.top = `${r.top + r.height / 2 - 14}px`; document.body.append(tipEl);
    });
    el.addEventListener('mouseleave', () => { tipEl?.remove(); tipEl = null; });
  });
}

async function logout() {
  if (!(await confirmDialog('Log out', 'End this session on this device?', { confirm: 'Log out' }))) return;
  try { await api('/auth/logout', { method: 'POST' }); } catch {}
  setCsrf(''); location.href = '/auth?view=login';
}

export function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [path, qs] = raw.split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  return { name: parts[0] || 'dashboard', args: parts.slice(1), query: new URLSearchParams(qs || ''), path };
}
export const go = (h) => { location.hash = h.startsWith('#') ? h : `#/${h.replace(/^\//, '')}`; };
export function setTitle(t) { $('#pageTitle').textContent = t; document.title = `${t} — DEPAI V3.0`; }
export function setTopRight(html = '') { const el = $('#topRight'); el.innerHTML = html; return el; }

let cleanup = null; let navToken = 0;
/* In-app back navigation. Each in-app history entry is stamped with its depth (history.state.d),
 * so the topbar "Kembali" button also stays correct with the browser's own back/forward buttons. */
let prevHref = '';
function stampDepth() {
  if (typeof history.state?.d === 'number') return history.state.d;
  const d = (typeof stampDepth.last === 'number' ? stampDepth.last + 1 : 0);
  history.replaceState({ ...(history.state || {}), d }, '');
  return d;
}
function onHashChange(e) { prevHref = e.oldURL || ''; route(); }
function appBack() {
  if ((history.state?.d ?? 0) > 0) { history.back(); return; }
  if (parseHash().name !== 'dashboard') go('dashboard');
}

async function route() {
  const r = parseHash();
  if (r.name === 'docs') { rememberReturn(prevHref || location.origin + '/app#/dashboard'); location.href = '/docs'; return; }
  const def = ROUTES[r.name] || ROUTES.dashboard;
  const my = ++navToken;
  try { cleanup?.(); } catch {} cleanup = null;
  shell.classList.remove('drawer');
  tipEl?.remove();
  const active = r.name === 'chat' && r.args[0] === 'new' ? 'chat/new' : r.name === 'chat' ? 'history' : r.name === 'workspace' ? (r.query.get('tab') === 'terminal' ? 'terminal' : 'coding') : r.name;
  $$('.sb-item', sidebar).forEach((a) => a.classList.toggle('active', a.dataset.route === active));
  setTitle(def[1]); setTopRight('');
  const depth = stampDepth(); stampDepth.last = depth;
  $('#backBtn')?.classList.toggle('hidden', r.name === 'dashboard' && depth === 0);
  view.innerHTML = '<div class="page"><div class="skeleton" style="height:42px;width:40%"></div><div class="skeleton" style="height:160px"></div><div class="skeleton" style="height:260px"></div></div>';
  try {
    const mod = await import(`./views/${def[0]}.js`);
    if (my !== navToken) return;
    view.innerHTML = '';
    view.scrollTop = 0;
    cleanup = (await mod.render(view, { ...r, route: r.name, title: def[1] })) || null;
  } catch (e) {
    if (my !== navToken) return;
    console.error(e);
    view.innerHTML = `<div class="page"><div class="empty">${icon('alert', 'lg')}<h3>Could not load this page</h3><p>${esc(e.message)}</p><button class="btn" data-reload>Reload</button></div></div>`;
  }
}

export async function refreshMe() {
  const me = await api('/auth/me', { allow401: true });
  if (!me.authenticated) { location.href = '/auth?view=login&next=' + encodeURIComponent('/app' + location.hash); return null; }
  setCsrf(me.csrf_token);
  state.me = me; state.user = me.user; state.settings = me.settings || {};
  return me;
}

async function boot() {
  $('#menuBtn').innerHTML = icon('menu');
  $('#backBtn').innerHTML = `${icon('arrowLeft', 'sm')}<span class="lbl">Kembali</span>`;
  $('#backBtn').addEventListener('click', appBack);
  window.DepaiTheme?.mount();
  $('#menuBtn').addEventListener('click', () => shell.classList.add('drawer'));
  $('#scrim').addEventListener('click', () => shell.classList.remove('drawer'));
  addEventListener('keydown', (e) => { if (e.key === 'Escape') shell.classList.remove('drawer'); });
  let me;
  try { me = await refreshMe(); } catch (e) { view.innerHTML = `<div class="page"><div class="empty">${icon('alert', 'lg')}<h3>Server unreachable</h3><p>${esc(e.message)}</p><button class="btn" data-reload>Retry</button></div></div>`; return; }
  if (!me) return;
  if (state.settings.sidebar_collapsed && innerWidth > 900) shell.classList.add('collapsed');
  if (state.settings.reduced_motion) document.body.classList.add('reduced-motion');
  // Theme: the account preference wins on a new device; local changes are saved to the account.
  const T = window.DepaiTheme;
  const saved = state.settings.preferences?.theme;
  if (T && saved && saved !== T.get()) T.set(saved, { silent: true });
  addEventListener('depai:theme-pref', (e) => {
    const preferences = { ...(state.settings.preferences || {}), theme: e.detail };
    state.settings.preferences = preferences;
    api('/account/settings', { method: 'PATCH', body: { preferences } }).catch(() => {});
  });
  renderSidebar();
  if (state.settings.sidebar_collapsed) $('#sbCollapse').innerHTML = icon('chevronRight');
  if (!me.user.email_verified) toast('Your e-mail is not verified yet. Check your inbox or resend from Security.', 'info', 7000);
  const qp = new URLSearchParams(location.search);
  if (qp.get('github')) { toast(qp.get('github') === 'connected' ? 'GitHub connected' : `GitHub: ${qp.get('github')}`, qp.get('github') === 'connected' ? 'ok' : 'err'); history.replaceState(null, '', '/app' + location.hash); }
  addEventListener('hashchange', onHashChange);
  route();
}
export function refreshSidebar() { renderSidebar(); route.__noop; const r = parseHash(); $$('.sb-item', sidebar).forEach((a) => a.classList.toggle('active', a.dataset.route === r.name)); }
export { toast, toastErr };
boot();

document.addEventListener('click', (e) => { if (e.target.closest('[data-reload]')) location.reload(); });
