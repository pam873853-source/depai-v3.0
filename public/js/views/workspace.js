import { api, stream, icon, esc, $, $$, h, toast, toastErr, confirmDialog, promptDialog, timeAgo, fmtBytes } from '../core.js';
import { setTopRight, setTitle, go } from '../app.js';
import { menu, upload, pickFiles, downloadZip, previewExport, pushDialog, linkRepoDialog, runBadge } from './shared.js';

const LANG = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', json: 'json', html: 'html', htm: 'html', css: 'css', scss: 'scss', less: 'less',
  md: 'markdown', py: 'python', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', php: 'php', rb: 'ruby', c: 'c', h: 'c', cpp: 'cpp', cs: 'csharp', swift: 'swift', sql: 'sql', sh: 'shell', bash: 'shell',
  yml: 'yaml', yaml: 'yaml', xml: 'xml', toml: 'ini', ini: 'ini', dockerfile: 'dockerfile', vue: 'html', svelte: 'html' };
const langOf = (p) => { const n = p.split('/').pop().toLowerCase(); if (n === 'dockerfile') return 'dockerfile'; return LANG[n.split('.').pop()] || 'plaintext'; };

let monacoP = null;
function loadMonaco() {
  if (monacoP) return monacoP;
  monacoP = new Promise((resolve, reject) => {
    const base = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.0/min';
    const s = document.createElement('script'); s.src = `${base}/vs/loader.js`;
    s.onload = () => {
      window.MonacoEnvironment = { getWorkerUrl: () => URL.createObjectURL(new Blob([`self.MonacoEnvironment={baseUrl:'${base}/'};importScripts('${base}/vs/base/worker/workerMain.js');`], { type: 'text/javascript' })) };
      window.require.config({ paths: { vs: `${base}/vs` } });
      window.require(['vs/editor/editor.main'], () => {
        const m = window.monaco;
        m.editor.defineTheme('depai', { base: 'vs-dark', inherit: true, rules: [], colors: { 'editor.background': '#090909', 'editor.lineHighlightBackground': '#121212', 'editorLineNumber.foreground': '#4a4a4a', 'editorGutter.background': '#090909' } });
        m.editor.defineTheme('depai-light', { base: 'vs', inherit: true, rules: [], colors: { 'editor.background': '#FFFFFF', 'editor.lineHighlightBackground': '#F4F4F4', 'editorLineNumber.foreground': '#A0A0A0', 'editorGutter.background': '#FFFFFF' } });
        if (!window.__depaiMonacoTheme) { window.__depaiMonacoTheme = true; window.DepaiTheme?.onChange((t) => m.editor.setTheme(t === 'light' ? 'depai-light' : 'depai')); }
        resolve(m);
      }, reject);
    };
    s.onerror = () => reject(new Error('Monaco failed to load')); document.head.append(s);
    setTimeout(() => reject(new Error('Monaco load timeout')), 20000);
  });
  monacoP.catch(() => { monacoP = null; });
  return monacoP;
}

