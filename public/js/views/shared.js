import { api, icon, esc, $, $$, h, toast, toastErr, modal, fmtCtx, fmtBytes, timeAgo } from '../core.js';

export const MODES = [
  ['auto', 'Auto', 'Smart routing picks the best connected model'], ['coding', 'Coding', 'Write and modify code'], ['debug', 'Debug', 'Find and fix errors'],
  ['planning', 'Planning', 'Architecture and task breakdown'], ['agent', 'Agent', 'Autonomous: files, terminal, build, test'], ['general', 'General Assistant', 'Everyday questions'],
  ['fast', 'Fast', 'Prefer the quickest model'], ['deep', 'Deep Reasoning', 'Prefer reasoning-capable models'],
];

/* ---------------- Popover menu ---------------- */
let openPop = null;
export function closePop() { openPop?.remove(); openPop = null; }
document.addEventListener('mousedown', (e) => { if (openPop && !openPop.contains(e.target) && !e.target.closest('[data-pop-anchor]')) closePop(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePop(); });
export function popover(anchor, el, { align = 'left', above = false } = {}) {
  closePop(); anchor.setAttribute('data-pop-anchor', '');
  el.classList.add('pop'); document.body.append(el); openPop = el;
  const r = anchor.getBoundingClientRect(); const w = el.offsetWidth; const ht = el.offsetHeight;
  let left = align === 'right' ? r.right - w : r.left; left = Math.max(8, Math.min(left, innerWidth - w - 8));
  let top = above || r.bottom + ht + 8 > innerHeight ? r.top - ht - 8 : r.bottom + 6; top = Math.max(8, top);
  el.style.left = `${left}px`; el.style.top = `${top}px`;
  return el;
}
export function menu(anchor, items, opts) {
  const el = h(`<div role="menu">${items.map((it, i) => it === '-' ? '<div style="height:1px;background:var(--border);margin:4px 0"></div>'
    : `<button class="opt" role="menuitem" data-i="${i}">${icon(it.icon || 'info')}<span>${esc(it.label)}${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</span></button>`).join('')}</div>`);
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (!b) return; closePop(); items[+b.dataset.i].run(); });
  return popover(anchor, el, opts);
}

