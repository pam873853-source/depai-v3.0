import { api, stream, icon, esc, $, $$, h, toast, toastErr, renderMarkdown, copyText, confirmDialog, promptDialog, timeAgo, fmtBytes } from '../core.js';
import { state, setTitle, setTopRight, go } from '../app.js';
import { MODES, menu, modelPicker, upload, pickFiles, pickProject, downloadZip, previewExport, pushDialog, linkRepoDialog, EV_ICON, EV_LABEL, runBadge } from './shared.js';

const SUGGEST = [
  'Buatkan REST API Node.js + Express dengan autentikasi JWT, lengkap dengan test.',
  'Build a responsive landing page with HTML, CSS and vanilla JS.',
  'Jelaskan perbedaan SSE dan WebSocket, kapan sebaiknya dipakai?',
  'Plan the architecture for a multi-tenant SaaS with PostgreSQL.',
];

export async function render(root, ctx) {
  const S = {
    convId: ctx.route === 'chat' && ctx.args[0] && ctx.args[0] !== 'new' ? ctx.args[0] : null,
    conv: null, project: null, messages: [], mode: ctx.route === 'agent' ? 'agent' : (state.settings.default_mode || 'auto'),
    model: null, engine: state.settings.default_engine || 'depai', attachments: [], busy: false, abort: null,
    run: null, events: [], plan: [], termBuf: '', projectId: ctx.query.get('project') || null,
  };
  let disposed = false;

  root.innerHTML = `<div class="page full"><div class="chat" id="chat">
    <section class="chat-main">
      <div class="chat-bar">
        <button class="btn sm" id="projBtn">${icon('folder', 'sm')}<span class="truncate" style="max-width:180px">No project</span></button>
        <span class="grow"></span>
        <button class="btn ghost sm" id="panelBtn">${icon('list', 'sm')}Activity</button>
      </div>
      <div class="msgs" id="msgs"><div class="msgs-in" id="msgsIn"></div></div>
      <div class="composer-wrap"><div class="composer" id="composer">
        <div class="chips" id="chips"></div>
        <textarea id="input" rows="1" placeholder="Ask anything, or describe what to build…" title="Enter to send · Shift+Enter for newline" aria-label="Message"></textarea>
        <div class="row wrap" style="gap:6px">
          <button class="btn ghost icon-btn sm" id="attachBtn" aria-label="Attach">${icon('paperclip')}</button>
          <button class="btn ghost sm" id="modelBtn">${icon('cpu', 'sm')}<span class="truncate" style="max-width:170px">Auto</span>${icon('chevronDown', 'sm')}</button>
          <button class="btn ghost sm" id="modeBtn">${icon('sliders', 'sm')}<span>Auto</span>${icon('chevronDown', 'sm')}</button>
          <button class="btn ghost sm" id="engineBtn" title="Agent engine">${icon('bolt', 'sm')}<span></span></button>
          <span class="grow"></span>
          <button class="btn primary icon-btn" id="sendBtn" aria-label="Send">${icon('send')}</button>
        </div>
      </div><p class="hint" style="text-align:center;margin-top:8px">AI output can be wrong. Review code before deploying. Deletions and GitHub pushes always ask for your approval.</p></div>
    </section>
    <aside class="activity" id="activity">
      <div class="act-head"><b>Agent activity</b><span class="grow"></span><button class="btn ghost icon-btn sm" id="actClose" aria-label="Close">${icon('x')}</button></div>
      <div class="act-body" id="actBody"></div>
    </aside></div></div>`;

  const chatEl = $('#chat'); const msgsIn = $('#msgsIn'); const msgsEl = $('#msgs'); const input = $('#input'); const actBody = $('#actBody');

  /* ---------- toolbar ---------- */
  const modeLabel = () => MODES.find((m) => m[0] === S.mode)?.[1] || 'Auto';
  function drawBar() {
    $('#modelBtn span').textContent = S.model ? S.model.display_name : 'Auto';
    $('#modeBtn span').textContent = modeLabel();
    $('#engineBtn span').textContent = S.engine === 'opencode' ? 'OpenCode' : 'DEPAI engine';
    $('#projBtn span').textContent = S.project ? S.project.name : 'No project';
    $('#sendBtn').innerHTML = S.busy ? icon('stop') : icon('send');
    $('#sendBtn').setAttribute('aria-label', S.busy ? 'Stop' : 'Send');
    $('#sendBtn').classList.toggle('danger', S.busy);
    $('#chips').innerHTML = S.attachments.map((a, i) => `<span class="chip">${icon(a.kind === 'zip' ? 'zip' : a.kind === 'image' ? 'image' : 'file', 'sm')}<span class="truncate">${esc(a.file_name)}</span><span class="hint">${fmtBytes(a.size_bytes)}</span><button class="btn ghost icon-btn" data-rm="${i}" aria-label="Remove">${icon('x', 'sm')}</button></span>`).join('');
    setTitle(S.conv?.title && S.conv.title !== 'New conversation' ? S.conv.title : ctx.title);
  }
  $('#chips').addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (b) { S.attachments.splice(+b.dataset.rm, 1); drawBar(); } });
  $('#modelBtn').addEventListener('click', (e) => modelPicker(e.currentTarget, { selected: S.model?.id, onPick: (m) => { S.model = m; drawBar(); if (S.convId) api(`/conversations/${S.convId}`, { method: 'PATCH', body: { model_id: m?.id ?? null } }).catch(() => {}); } }));
  $('#modeBtn').addEventListener('click', (e) => menu(e.currentTarget, MODES.map(([k, l, d]) => ({ label: (k === S.mode ? '✓ ' : '') + l, hint: d, icon: k === 'agent' ? 'bot' : k === 'debug' ? 'wrench' : k === 'planning' ? 'list' : k === 'fast' ? 'bolt' : k === 'deep' ? 'brain' : k === 'coding' ? 'code' : k === 'auto' ? 'route' : 'chat', run: () => { S.mode = k; drawBar(); } })), { above: true }));
  $('#engineBtn').addEventListener('click', (e) => menu(e.currentTarget, [
    { label: 'DEPAI engine', hint: 'Built-in tool-calling agent with sandboxed terminal', icon: 'bot', run: () => { S.engine = 'depai'; drawBar(); } },
    { label: 'OpenCode engine', hint: 'Delegate agent runs to your connected OpenCode server', icon: 'box', run: () => { S.engine = 'opencode'; drawBar(); } },
  ], { above: true }));
  $('#attachBtn').addEventListener('click', (e) => menu(e.currentTarget, [
    { label: 'Upload ZIP', hint: 'Extract safely into a project workspace', icon: 'zip', run: () => attach('.zip', 'zip') },
    { label: 'Project Files', hint: 'Upload files into the current project', icon: 'folder', run: () => uploadProjectFiles() },
    { label: 'Source Code', hint: 'Attach source files as context', icon: 'code', run: () => attach('.js,.ts,.tsx,.jsx,.py,.go,.rs,.java,.kt,.php,.rb,.c,.cpp,.h,.cs,.swift,.html,.css,.scss,.json,.yaml,.yml,.sql,.sh,.toml,.vue,.svelte', 'file', true) },
    { label: 'Attach Documents', hint: 'Text, Markdown, CSV, logs, images', icon: 'file', run: () => attach('.txt,.md,.csv,.log,.xml,.png,.jpg,.jpeg,.gif,.webp', 'document', true) },
  ], { above: true }));
  $('#projBtn').addEventListener('click', async (e) => {
    const items = [{ label: 'Select project…', icon: 'folder', run: async () => { const p = await pickProject('Use project as context'); if (p) await setProject(p); } }];
    if (S.project) items.push({ label: 'Open in workspace', icon: 'code', run: () => go(`workspace/${S.project.id}`) }, { label: 'Detach project', icon: 'x', run: () => setProject(null) });
    menu(e.currentTarget, items);
  });
  async function setProject(p) {
    S.project = p ? { id: p.id, name: p.name, github_full_name: p.github_full_name } : null; S.projectId = p?.id || null;
    if (S.convId) await api(`/conversations/${S.convId}`, { method: 'PATCH', body: { project_id: S.projectId } }).catch(toastErr);
    drawBar();
  }
  const togglePanel = () => { if (innerWidth <= 900) chatEl.classList.toggle('show-panel'); else chatEl.classList.toggle('no-panel'); };
  $('#panelBtn').addEventListener('click', togglePanel); $('#actClose').addEventListener('click', togglePanel);

  async function ensureConv() {
    if (S.convId) return S.convId;
    const r = await api('/conversations', { body: { mode: S.mode, model_id: S.model?.id ?? null, project_id: S.projectId } });
    S.convId = r.conversation.id; S.conv = r.conversation;
    history.replaceState(null, '', `/app#/chat/${S.convId}`);
    return S.convId;
  }
  async function attach(accept, kind, multiple = false) {
    const files = await pickFiles({ accept, multiple }); if (!files.length) return;
    try { await ensureConv(); } catch (e) { return toastErr(e); }
    for (const f of files) {
      const t = toast(`Uploading ${f.name}…`, 'info', 60000);
      const fd = new FormData(); fd.append('file', f); fd.append('kind', kind);
      try {
        const r = await upload(`/conversations/${S.convId}/attachments`, fd);
        t?.remove?.();
        S.attachments.push(r.attachment);
        if (r.zip) {
          S.project = { id: r.zip.project_id, name: f.name.replace(/\.zip$/i, '') }; S.projectId = r.zip.project_id;
          toast(`ZIP extracted: ${r.zip.extracted} files${r.zip.skipped?.length ? `, ${r.zip.skipped.length} skipped` : ''}. Nothing was executed.`, 'ok', 6000);
          addSystemNote(`ZIP <b>${esc(f.name)}</b> extracted into project <b>${esc(S.project.name)}</b> · ${r.zip.extracted} files · language ${esc(r.zip.analysis?.primary_language || 'n/a')}${r.zip.analysis?.frameworks?.length ? ` · ${esc(r.zip.analysis.frameworks.join(', '))}` : ''}`);
        }
      } catch (e) { t?.remove?.(); toastErr(e); }
    }
    drawBar();
  }
  async function uploadProjectFiles() {
    if (!S.project) { const p = await pickProject('Upload files into which project?'); if (!p) return; await setProject(p); }
    const files = await pickFiles({ multiple: true }); if (!files.length) return;
    const fd = new FormData(); files.forEach((f) => fd.append('files', f, f.name));
    try { const r = await upload(`/projects/${S.project.id}/upload`, fd); toast(`Uploaded ${r.files?.length ?? files.length} file(s) to ${S.project.name}`, 'ok'); addSystemNote(`Uploaded ${files.length} file(s) into <b>${esc(S.project.name)}</b>.`); }
    catch (e) { toastErr(e); }
  }

  /* ---------- messages ---------- */
  function addSystemNote(html) { msgsIn.querySelector('.welcome')?.remove(); msgsIn.append(h(`<div class="banner">${icon('info')}<span>${html}</span></div>`)); scroll(true); }
  function welcome() {
    msgsIn.innerHTML = `<div class="welcome"><span class="brand-mark" style="width:44px;height:44px;border-radius:13px">${icon('logo')}</span>
      <h2>${ctx.route === 'agent' ? 'What should the agent build?' : 'How can I help today?'}</h2>
      <p class="muted">${ctx.route === 'agent' ? 'The agent plans, writes files, runs commands in an isolated sandbox, tests and packages your project.' : 'Chat with any connected model. Coding requests automatically start an agent run.'}</p>
      <div class="suggest">${SUGGEST.map((s) => `<button>${esc(s)}</button>`).join('')}</div></div>`;
    $$('.suggest button', msgsIn).forEach((b) => b.addEventListener('click', () => { input.value = b.textContent; autosize(); input.focus(); }));
  }
  function msgEl(m) {
    const user = m.role === 'user';
    const el = h(`<div class="msg ${user ? 'user' : 'ai'}" data-id="${m.id || ''}"><div class="av">${icon(user ? 'user' : 'logo', 'sm')}</div><div class="bd">
      <div class="meta">${user ? 'You' : esc(m.model_name || 'DEPAI')}${m.agent_run_id && !user ? ' · agent run' : ''}${m.created_at ? ` · ${timeAgo(m.created_at)}` : ''}${m.status === 'stopped' ? ' · <span class="badge warn">stopped</span>' : ''}</div>
      <div class="content ${user ? '' : 'md'}"></div>
      ${(m.attachments || []).length ? `<div class="chips" style="padding:6px 0 0">${m.attachments.map((a) => `<span class="chip" style="padding-right:10px">${icon(a.kind === 'zip' ? 'zip' : 'file', 'sm')}${esc(a.file_name)}</span>`).join('')}</div>` : ''}
      <div class="extra"></div>
      <div class="tools">${user ? `<button class="btn ghost icon-btn sm" data-act="edit" aria-label="Edit prompt" title="Edit prompt">${icon('edit', 'sm')}</button>` : `<button class="btn ghost icon-btn sm" data-act="regen" aria-label="Regenerate" title="Regenerate">${icon('refresh', 'sm')}</button>`}
        <button class="btn ghost icon-btn sm" data-act="copy" aria-label="Copy" title="Copy">${icon('copy', 'sm')}</button></div></div></div>`);
    el._m = m; setContent(el, m.content || '');
    if (!user && m.metadata?.error) showError(el, m.metadata.error, []);
    if (!user && m.agent_run_id) el.querySelector('.extra').append(runCard(m.agent_run_id, m.metadata || {}));
    return el;
  }
  function setContent(el, text) {
    const c = el.querySelector('.content'); el._m.content = text;
    if (el.classList.contains('user')) c.textContent = text; else c.innerHTML = text ? renderMarkdown(text) : '';
  }
  function showError(el, message, fallbacks, runId) {
    const box = h(`<div class="err-box"><div class="row" style="gap:8px;align-items:flex-start">${icon('alert', 'sm')}<span>${esc(message)}</span></div>
      ${fallbacks?.length ? `<div class="row wrap" style="gap:6px"><span class="hint" style="color:inherit">Try another connected model:</span>${fallbacks.map((f) => `<button class="btn sm" data-fb="${f.id}">${esc(f.label)}</button>`).join('')}</div>` : ''}</div>`);
    box.addEventListener('click', (e) => { const b = e.target.closest('[data-fb]'); if (!b) return; const fb = fallbacks.find((f) => f.id === b.dataset.fb);
      toast(`Switching to ${fb.label} — chosen by you`, 'info'); if (runId) retryRun(runId, fb.id); else { S.model = { id: fb.id, display_name: fb.label.split(' · ')[0] }; drawBar(); send({ regenerate: true }); } });
    el.querySelector('.extra').append(box); scroll();
  }
  function runCard(runId, meta) {
    const c = h(`<div class="result-card" style="margin-top:10px"><div class="row wrap" style="gap:8px"><b style="font-size:14px">${icon('bot', 'sm')}</b><span class="hint" data-st>Agent run</span></div>
      <div class="row wrap" style="gap:6px" data-acts></div></div>`);
    api(`/runs/${runId}`).then(({ run }) => {
      $('[data-st]', c).innerHTML = `Agent run ${runBadge(run.status)} · ${run.step_count} steps · ${run.files_changed || 0} files changed`;
      if (run.status !== 'completed') c.style.borderColor = 'var(--border)', c.style.background = 'var(--card)';
      const acts = $('[data-acts]', c); acts.innerHTML = '';
      const btn = (lbl, ic, fn, primary) => { const b = h(`<button class="btn sm ${primary ? 'primary' : ''}">${icon(ic, 'sm')}${lbl}</button>`); b.addEventListener('click', fn); acts.append(b); };
      if (run.project_id) {
        btn('Download ZIP', 'download', () => downloadZip(run.project_id), run.status === 'completed');
        btn('Preview Files', 'eye', () => previewExport(run.project_id));
        btn('Open Project', 'code', () => go(`workspace/${run.project_id}`));
        btn('Push to GitHub', 'github', async () => { const { project } = await api(`/projects/${run.project_id}`); pushDialog(project, { defaultMessage: run.summary ? `depai: ${String(run.summary).slice(0, 80)}` : '' }); });
      }
      if (run.status === 'paused' || run.status === 'queued') btn('Resume', 'play', () => resumeRun(runId), true);
      if (run.status === 'failed' || run.status === 'cancelled') btn('Retry', 'refresh', () => retryRun(runId));
      btn('Activity', 'list', () => { loadRun(runId); if (innerWidth <= 900) chatEl.classList.add('show-panel'); else chatEl.classList.remove('no-panel'); });
    }).catch(() => {});
    return c;
  }
  msgsIn.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return; const el = b.closest('.msg'); const m = el._m;
    if (b.dataset.act === 'copy') { await copyText(m.content); toast('Copied', 'ok', 1500); }
    if (b.dataset.act === 'regen') { if (S.busy) return; send({ regenerate: true }); }
    if (b.dataset.act === 'edit') {
      if (S.busy || !m.id) return;
      const v = await promptDialog('Edit prompt', { label: 'Messages after this prompt will be replaced.', value: m.content, confirm: 'Save & resend', textarea: true });
      if (v && v.trim()) send({ content: v.trim(), edit_message_id: m.id });
    }
  });
  let stick = true;
  msgsEl.addEventListener('scroll', () => { stick = msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 80; });
  const scroll = (force) => { if (force || stick) msgsEl.scrollTop = msgsEl.scrollHeight; };

  /* ---------- activity panel ---------- */
  function drawActivity() {
    if (!S.run) { actBody.innerHTML = `<div class="empty" style="padding:30px 10px"><p>Agent activity appears here when a run starts — every step comes from real backend events.</p></div>`; return; }
    const last = [...S.events].reverse().find((e) => e.type !== 'terminal_output');
    const st = S.run.status;
    const pending = S.events.filter((e) => e.type === 'approval_required' && !S.events.some((x) => (x.type === 'approval_rejected' || (x.type === 'editing_files' && x.data?.approved)) && x.data?.path === e.data?.path));
    actBody.innerHTML = `<div class="col" style="gap:10px">
        <div class="row wrap" style="gap:8px"><span class="status-pill">${['running', 'queued'].includes(st) ? '<span class="spinner"></span>' : icon(EV_ICON[st] || 'info', 'sm')}${esc(EV_LABEL[last?.type] || st)}</span>${runBadge(st)}</div>
        ${S.run.model ? `<span class="hint">Model: ${esc(S.run.model)}${S.run.engine ? ` · engine ${esc(S.run.engine)}` : ''}</span>` : ''}
        <div class="row wrap" style="gap:6px">${['running', 'queued', 'paused'].includes(st) ? `<button class="btn sm danger" data-run="cancel">${icon('stop', 'sm')}Cancel</button>` : ''}
          ${st === 'paused' ? `<button class="btn sm primary" data-run="resume">${icon('play', 'sm')}Resume</button>` : ''}${['failed', 'cancelled'].includes(st) ? `<button class="btn sm" data-run="retry">${icon('refresh', 'sm')}Retry</button>` : ''}
          ${S.run.project_id ? `<button class="btn sm" data-run="open">${icon('code', 'sm')}Workspace</button>` : ''}</div></div>
      ${pending.length ? `<div class="banner" style="border-color:rgba(232,195,106,.4);background:var(--warn-soft)">${icon('lock')}<div class="grow col" style="gap:6px"><b>Approval required</b>${pending.map((p) => `<div class="row wrap" style="gap:6px"><span class="mono truncate" style="font-size:12px">${esc(p.data?.path)}</span><button class="btn sm danger" data-approve="${esc(p.data?.path)}">Delete</button><button class="btn sm" data-reject="${esc(p.data?.path)}">Keep</button></div>`).join('')}</div></div>` : ''}
      ${S.plan.length ? `<div class="col" style="gap:8px"><b style="font-size:13px">Plan · ${S.plan.filter((p) => p.status === 'done').length}/${S.plan.length}</b><div class="progress"><i style="width:${(S.plan.filter((p) => p.status === 'done').length / S.plan.length) * 100}%"></i></div>
        <div class="plan-list">${S.plan.map((p) => `<div class="plan-item ${p.status}">${icon(p.status === 'done' ? 'checkCircle' : p.status === 'in_progress' ? 'play' : p.status === 'failed' ? 'alert' : 'list', 'sm')}<span>${esc(p.title)}</span></div>`).join('')}</div></div>` : ''}
      ${S.termBuf ? `<div class="col" style="gap:6px"><b style="font-size:13px">Live terminal</b><div class="term-live" id="termLive">${esc(S.termBuf.slice(-6000))}</div></div>` : ''}
      <div class="col" style="gap:6px"><b style="font-size:13px">Events</b><div class="events">${S.events.filter((e) => e.type !== 'terminal_output' && e.type !== 'assistant_message').slice(-150).map((e) => `<div class="ev ${['failed', 'tool_error', 'push_failed'].includes(e.type) ? 'err' : ['completed', 'pushed'].includes(e.type) ? 'ok' : ''}">${icon(EV_ICON[e.type] || 'info')}<div><div>${esc(e.message)}</div>${e.data?.command ? `<pre>$ ${esc(e.data.command)}</pre>` : ''}${e.data?.exit_code != null ? `<span class="hint">exit ${e.data.exit_code}</span>` : ''}</div></div>`).join('') || '<p class="hint">Waiting for first event…</p>'}</div></div>`;
    const tl = $('#termLive'); if (tl) tl.scrollTop = tl.scrollHeight;
    actBody.scrollTop = actBody.scrollHeight;
  }
  actBody.addEventListener('click', async (e) => {
    const r = e.target.closest('[data-run]'); const ap = e.target.closest('[data-approve],[data-reject]');
    if (r) { const a = r.dataset.run; if (a === 'cancel') cancelRun(); if (a === 'resume') resumeRun(S.run.id); if (a === 'retry') retryPick(S.run.id); if (a === 'open') go(`workspace/${S.run.project_id}`); }
    if (ap) {
      const path = ap.dataset.approve || ap.dataset.reject; const approve = !!ap.dataset.approve;
      if (approve && !(await confirmDialog('Approve deletion', `Permanently delete "${path}" from the project? A version snapshot is kept.`, { confirm: 'Delete', danger: true }))) return;
      try { const { approvals } = await api(`/runs/${S.run.id}/approvals`); const c = approvals.find((x) => x.arguments?.path === path);
        if (!c) { toast('This approval is no longer pending', 'info'); return; }
        await api(`/runs/${S.run.id}/approvals/${c.id}`, { body: { approve } }); await pollEvents(); toast(approve ? 'Deleted' : 'Kept', 'ok'); } catch (er) { toastErr(er); }
    }
  });
  function onAgent(ev) {
    if (ev.type === 'terminal_output') { S.termBuf = (S.termBuf + ev.message).slice(-20000); const tl = $('#termLive'); if (tl) { tl.textContent = S.termBuf.slice(-6000); tl.scrollTop = tl.scrollHeight; } else drawActivity(); return; }
    if (ev.seq && S.events.some((x) => x.seq === ev.seq)) return;
    S.events.push(ev);
    if (ev.type === 'planning' && ev.data?.steps) S.plan = ev.data.steps;
    if (['completed', 'failed', 'cancelled', 'paused'].includes(ev.type)) S.run.status = ev.type;
    if (ev.type === 'model_switched' || ev.type === 'thinking' && ev.data?.model) S.run.model = ev.data.model || S.run.model;
    if (ev.type === 'running_terminal' || ev.type === 'installing_dependencies' || ev.type === 'testing' || ev.type === 'building') S.termBuf += `\n$ ${ev.data?.command || ev.message}\n`;
    drawActivity();
    if (ev.type === 'failed') { const el = curAssistant || lastAiEl(); if (el) showError(el, ev.message, ev.data?.fallbacks || [], S.run.id); }
    if (ev.type === 'commit_ready' && ev.data?.needs_confirmation) toast('Changes are ready to push. Open "Push to GitHub" to confirm.', 'info', 7000);
  }
  async function loadRun(runId) {
    const [{ run }, ev] = await Promise.all([api(`/runs/${runId}`), api(`/runs/${runId}/events`)]);
    S.run = { id: run.id, status: run.status, project_id: run.project_id, engine: run.engine };
    S.events = ev.events; S.plan = run.plan || []; S.termBuf = '';
    drawActivity();
    if (['running', 'queued'].includes(run.status)) follow(runId);
  }
  async function pollEvents() { if (!S.run) return; const after = S.events.reduce((m, e) => Math.max(m, e.seq || 0), 0); const r = await api(`/runs/${S.run.id}/events?after=${after}`); r.events.forEach(onAgent); S.run.status = r.status; drawActivity(); }
  async function follow(runId) {
    if (S.busy) return; S.busy = true; drawBar(); const ac = new AbortController(); S.abort = ac;
    const after = S.events.reduce((m, e) => Math.max(m, e.seq || 0), 0);
    try { await stream(`/runs/${runId}/events?stream=1&after=${after}`, { method: 'GET', signal: ac.signal, onEvent: (t, d) => { if (t === 'agent') onAgent(d); if (t === 'done') S.run.status = d.status; } }); }
    catch (e) { if (e.name !== 'AbortError') toastErr(e); }
    S.busy = false; S.abort = null; drawBar(); drawActivity(); if (!disposed) reloadMessages();
  }
  async function cancelRun() { try { await api(`/runs/${S.run.id}/cancel`, { method: 'POST' }); S.run.status = 'cancelled'; toast('Run cancelled', 'info'); await pollEvents(); } catch (e) { toastErr(e); } }
  async function resumeRun(id) { await runStream(`/runs/${id}/resume`, {}, id); }
  async function retryRun(id, model_id) { await runStream(`/runs/${id}/retry`, model_id ? { model_id } : {}, id); }
  async function retryPick(id) {
    const { models } = await api('/models'); const btn = $('[data-run=retry]', actBody);
    menu(btn, [{ label: 'Same model', icon: 'refresh', run: () => retryRun(id) }, '-', ...models.filter((m) => m.supports_tools !== false).slice(0, 10).map((m) => ({ label: m.display_name, hint: m.provider_name, icon: 'cpu', run: () => retryRun(id, m.id) }))]);
  }
  async function runStream(path, body, runId) {
    if (S.busy) return; S.busy = true; drawBar(); const ac = new AbortController(); S.abort = ac;
    if (!S.run || S.run.id !== runId) await loadRun(runId).catch(() => {}); S.run.status = 'running'; drawActivity();
    try { await stream(path, { body, signal: ac.signal, onEvent: (t, d) => { if (t === 'agent') onAgent(d); if (t === 'done') S.run.status = d.status; } }); }
    catch (e) { if (e.name !== 'AbortError') toastErr(e); }
    S.busy = false; S.abort = null; drawBar(); drawActivity(); reloadMessages();
  }

  /* ---------- sending ---------- */
  let curAssistant = null;
  const lastAiEl = () => [...$$('.msg.ai', msgsIn)].pop();
  async function send(opts = {}) {
    if (S.busy) return;
    const content = opts.content ?? (opts.regenerate ? [...S.messages].reverse().find((m) => m.role === 'user')?.content : input.value.trim());
    if (!content) return;
    try { await ensureConv(); } catch (e) { return toastErr(e); }
    msgsIn.querySelector('.welcome')?.remove();
    if (opts.regenerate || opts.edit_message_id) {
      const els = $$('.msg', msgsIn); const idx = opts.edit_message_id ? els.findIndex((x) => x.dataset.id === opts.edit_message_id) : els.map((x) => x.classList.contains('user')).lastIndexOf(true);
      els.slice(Math.max(0, idx)).forEach((x) => x.remove());
    }
    const atts = S.attachments.splice(0);
    const uEl = msgEl({ role: 'user', content, attachments: atts }); msgsIn.append(uEl);
    if (!opts.content && !opts.regenerate) { input.value = ''; autosize(); }
    curAssistant = msgEl({ role: 'assistant', content: '', model_name: S.model?.display_name || 'Routing…' });
    curAssistant.querySelector('.content').innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    msgsIn.append(curAssistant); scroll(true);
    S.busy = true; drawBar();
    const ac = new AbortController(); S.abort = ac;
    let text = ''; let raf = 0;
    const flush = () => { raf = 0; setContent(curAssistant, text); scroll(); };
    try {
      await stream(`/conversations/${S.convId}/messages`, {
        signal: ac.signal,
        body: { content, mode: S.mode, model_id: S.model?.id ?? null, engine: S.engine, attachment_ids: atts.map((a) => a.id), edit_message_id: opts.edit_message_id, regenerate: opts.regenerate, force_agent: ctx.route === 'agent' || opts.force_agent || undefined },
        onEvent: (t, d) => {
          if (t === 'message' && d.role === 'user') uEl.dataset.id = d.id, uEl._m.id = d.id;
          if (t === 'message' && d.role === 'assistant') { curAssistant.dataset.id = d.id; curAssistant._m.id = d.id; curAssistant.querySelector('.meta').innerHTML = `${esc(d.model)} · ${esc(d.provider)}`; }
          if (t === 'route') { curAssistant.querySelector('.meta').innerHTML = `${esc(d.model)} · ${esc(d.provider)} <span class="badge blue" title="${esc(d.reason)}">auto-routed</span>`; curAssistant.querySelector('.extra').prepend(h(`<p class="hint" style="margin-bottom:6px">${icon('route', 'sm')} ${esc(d.reason)}</p>`)); }
          if (t === 'status') {}
          if (t === 'delta') { text += d.text; if (!raf) raf = requestAnimationFrame(flush); }
          if (t === 'github_repo_detected') githubBanner(d);
          if (t === 'project_created') { S.project = { id: d.id, name: d.name }; S.projectId = d.id; drawBar(); toast(`Project "${d.name}" created for this task`, 'ok'); }
          if (t === 'run') { S.run = { id: d.id, status: 'running', project_id: d.project_id, engine: d.engine, model: curAssistant.querySelector('.meta').textContent }; S.events = []; S.plan = []; S.termBuf = '';
            curAssistant.querySelector('.content').innerHTML = `<p class="muted">Agent is working on this task — follow live progress in the activity panel.</p>`; if (innerWidth > 900) chatEl.classList.remove('no-panel'); drawActivity(); }
          if (t === 'agent') { onAgent(d); if (d.type === 'assistant_message') { text = d.message; setContent(curAssistant, text); scroll(); } }
          if (t === 'error') { if (!text) curAssistant.querySelector('.content').innerHTML = ''; showError(curAssistant, d.message, d.fallbacks || []); }
          if (t === 'done' && d.status && S.run && d.run_id === S.run.id) S.run.status = d.status;
        },
      });
    } catch (e) {
      if (e.name === 'AbortError') { curAssistant.querySelector('.meta').insertAdjacentHTML('beforeend', ' · <span class="badge warn">stopped</span>'); }
      else { curAssistant.querySelector('.content').innerHTML = ''; showError(curAssistant, e.message, []); }
    }
    if (raf) cancelAnimationFrame(raf); if (text) setContent(curAssistant, text);
    else if (curAssistant.querySelector('.typing')) curAssistant.querySelector('.content').innerHTML = '';
    S.busy = false; S.abort = null; drawBar(); drawActivity();
    await reloadMessages(true);
  }
  function githubBanner(d) {
    const b = h(`<div class="banner">${icon('github')}<div class="grow">GitHub repository detected: <b>${d.urls.map(esc).join(', ')}</b>.
      ${d.connected ? (d.has_repo_scope ? ` Connected as @${esc(d.login)}.` : ' Your GitHub connection lacks the <code>repo</code> scope.') : ' Connect GitHub to import it or push changes.'}</div>
      <div class="row wrap" style="gap:6px">${d.connected ? `<button class="btn sm primary" data-imp>${icon('download', 'sm')}Import repository</button>` : `<a class="btn sm primary" href="/api/auth/github/start?purpose=connect&redirect=${encodeURIComponent('/app' + location.hash)}">${icon('github', 'sm')}Connect GitHub</a>`}</div></div>`);
    $('[data-imp]', b)?.addEventListener('click', async (e) => {
      const btn = e.currentTarget; btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Importing…';
      try { const r = await api('/github/import', { body: { repo: d.urls[0], conversation_id: S.convId } }); await setProject({ id: r.project_id, name: r.repo.split('/')[1], github_full_name: r.repo }); toast(`Imported ${r.extracted} files from ${r.repo}@${r.branch}`, 'ok'); btn.innerHTML = `${icon('check', 'sm')}Imported`; }
      catch (er) { toastErr(er); btn.disabled = false; btn.innerHTML = 'Import repository'; }
    });
    msgsIn.insertBefore(b, curAssistant); scroll();
  }
  async function reloadMessages(keepScroll) {
    if (!S.convId || disposed) return;
    try {
      const r = await api(`/conversations/${S.convId}`);
      S.conv = r.conversation; S.messages = r.messages;
      if (r.project) S.project = r.project;
      const banners = $$('.banner', msgsIn);
      msgsIn.innerHTML = ''; banners.forEach((b) => msgsIn.append(b));
      if (!r.messages.length) welcome(); else r.messages.forEach((m) => msgsIn.append(msgEl(m)));
      drawBar(); scroll(!keepScroll || stick);
    } catch (e) { toastErr(e); }
  }

  $('#sendBtn').addEventListener('click', () => { if (S.busy) { S.abort?.abort(); if (S.run && ['running', 'queued'].includes(S.run.status)) cancelRun(); } else send(); });
  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(240, input.scrollHeight)}px`; };
  input.addEventListener('input', autosize);
  const enterSends = state.settings.preferences?.enter_to_send ?? true;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && ((enterSends && !e.shiftKey) || e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
  // drag & drop ZIP / files onto composer
  const comp = $('#composer');
  comp.addEventListener('dragover', (e) => { e.preventDefault(); comp.style.borderColor = 'var(--blue-line)'; });
  comp.addEventListener('dragleave', () => { comp.style.borderColor = ''; });
  comp.addEventListener('drop', async (e) => {
    e.preventDefault(); comp.style.borderColor = ''; const files = [...e.dataTransfer.files]; if (!files.length) return;
    try { await ensureConv(); } catch (er) { return toastErr(er); }
    for (const f of files) { const fd = new FormData(); fd.append('file', f); fd.append('kind', /\.zip$/i.test(f.name) ? 'zip' : 'file');
      try { const r = await upload(`/conversations/${S.convId}/attachments`, fd); S.attachments.push(r.attachment); if (r.zip) { S.project = { id: r.zip.project_id, name: f.name.replace(/\.zip$/i, '') }; toast(`ZIP extracted: ${r.zip.extracted} files. Nothing was executed.`, 'ok'); } } catch (er) { toastErr(er); } }
    drawBar();
  });

  /* ---------- init ---------- */
  drawBar(); drawActivity();
  if (S.convId) {
    await reloadMessages();
    if (S.conv?.mode) S.mode = S.conv.mode;
    if (S.conv?.model_id) { try { const { models } = await api('/models'); const m = models.find((x) => x.id === S.conv.model_id); if (m) S.model = m; } catch {} }
    drawBar();
    const lastRun = [...S.messages].reverse().find((m) => m.agent_run_id)?.agent_run_id; if (lastRun) loadRun(lastRun).catch(() => {});
    const auto = sessionStorage.getItem(`depai_autosend_${S.convId}`);
    if (auto && !S.messages.length) { sessionStorage.removeItem(`depai_autosend_${S.convId}`); const a = JSON.parse(auto); S.engine = a.engine || S.engine; S.mode = 'agent'; drawBar(); send({ content: a.prompt, force_agent: true }); }
  } else {
    welcome();
    if (S.projectId) { try { const { project } = await api(`/projects/${S.projectId}`); S.project = project; } catch {} }
    if (state.settings.default_model_id) { try { const { models } = await api('/models'); const m = models.find((x) => x.id === state.settings.default_model_id); if (m) S.model = m; } catch {} }
    drawBar();
    const pre = ctx.query.get('prompt'); if (pre) { input.value = pre; autosize(); }
  }
  if (innerWidth > 900 && !S.run && ctx.route !== 'agent' && !state.settings.preferences?.activity_panel) chatEl.classList.add('no-panel');
  input.focus();
  setTopRight(`<a class="btn sm" href="#/chat/new">${icon('plus', 'sm')}New chat</a>`);
  return () => { disposed = true; S.abort?.abort(); };
}