export async function render(root, ctx) {
  const id = ctx.route === 'workspace' ? ctx.args[0] : null;
  if (!id) return renderPicker(root, ctx);
  const initialTab = ctx.query.get('tab') || (ctx.route === 'terminal' ? 'terminal' : 'terminal');
  let project; let sandbox;
  try { ({ project, sandbox } = await api(`/projects/${id}`)); } catch (e) { root.innerHTML = `<div class="page"><div class="empty">${icon('alert', 'lg')}<h3>${esc(e.message)}</h3><a class="btn" href="#/projects">All projects</a></div></div>`; return; }
  localStorage.setItem('depai_last_project', id);
  setTitle(project.name);
  const W = { files: [], open: new Set(['']), tabs: [], active: null, editor: null, monaco: null, models: new Map(), selected: null, bottom: initialTab, termAbort: null, disposed: false };

  root.innerHTML = `<div class="page full"><div class="ide" id="ide">
    <aside class="ide-tree" id="treePane"><div class="th"><b class="truncate grow" style="font-size:13px">${esc(project.name)}</b>
      <button class="btn ghost icon-btn sm" data-t="newfile" title="New file" aria-label="New file">${icon('file', 'sm')}</button>
      <button class="btn ghost icon-btn sm" data-t="newfolder" title="New folder" aria-label="New folder">${icon('folder', 'sm')}</button>
      <button class="btn ghost icon-btn sm" data-t="upload" title="Upload files" aria-label="Upload">${icon('upload', 'sm')}</button>
      <button class="btn ghost icon-btn sm" data-t="refresh" title="Refresh" aria-label="Refresh">${icon('refresh', 'sm')}</button></div>
      <div class="tree" id="tree" role="tree"></div></aside>
    <section class="ide-editor"><div class="ed-tabs" id="edTabs"></div><div class="ed-host" id="edHost"></div></section>
    <section class="ide-bottom" id="bottom"><div class="tabs">
      <button class="tab" data-b="terminal">${icon('terminal', 'sm')} Terminal</button><button class="tab" data-b="builds">Build logs</button><button class="tab" data-b="history">History</button><button class="tab" data-b="versions">Versions</button>
      <span class="grow"></span><button class="btn ghost icon-btn sm" id="bMin" aria-label="Toggle panel">${icon('chevronDown', 'sm')}</button></div><div class="bb" id="bb"></div></section>
    <aside class="ide-side" id="side"></aside></div></div>`;

  setTopRight(`<button class="btn sm ghost" id="sideBtn">${icon('bot', 'sm')}<span class="hide-sm">Agent</span></button>
    <button class="btn sm" id="moreBtn">${icon('more', 'sm')}Project</button>`);
  $('#moreBtn').addEventListener('click', (e) => menu(e.currentTarget, [
    { label: 'Download ZIP', icon: 'download', run: () => downloadZip(id, project.slug) }, { label: 'Preview ZIP contents', icon: 'eye', run: () => previewExport(id) },
    { label: 'Import ZIP into project', icon: 'zip', run: importZip }, '-',
    project.github_full_name ? { label: `Push to ${project.github_full_name}`, icon: 'github', run: () => pushDialog(project) } : { label: 'Connect GitHub repository', icon: 'github', run: () => linkRepoDialog(project) },
    { label: 'Ask agent about this project', icon: 'bot', run: () => go(`chat/new?project=${id}`) },
  ], { align: 'right' }));
  $('#sideBtn').addEventListener('click', () => { const ide = $('#ide'); if (innerWidth <= 1200) ide.classList.toggle('show-side'); else ide.classList.toggle('no-side'); });

  /* ---------------- tree ---------------- */
  async function loadTree() { try { W.files = (await api(`/projects/${id}/files`)).files; drawTree(); } catch (e) { toastErr(e); } }
  function drawTree() {
    const kids = new Map(); kids.set('', []);
    for (const f of W.files) { const parts = f.path.split('/'); for (let i = 1; i < parts.length; i++) { const d = parts.slice(0, i).join('/'); if (!kids.has(d)) { kids.set(d, []); const par = parts.slice(0, i - 1).join('/'); if (!kids.get(par)) kids.set(par, []); if (!kids.get(par).some((x) => x.path === d)) kids.get(par).push({ path: d, is_directory: true }); } }
      const par = parts.slice(0, -1).join('/'); if (!kids.has(par)) kids.set(par, []); if (!kids.get(par).some((x) => x.path === f.path)) kids.get(par).push(f); if (f.is_directory && !kids.has(f.path)) kids.set(f.path, []); }
    const sort = (a, b) => (b.is_directory - a.is_directory) || a.path.localeCompare(b.path);
    const rows = []; const walk = (dir, depth) => { for (const n of (kids.get(dir) || []).sort(sort)) { const name = n.path.split('/').pop(); const open = W.open.has(n.path);
      rows.push(`<div class="tn ${n.is_directory && open ? 'open' : ''} ${W.selected === n.path ? 'sel' : ''}" role="treeitem" tabindex="0" data-p="${esc(n.path)}" data-d="${n.is_directory ? 1 : 0}" style="padding-left:${6 + depth * 14}px">
        <span class="tw">${n.is_directory ? icon('chevronRight') : ''}</span>${icon(n.is_directory ? (open ? 'folderOpen' : 'folder') : 'file')}<span class="truncate">${esc(name)}</span>${!n.is_directory && n.size_bytes != null ? `<span class="hint" style="margin-left:auto;font-size:11px">${fmtBytes(n.size_bytes)}</span>` : ''}</div>`);
      if (n.is_directory && open) walk(n.path, depth + 1); } };
    walk('', 0);
    $('#tree').innerHTML = rows.join('') || `<div class="empty" style="padding:20px 8px"><p>Empty project. Create a file, upload files, import a ZIP, or ask the agent to build something.</p><button class="btn sm" data-t="newfile">${icon('plus', 'sm')}New file</button></div>`;
  }
  $('#tree').addEventListener('click', (e) => { const n = e.target.closest('.tn'); if (!n) return; W.selected = n.dataset.p; if (n.dataset.d === '1') { W.open.has(n.dataset.p) ? W.open.delete(n.dataset.p) : W.open.add(n.dataset.p); drawTree(); } else openFile(n.dataset.p); });
  $('#tree').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.closest('.tn')?.click(); });
  $('#tree').addEventListener('contextmenu', (e) => { const n = e.target.closest('.tn'); if (!n) return; e.preventDefault(); nodeMenu(n, n.dataset.p, n.dataset.d === '1'); });
  let lp; $('#tree').addEventListener('touchstart', (e) => { const n = e.target.closest('.tn'); if (!n) return; lp = setTimeout(() => nodeMenu(n, n.dataset.p, n.dataset.d === '1'), 550); }, { passive: true });
  $('#tree').addEventListener('touchend', () => clearTimeout(lp));
  function nodeMenu(anchor, p, dir) {
    menu(anchor, [
      ...(dir ? [{ label: 'New file here', icon: 'file', run: () => newFile(p + '/') }, { label: 'New folder here', icon: 'folder', run: () => newFolder(p + '/') }] : [{ label: 'Open', icon: 'edit', run: () => openFile(p) }, { label: 'Download file', icon: 'download', run: () => downloadRaw(p) }]),
      { label: 'Rename / move', icon: 'edit', run: () => renamePath(p) }, '-', { label: 'Delete', icon: 'trash', run: () => deletePath(p) },
    ]);
  }
  $('#treePane').addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (!b) return; const t = b.dataset.t;
    const dir = W.selected ? (W.files.find((f) => f.path === W.selected)?.is_directory ? W.selected + '/' : W.selected.split('/').slice(0, -1).join('/') + (W.selected.includes('/') ? '/' : '')) : '';
    if (t === 'newfile') newFile(dir); if (t === 'newfolder') newFolder(dir); if (t === 'upload') uploadFiles(dir); if (t === 'refresh') loadTree(); });
  async function newFile(prefix = '') { const p = await promptDialog('New file', { label: 'Path (relative to project root)', value: prefix, placeholder: 'src/index.js', confirm: 'Create' }); if (!p) return;
    try { await api(`/projects/${id}/file`, { method: 'PUT', body: { path: p, content: '' } }); await loadTree(); openFile(p.replace(/^\/+/, '')); } catch (e) { toastErr(e); } }
  async function newFolder(prefix = '') { const p = await promptDialog('New folder', { label: 'Folder path', value: prefix, confirm: 'Create' }); if (!p) return;
    try { await api(`/projects/${id}/folder`, { body: { path: p } }); W.open.add(p.replace(/\/+$/, '')); await loadTree(); } catch (e) { toastErr(e); } }
  async function renamePath(p) { const to = await promptDialog('Rename / move', { label: 'New path', value: p, confirm: 'Move' }); if (!to || to === p) return;
    try { await api(`/projects/${id}/move`, { body: { from: p, to } }); W.tabs = W.tabs.map((t) => t.path === p ? { ...t, path: to } : t); if (W.active === p) W.active = to; await loadTree(); drawTabs(); } catch (e) { toastErr(e); } }
  async function deletePath(p) { if (!(await confirmDialog('Delete', `Delete "${p}"? A version snapshot is recorded.`, { confirm: 'Delete', danger: true }))) return;
    try { await api(`/projects/${id}/file?path=${encodeURIComponent(p)}`, { method: 'DELETE' }); closeTab(p, true); await loadTree(); toast('Deleted', 'ok'); } catch (e) { toastErr(e); } }
  async function downloadRaw(p) { try { const res = await api(`/projects/${id}/raw?path=${encodeURIComponent(p)}`, { raw: true }); const b = await res.blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = p.split('/').pop(); a.click(); } catch (e) { toastErr(e); } }
  async function uploadFiles(dir = '') { const files = await pickFiles({ multiple: true }); if (!files.length) return; const fd = new FormData(); files.forEach((f) => fd.append('files', f, f.name)); fd.append('dir', dir.replace(/\/$/, ''));
    try { const r = await upload(`/projects/${id}/upload`, fd); const sk = r.files.filter((f) => f.skipped); toast(`Uploaded ${r.files.length - sk.length} file(s)${sk.length ? `, ${sk.length} blocked` : ''}`, sk.length ? 'info' : 'ok'); await loadTree(); } catch (e) { toastErr(e); } }
  async function importZip() { const [f] = await pickFiles({ accept: '.zip' }); if (!f) return;
    const replace = await confirmDialog('Import ZIP', 'Replace existing project files with the ZIP contents? Choose Cancel to merge instead.', { confirm: 'Replace' });
    const fd = new FormData(); fd.append('file', f); fd.append('replace', String(replace));
    try { const r = await upload(`/projects/${id}/import-zip`, fd); toast(`Extracted ${r.extracted} files${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}. Nothing was executed.`, 'ok', 6000); await loadTree(); } catch (e) { toastErr(e); } }

  /* ---------------- editor ---------------- */
  const host = $('#edHost');
  function showEmptyEditor() { host.innerHTML = `<div class="empty" style="height:100%"><span style="color:var(--dim)">${icon('code', 'lg')}</span><p>Select a file to edit. <span class="kbd">Ctrl</span>+<span class="kbd">S</span> saves.</p></div>`; }
  async function ensureEditor() {
    if (W.editor) return W.editor;
    try {
      W.monaco = await loadMonaco(); if (W.disposed) return null;
      host.innerHTML = '';
      W.editor = W.monaco.editor.create(host, { theme: window.DepaiTheme?.resolved() === 'light' ? 'depai-light' : 'depai', automaticLayout: true, fontSize: 13, minimap: { enabled: innerWidth > 1100 }, fontFamily: "'JetBrains Mono', ui-monospace, Menlo, monospace", scrollBeyondLastLine: false, tabSize: 2, smoothScrolling: true });
      W.editor.addCommand(W.monaco.KeyMod.CtrlCmd | W.monaco.KeyCode.KeyS, () => save());
    } catch (e) {
      // Fallback editor (plain textarea) if the CDN is unreachable.
      host.innerHTML = '<textarea class="ed-fallback" spellcheck="false" aria-label="Code editor"></textarea>';
      const ta = $('textarea', host); W.editor = { fallback: ta };
      ta.addEventListener('keydown', (ev) => { if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') { ev.preventDefault(); save(); } if (ev.key === 'Tab') { ev.preventDefault(); const s = ta.selectionStart; ta.setRangeText('  ', s, ta.selectionEnd, 'end'); markDirty(); } });
      ta.addEventListener('input', markDirty);
      toast('Advanced editor unavailable — using basic editor', 'info');
    }
    return W.editor;
  }
  function markDirty() { const t = W.tabs.find((x) => x.path === W.active); if (t && !t.dirty) { t.dirty = true; drawTabs(); } }
  async function openFile(p) {
    W.selected = p; drawTree();
    let t = W.tabs.find((x) => x.path === p);
    if (!t) {
      try { const { file } = await api(`/projects/${id}/file?path=${encodeURIComponent(p)}`);
        if (file.encoding === 'base64') { toast('Binary file — use Download instead of editing', 'info'); return downloadRaw(p); }
        t = { path: p, content: file.content, dirty: false }; W.tabs.push(t);
      } catch (e) { return toastErr(e); }
    }
    W.active = p; drawTabs();
    const ed = await ensureEditor(); if (!ed) return;
    if (ed.fallback) { ed.fallback.value = t.content; ed.fallback.focus(); return; }
    let model = W.models.get(p);
    if (!model) { model = W.monaco.editor.createModel(t.content, langOf(p)); model.onDidChangeContent(() => { const tt = W.tabs.find((x) => x.path === p); if (tt && !tt.dirty) { tt.dirty = true; drawTabs(); } }); W.models.set(p, model); }
    ed.setModel(model); ed.focus();
  }
  function drawTabs() {
    $('#edTabs').innerHTML = W.tabs.map((t) => `<div class="ed-tab ${t.path === W.active ? 'active' : ''}" data-p="${esc(t.path)}" title="${esc(t.path)}">${icon('file', 'sm')}<span>${esc(t.path.split('/').pop())}</span>${t.dirty ? '<span class="dirty" title="Unsaved"></span>' : ''}<button class="btn ghost icon-btn sm" data-x="${esc(t.path)}" aria-label="Close">${icon('x', 'sm')}</button></div>`).join('')
      + (W.active ? `<span class="grow"></span><button class="btn ghost sm" id="saveBtn" style="margin-right:6px">${icon('save', 'sm')}Save</button>` : '');
    $('#saveBtn')?.addEventListener('click', save);
    if (!W.tabs.length) showEmptyEditor();
  }
  $('#edTabs').addEventListener('click', (e) => { const x = e.target.closest('[data-x]'); if (x) { e.stopPropagation(); closeTab(x.dataset.x); return; } const t = e.target.closest('.ed-tab'); if (t) openFile(t.dataset.p); });
  async function closeTab(p, force) {
    const t = W.tabs.find((x) => x.path === p); if (!t) return;
    if (t.dirty && !force && !(await confirmDialog('Unsaved changes', `Close ${p} without saving?`, { confirm: 'Discard', danger: true }))) return;
    W.tabs = W.tabs.filter((x) => x !== t); W.models.get(p)?.dispose(); W.models.delete(p);
    if (W.active === p) { W.active = null; const n = W.tabs[W.tabs.length - 1]; if (n) openFile(n.path); else { W.editor?.dispose?.(); W.editor = null; } }
    drawTabs();
  }
  async function save() {
    const t = W.tabs.find((x) => x.path === W.active); if (!t) return;
    const content = W.editor?.fallback ? W.editor.fallback.value : W.models.get(t.path)?.getValue() ?? t.content;
    try { const r = await api(`/projects/${id}/file`, { method: 'PUT', body: { path: t.path, content } }); t.content = content; t.dirty = false; drawTabs(); toast(r.result.action === 'unchanged' ? 'No changes' : `Saved ${t.path}`, 'ok', 1800); loadTree(); }
    catch (e) { toastErr(e); }
  }
  const beforeUnload = (e) => { if (W.tabs.some((t) => t.dirty)) { e.preventDefault(); e.returnValue = ''; } };
  addEventListener('beforeunload', beforeUnload);

  /* ---------------- bottom panel ---------------- */
  const bb = $('#bb'); const termLines = [];
  function setBottom(tab) {
    W.bottom = tab; $$('#bottom [data-b]').forEach((b) => b.classList.toggle('active', b.dataset.b === tab)); $('#bottom').classList.remove('min');
    if (tab === 'terminal') drawTerminal(); else loadBottom(tab);
  }
  $('#bottom').addEventListener('click', (e) => { const b = e.target.closest('[data-b]'); if (b) setBottom(b.dataset.b); });
  $('#bMin').addEventListener('click', () => $('#bottom').classList.toggle('min'));
  function drawTerminal() {
    bb.innerHTML = `<div style="display:flex;flex-direction:column;height:100%"><div class="xterm grow" id="xterm" style="overflow:auto;flex:1">${sandbox.configured ? `<span class="d">Sandbox: ${esc(sandbox.provider)} · commands run in an isolated workspace synced with project files.</span>\n` : `<span class="err">No execution sandbox configured. Set SANDBOX_PROVIDER=e2b and SANDBOX_API_KEY on the server to enable the terminal.</span>\n`}${termLines.join('')}</div>
      <form class="term-input" id="termForm"><span class="cmd">$</span><input id="termIn" autocomplete="off" spellcheck="false" placeholder="${sandbox.configured ? 'npm install · npm test · ls -la' : 'Terminal disabled'}" ${sandbox.configured ? '' : 'disabled'} aria-label="Terminal command">
      <button class="btn ghost sm" type="button" id="termStop" ${W.termAbort ? '' : 'hidden'}>${icon('stop', 'sm')}Stop</button></form></div>`;
    const x = $('#xterm'); x.scrollTop = x.scrollHeight;
    const hist = JSON.parse(sessionStorage.getItem('depai_term_hist') || '[]'); let hi = hist.length;
    $('#termIn').addEventListener('keydown', (e) => { if (e.key === 'ArrowUp' && hi > 0) { e.preventDefault(); e.target.value = hist[--hi]; } if (e.key === 'ArrowDown') { e.preventDefault(); hi = Math.min(hist.length, hi + 1); e.target.value = hist[hi] || ''; } });
    $('#termForm').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#termIn').value.trim(); if (!v || W.termAbort) return; hist.push(v); sessionStorage.setItem('depai_term_hist', JSON.stringify(hist.slice(-100))); $('#termIn').value = ''; runCmd(v); });
    $('#termStop').addEventListener('click', () => W.termAbort?.abort());
    if (sandbox.configured) $('#termIn').focus({ preventScroll: true });
  }
  const term = (html) => { termLines.push(html); if (termLines.length > 3000) termLines.splice(0, 500); const x = $('#xterm'); if (x && W.bottom === 'terminal') { x.insertAdjacentHTML('beforeend', html); x.scrollTop = x.scrollHeight; } };
  async function runCmd(cmd) {
    if (cmd === 'clear') { termLines.length = 0; drawTerminal(); return; }
    term(`<span class="cmd">$ ${esc(cmd)}</span>\n`);
    const ac = new AbortController(); W.termAbort = ac; $('#termStop')?.removeAttribute('hidden');
    try {
      await stream(`/projects/${id}/terminal`, { body: { command: cmd }, signal: ac.signal, onEvent: (t, d) => {
        if (t === 'status') term(`<span class="d">${esc(d.message)}</span>\n`);
        if (t === 'output') term(d.stream === 'stderr' ? `<span class="err">${esc(d.chunk)}</span>` : esc(d.chunk));
        if (t === 'exit') { term(`<span class="${d.exit_code === 0 ? 'ok' : 'err'}">[exit ${d.exit_code}${d.timed_out ? ', timed out' : ''} · ${(d.duration_ms / 1000).toFixed(1)}s${d.changed?.length ? ` · ${d.changed.length} file(s) synced` : ''}${d.deleted?.length ? ` · ${d.deleted.length} removed` : ''}]</span>\n`); if (d.changed?.length || d.deleted?.length) loadTree(); }
        if (t === 'error') term(`<span class="err">${esc(d.message)}</span>\n`);
      } });
    } catch (e) { term(`<span class="err">${esc(e.name === 'AbortError' ? 'Stopped (output detached; the sandbox command may finish in the background)' : e.message)}</span>\n`); }
    W.termAbort = null; $('#termStop')?.setAttribute('hidden', '');
  }
  async function loadBottom(tab) {
    bb.innerHTML = '<div class="row muted" style="padding:12px"><span class="spinner"></span>Loading…</div>';
    try {
      if (tab === 'builds') { const { builds } = await api(`/projects/${id}/builds`);
        bb.innerHTML = builds.length ? builds.map((b) => `<details class="li" style="display:block;padding:8px 12px"><summary class="row" style="cursor:pointer"><span class="badge ${b.status === 'success' ? 'ok' : b.status === 'failed' ? 'err' : ''}">${esc(b.status)}</span><b style="font-size:13px">${esc(b.kind)}</b><span class="mono truncate hint">${esc(b.command || '')}</span><span class="grow"></span><span class="hint">${timeAgo(b.created_at)}</span></summary><pre class="tree-pre" style="margin-top:8px">${esc(b.output || '')}</pre></details>`).join('') : '<p class="hint" style="padding:12px">No builds or tests have run for this project yet.</p>'; }
      if (tab === 'history') { const { logs } = await api(`/projects/${id}/terminal/history`);
        bb.innerHTML = logs.length ? logs.map((l) => `<details class="li" style="display:block;padding:8px 12px"><summary class="row" style="cursor:pointer"><span class="badge ${l.exit_code === 0 ? 'ok' : 'err'}">exit ${l.exit_code ?? '—'}</span><span class="mono truncate" style="font-size:12.5px">$ ${esc(l.command)}</span><span class="grow"></span><span class="hint">${esc(l.initiated_by)} · ${timeAgo(l.created_at)}</span></summary><pre class="tree-pre" style="margin-top:8px">${esc((l.stdout || '') + (l.stderr ? '\n' + l.stderr : ''))}</pre></details>`).join('') : '<p class="hint" style="padding:12px">No terminal commands yet.</p>'; }
      if (tab === 'versions') { const { versions } = await api(`/projects/${id}/versions`);
        bb.innerHTML = versions.length ? `<div class="list" style="padding:0 12px">${versions.map((v) => `<div class="li"><span class="badge">v${v.version_number}</span><span class="grow truncate" style="font-size:13px">${esc(v.summary)}</span><span class="hint">${esc(v.source)} · ${(v.changes || []).length} change(s) · ${timeAgo(v.created_at)}</span></div>`).join('')}</div>` : '<p class="hint" style="padding:12px">No versions yet.</p>'; }
    } catch (e) { bb.innerHTML = `<p class="hint" style="padding:12px">${esc(e.message)}</p>`; }
  }

  /* ---------------- side: agent + tasks + runs ---------------- */
  async function drawSide() {
    const side = $('#side');
    side.innerHTML = `<div class="act-head"><b>AI Agent</b><span class="grow"></span><button class="btn ghost icon-btn sm" data-close-side aria-label="Close">${icon('x')}</button></div>
      <div class="act-body"><form id="askForm" class="col" style="gap:8px"><textarea class="textarea" id="ask" rows="4" placeholder="Describe a change, e.g. “Add input validation to the signup route and write tests”"></textarea>
        <div class="row"><button class="btn primary sm grow" type="submit">${icon('bot', 'sm')}Run agent on this project</button></div><p class="hint">Opens a chat with this project as context and starts an agent run.</p></form>
        <div class="col" style="gap:8px"><b style="font-size:13px">Project</b>
          <div class="hint">${esc(project.language || 'No language detected')}${project.framework ? ` · ${esc(project.framework)}` : ''} · ${project.total_files} files · ${fmtBytes(project.total_bytes)}</div>
          <div class="hint">${project.github_full_name ? `${icon('github', 'sm')} ${esc(project.github_full_name)}@${esc(project.github_branch || 'main')}` : 'No GitHub repository linked'}</div></div>
        <div class="col" style="gap:8px" id="sideTasks"><b style="font-size:13px">Task progress</b><div class="skeleton" style="height:40px"></div></div>
        <div class="col" style="gap:8px" id="sideRuns"><b style="font-size:13px">Recent agent runs</b><div class="skeleton" style="height:60px"></div></div></div>`;
    side.querySelector('[data-close-side]').addEventListener('click', () => document.getElementById('ide').classList.remove('show-side'));
    $('#askForm').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#ask').value.trim(); if (!v) return; go(`agent?project=${id}&prompt=${encodeURIComponent(v)}`); });
    try { const [{ tasks }, { runs }] = await Promise.all([api(`/projects/${id}/tasks`), api(`/projects/${id}/runs`)]);
      const done = tasks.filter((t) => t.status === 'done').length;
      $('#sideTasks').innerHTML = `<b style="font-size:13px">Task progress${tasks.length ? ` · ${done}/${tasks.length}` : ''}</b>` + (tasks.length ? `<div class="progress"><i style="width:${(done / tasks.length) * 100}%"></i></div><div class="plan-list">${tasks.slice(0, 20).map((t) => `<div class="plan-item ${t.status}">${icon(t.status === 'done' ? 'checkCircle' : t.status === 'in_progress' ? 'play' : 'list', 'sm')}<span>${esc(t.title)}</span></div>`).join('')}</div>` : '<p class="hint">No tasks yet.</p>');
      $('#sideRuns').innerHTML = '<b style="font-size:13px">Recent agent runs</b>' + (runs.length ? runs.slice(0, 8).map((r) => `<div class="li" style="padding:8px 0">${runBadge(r.status)}<span class="grow truncate" style="font-size:13px" title="${esc(r.prompt)}">${esc(r.prompt)}</span><span class="hint">${timeAgo(r.created_at)}</span></div>${r.error ? `<p class="hint" style="color:var(--err)">${esc(r.error.slice(0, 200))}</p>` : ''}`).join('') : '<p class="hint">No runs yet.</p>');
    } catch (e) { $('#sideTasks').innerHTML = `<p class="hint">${esc(e.message)}</p>`; }
  }

  showEmptyEditor(); await loadTree(); setBottom(initialTab === 'files' || initialTab === 'editor' ? 'terminal' : initialTab); drawSide();
  if (ctx.query.get('file')) openFile(ctx.query.get('file'));
  else if (ctx.query.get('tab') === 'editor') { const first = W.files.find((f) => !f.is_directory && /readme|index|main|app/i.test(f.path)) || W.files.find((f) => !f.is_directory); if (first) openFile(first.path); }
  return () => { W.disposed = true; W.termAbort?.abort(); removeEventListener('beforeunload', beforeUnload); W.models.forEach((m) => m.dispose()); W.editor?.dispose?.(); };
}

async function renderPicker(root, ctx) {
  const tab = { coding: 'editor', files: 'files', terminal: 'terminal', editor: 'editor' }[ctx.route] || 'editor';
  const desc = { coding: 'Pick a project to open the AI coding workspace: file explorer, editor, terminal and agent side panel.', files: 'Browse, create, rename, upload and delete project files.', terminal: 'Run commands in an isolated sandbox synced with your project files.', editor: 'Edit project files with syntax highlighting.' }[ctx.route];
  root.innerHTML = `<div class="page"><div class="page-head"><div><h2>${esc(ctx.title)}</h2><p>${desc}</p></div><a class="btn primary" href="#/builder">${icon('plus')}New project</a></div><div id="pl" class="grid3"><div class="skeleton" style="height:120px"></div><div class="skeleton" style="height:120px"></div><div class="skeleton" style="height:120px"></div></div></div>`;
  try {
    const { projects } = await api('/projects'); const last = localStorage.getItem('depai_last_project');
    projects.sort((a, b) => (b.id === last) - (a.id === last));
    $('#pl').innerHTML = projects.length ? projects.map((p) => `<a class="card" href="#/workspace/${p.id}?tab=${tab}" style="display:flex;flex-direction:column;gap:8px;transition:border-color var(--t)">
      <div class="row">${icon('folder')}<b class="truncate grow">${esc(p.name)}</b>${p.id === last ? '<span class="badge blue">last opened</span>' : ''}</div>
      <p class="hint">${esc(p.language || 'empty')}${p.framework ? ` · ${esc(p.framework)}` : ''} · ${p.total_files} files · ${timeAgo(p.last_activity_at)}</p>
      ${p.last_run_status ? `<div>${runBadge(p.last_run_status)}</div>` : ''}</a>`).join('')
      : `<div class="empty" style="grid-column:1/-1">${icon('folder', 'lg')}<h3>No projects yet</h3><p>Create one with the Project Builder, upload a ZIP, or ask the AI Agent to build something.</p><div class="row"><a class="btn primary" href="#/builder">Project Builder</a><a class="btn" href="#/zip">Upload ZIP</a></div></div>`;
  } catch (e) { $('#pl').innerHTML = `<p class="hint">${esc(e.message)}</p>`; }
}