/* ---------------- Models ---------------- */
let modelCache = null;
export async function loadModels(force = false) {
  if (!modelCache || force) modelCache = await api('/models');
  return modelCache;
}
export function invalidateModels() { modelCache = null; }
export function capBadges(m) {
  return [m.context_window ? `<span class="badge">${fmtCtx(m.context_window)} ctx</span>` : '',
    m.supports_tools ? '<span class="badge blue">tools</span>' : m.supports_tools === false ? '<span class="badge">no tools</span>' : '',
    m.supports_vision ? '<span class="badge">vision</span>' : '', m.supports_reasoning ? '<span class="badge">reasoning</span>' : ''].join('');
}
/** Model picker popover. onPick(model|null) — null means Auto routing. */
export async function modelPicker(anchor, { selected, onPick, allowAuto = true }) {
  const el = h(`<div class="model-pop"><div class="mp-head"><input class="input" placeholder="Search models, providers, IDs…" aria-label="Search models">
    <div class="row between"><span class="hint" data-count></span><div class="row" style="gap:4px"><button class="btn ghost sm" data-refresh>${icon('refresh', 'sm')}Refresh</button><a class="btn ghost sm" href="#/models">${icon('plus', 'sm')}Custom</a></div></div></div>
    <div class="mp-list"><div class="row muted" style="padding:14px"><span class="spinner"></span>Loading connected models…</div></div></div>`);
  popover(anchor, el, { above: anchor.closest('.composer') != null });
  const list = $('.mp-list', el); const input = $('input', el);
  let data;
  const row = (m) => `<div class="mrow ${m.id === selected ? 'sel' : ''}" data-id="${m.id}" role="option" tabindex="0">
      <div class="grow"><div class="row" style="gap:6px"><span class="nm truncate">${esc(m.display_name)}</span><span class="dot ok" title="Connected"></span></div>
      <div class="id truncate">${esc(m.provider_name)} · ${esc(m.model_id)}</div><div class="caps">${capBadges(m)}</div></div>
      <button class="btn ghost icon-btn sm" data-fav="${m.id}" aria-label="Favorite" style="color:${m.is_favorite ? 'var(--warn)' : 'var(--dim)'}">${icon('star', 'sm')}</button></div>`;
  const draw = () => {
    const s = input.value.toLowerCase().trim();
    const ms = data.models.filter((m) => !s || `${m.display_name} ${m.model_id} ${m.provider_name}`.toLowerCase().includes(s));
    $('[data-count]', el).textContent = `${data.total} connected model${data.total === 1 ? '' : 's'}`;
    if (!data.total) { list.innerHTML = `<div class="empty" style="padding:24px"><p>No connected models yet. Add a provider API key or OpenCode server first.</p><a class="btn sm primary" href="#/connections">Connect a provider</a></div>`; return; }
    const fav = ms.filter((m) => data.favorites.includes(m.id)); const rec = data.recent.map((id) => ms.find((m) => m.id === id)).filter(Boolean);
    list.innerHTML = (allowAuto && !s ? `<div class="mrow ${!selected ? 'sel' : ''}" data-id="" tabindex="0"><span class="avatar" style="width:28px;height:28px">${icon('route', 'sm')}</span><div class="grow"><div class="nm">Auto (smart routing)</div><div class="id">Picks a connected model per task and shows why</div></div></div>` : '')
      + (fav.length && !s ? `<div class="mp-sec">Favorites</div>${fav.map(row).join('')}` : '')
      + (rec.length && !s ? `<div class="mp-sec">Recently used</div>${rec.map(row).join('')}` : '')
      + `<div class="mp-sec">All connected</div>${ms.slice(0, 400).map(row).join('') || '<p class="hint" style="padding:10px">No match.</p>'}`;
  };
  try { data = await loadModels(); draw(); } catch (e) { list.innerHTML = `<p class="hint" style="padding:14px">${esc(e.message)}</p>`; return; }
  input.focus(); input.addEventListener('input', draw);
  $('[data-refresh]', el).addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true; b.innerHTML = '<span class="spinner"></span>Refreshing';
    try { const r = await api('/models/refresh', { method: 'POST' }); const bad = r.results.filter((x) => !x.ok); if (bad.length) toast(bad.map((x) => `${x.provider}: ${x.error}`).join('\n'), 'err'); data = await loadModels(true); draw(); }
    catch (er) { toastErr(er); } b.disabled = false; b.innerHTML = `${icon('refresh', 'sm')}Refresh`;
  });
  list.addEventListener('click', async (e) => {
    const f = e.target.closest('[data-fav]');
    if (f) { e.stopPropagation(); const m = data.models.find((x) => x.id === f.dataset.fav); try { await api(`/models/${m.id}/favorite`, { body: { favorite: !m.is_favorite } }); m.is_favorite = !m.is_favorite; data.favorites = data.models.filter((x) => x.is_favorite).map((x) => x.id); draw(); } catch (er) { toastErr(er); } return; }
    const r = e.target.closest('.mrow'); if (!r) return;
    closePop(); onPick(r.dataset.id ? data.models.find((m) => m.id === r.dataset.id) : null);
  });
  list.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.closest('.mrow')?.click(); });
}

/* ---------------- Uploads with progress ---------------- */
export function upload(path, form, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); x.open('POST', `/api${path}`); x.withCredentials = true;
    x.setRequestHeader('X-CSRF-Token', sessionStorage.getItem('depai_csrf') || '');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    x.onload = () => { let d; try { d = JSON.parse(x.responseText); } catch { d = { error: x.responseText }; } x.status < 300 ? resolve(d) : reject(Object.assign(new Error(d.error || `Upload failed (${x.status})`), { status: x.status, details: d.details })); };
    x.onerror = () => reject(new Error('Network error during upload'));
    x.send(form);
  });
}
export function pickFiles({ accept = '', multiple = false, directory = false } = {}) {
  return new Promise((res) => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.multiple = multiple; if (directory) i.webkitdirectory = true;
    i.onchange = () => res([...i.files]); i.click();
  });
}

/* ---------------- Projects ---------------- */
export async function pickProject(title = 'Select a project') {
  const { projects } = await api('/projects');
  return new Promise((resolve) => {
    let picked = null;
    const m = modal({ title, body: projects.length ? `<div class="list">${projects.map((p) => `<button class="li click" style="border:0;background:none;width:100%;text-align:left;color:inherit" data-id="${p.id}">${icon('folder')}<div class="grow"><b>${esc(p.name)}</b><div class="hint">${esc(p.language || 'empty')} · ${p.total_files || 0} files · ${timeAgo(p.last_activity_at)}</div></div>${icon('chevronRight', 'sm')}</button>`).join('')}</div>`
      : `<div class="empty"><p>No projects yet.</p></div>`, foot: `<a class="btn" href="#/builder" data-close>${icon('plus')}New project</a>`, onClose: () => resolve(picked) });
    m.body.addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) { picked = projects.find((p) => p.id === b.dataset.id); m.close(); } });
  });
}

/** Download a project ZIP via a real authenticated request. */
export async function downloadZip(projectId, name = 'project') {
  try {
    const res = await api(`/projects/${projectId}/export`, { raw: true });
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition') || ''; const fn = /filename="?([^"]+)"?/.exec(cd)?.[1] || `${name}.zip`;
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fn; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast(`Downloaded ${fn} (${fmtBytes(blob.size)})`, 'ok');
  } catch (e) { toastErr(e); }
}
export async function previewExport(projectId) {
  const m = modal({ title: 'ZIP preview', wide: true, body: '<div class="row muted"><span class="spinner"></span>Building file list…</div>', foot: null });
  try {
    const r = await api(`/projects/${projectId}/export/preview`);
    const inc = r.included || r.files || []; const exc = r.excluded || [];
    m.body.innerHTML = `<p class="hint">${inc.length} files will be included${r.total_bytes != null ? ` · ${fmtBytes(r.total_bytes)}` : ''}. Secrets (.env, keys), node_modules, build caches and .git are excluded automatically.</p>
      <div class="tree-pre" style="margin-top:10px">${esc(inc.map((f) => typeof f === 'string' ? f : `${f.path}${f.size != null ? `  (${fmtBytes(f.size)})` : ''}`).join('\n') || '(empty)')}</div>
      ${exc.length ? `<p class="hint" style="margin-top:12px">Excluded:</p><div class="tree-pre" style="max-height:160px">${esc(exc.map((f) => typeof f === 'string' ? f : `${f.path}  — ${f.reason || ''}`).join('\n'))}</div>` : ''}
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn primary" data-dl>${icon('download')}Download ZIP</button></div>`;
    $('[data-dl]', m.body).addEventListener('click', () => { downloadZip(projectId); m.close(); });
  } catch (e) { m.body.innerHTML = `<p class="hint">${esc(e.message)}</p>`; }
}

/** Push dialog — always explicit, shows the target repo and changes. */
export async function pushDialog(project, { defaultMessage = '' } = {}) {
  if (!project.github_full_name) { linkRepoDialog(project); return; }
  const m = modal({ title: 'Push to GitHub', wide: true, body: '<div class="row muted"><span class="spinner"></span>Comparing with remote…</div>', foot: null });
  let ch;
  try { ch = await api(`/projects/${project.id}/github/changes`); }
  catch (e) { m.body.innerHTML = `<p class="hint">${esc(e.message)}</p>${e.status === 400 || e.status === 403 ? '<a class="btn" href="#/github">Open GitHub settings</a>' : ''}`; return; }
  const list = (k, label) => (ch[k] || []).length ? `<div><b style="font-size:13px">${label} (${ch[k].length})</b><div class="tree-pre" style="max-height:120px;margin-top:6px">${esc(ch[k].join('\n'))}</div></div>` : '';
  m.body.innerHTML = `<div class="col" style="gap:14px">
    <div class="banner">${icon('github')}<span>Target repository <b>${esc(project.github_full_name)}</b></span></div>
    ${!(ch.added?.length || ch.modified?.length || ch.deleted?.length) ? '<p class="muted">No changes compared to the remote branch.</p>' : `${list('added', 'Added')}${list('modified', 'Modified')}${list('deleted', 'Deleted')}`}
    <div class="form-grid"><div class="field"><label>Branch</label><input class="input" name="branch" value="${esc(ch.branch || project.github_branch || 'main')}"></div>
    <div class="field"><label>Create from (optional, new branch)</label><input class="input" name="from" placeholder="e.g. main"></div></div>
    <div class="field"><label>Commit message</label><input class="input" name="msg" maxlength="300" value="${esc(defaultMessage || ch.suggested_message || `depai: update ${project.name}`)}"></div>
    <label class="row" style="font-size:14px"><input type="checkbox" name="remember"> Allow DEPAI to push to this repository automatically after future agent runs (only if Auto Push is enabled)</label>
    <div class="row" style="justify-content:flex-end"><button class="btn" data-close>Cancel</button><button class="btn primary" data-push>${icon('upload')}Confirm push</button></div></div>`;
  $('[data-close]', m.body).addEventListener('click', m.close);
  $('[data-push]', m.body).addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true; b.innerHTML = '<span class="spinner"></span>Pushing…';
    const v = (n) => $(`[name=${n}]`, m.body);
    try {
      const r = await api(`/projects/${project.id}/github/push`, { body: { message: v('msg').value, branch: v('branch').value || undefined, create_branch_from: v('from').value || undefined, confirm: true, remember_authorization: v('remember').checked } });
      m.close(); toast(`Pushed ${r.files_changed} files to ${project.github_full_name}@${r.branch}`, 'ok'); if (r.html_url) window.open(r.html_url, '_blank', 'noopener');
    } catch (er) { toastErr(er); b.disabled = false; b.innerHTML = `${icon('upload')}Confirm push`; }
  });
}
export async function linkRepoDialog(project, onDone) {
  const m = modal({ title: 'Connect a GitHub repository', body: `<div class="col" style="gap:12px"><p class="muted">Choose the repository this project pushes to. DEPAI never pushes to a repository you did not select.</p>
    <div class="field"><label>Repository (owner/name or URL)</label><input class="input" name="repo" placeholder="octocat/hello-world" list="repoList"><datalist id="repoList"></datalist></div>
    <div class="field"><label>Branch</label><input class="input" name="branch" value="main"></div><p class="hint" data-st></p></div>`,
    foot: `<a class="btn ghost" href="#/github" data-close>GitHub settings</a><button class="btn primary" data-link>Link repository</button>` });
  api('/github/repos').then((r) => { $('#repoList').innerHTML = (r.repos || []).map((x) => `<option value="${esc(x.full_name)}">`).join(''); }).catch((e) => { $('[data-st]', m.body).textContent = e.message; });
  $('[data-link]', m.el).addEventListener('click', async () => {
    try { const r = await api(`/projects/${project.id}/github/link`, { body: { repo: $('[name=repo]', m.body).value.trim(), branch: $('[name=branch]', m.body).value.trim() || 'main' } });
      toast('Repository linked', 'ok'); m.close(); Object.assign(project, { github_full_name: r.full_name, github_branch: r.branch }); onDone?.(project); }
    catch (e) { $('[data-st]', m.body).textContent = e.message; }
  });
}

export const RUN_BADGE = { running: 'blue', queued: 'blue', paused: 'warn', completed: 'ok', failed: 'err', cancelled: '' };
export const runBadge = (s) => `<span class="badge ${RUN_BADGE[s] ?? ''}">${esc(s)}</span>`;

export const EV_ICON = { thinking: 'brain', planning: 'list', reading_files: 'eye', creating_files: 'file', editing_files: 'edit', running_terminal: 'terminal', installing: 'package', installing_dependencies: 'package', testing: 'check',
  debugging: 'wrench', building: 'box', packaging_zip: 'zip', commit_ready: 'branch', pushing_github: 'github', pushed: 'github', completed: 'checkCircle', failed: 'alert', paused: 'stop', cancelled: 'x',
  tool_error: 'alert', assistant_message: 'chat', model_switched: 'route', info: 'info', approval_required: 'lock', approval_rejected: 'x', push_failed: 'alert', route: 'route' };
export const EV_LABEL = { thinking: 'Thinking', planning: 'Planning', reading_files: 'Reading files', creating_files: 'Creating files', editing_files: 'Editing files', running_terminal: 'Running terminal',
  installing: 'Installing packages', installing_dependencies: 'Installing dependencies', testing: 'Testing', debugging: 'Debugging', building: 'Building project', packaging_zip: 'Packaging ZIP', commit_ready: 'Commit ready', pushing_github: 'Pushing to GitHub',
  pushed: 'Pushed', completed: 'Completed', failed: 'Failed', paused: 'Paused', cancelled: 'Cancelled', tool_error: 'Tool error', approval_required: 'Approval required', model_switched: 'Model switched', info: 'Info' };
