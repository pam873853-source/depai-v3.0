import { api, icon, esc, $, toast, toastErr, confirmDialog, modal, timeAgo } from '../core.js';
import { state } from '../app.js';

export async function render(root, ctx) {
  if (ctx.query.get('error')) toast(ctx.query.get('error'), 'err', 8000);
  root.innerHTML = `<div class="page" style="max-width:1100px"><div class="page-head"><div><h2>GitHub</h2><p>OAuth only — DEPAI never asks for your GitHub password. Pushes go only to repositories you link, after you confirm.</p></div></div>
    <div class="card" id="conn"><div class="skeleton" style="height:70px"></div></div>
    <div class="grid2"><div class="card col" style="gap:4px"><div class="card-title">Push settings</div><div id="ps"></div></div>
      <div class="card col" style="gap:10px"><div class="card-title">Check a repository URL</div><form class="row" id="chk"><input class="input grow" id="url" placeholder="https://github.com/owner/repo"><button class="btn">Check</button></form><div id="chkR"></div></div></div>
    <div class="card col" style="gap:10px"><div class="row between wrap"><div class="card-title">Your repositories</div><div class="row"><input class="input" id="rq" placeholder="Filter…" style="width:200px"><button class="btn sm" id="newRepo">${icon('plus', 'sm')}New repository</button></div></div><div id="repos"></div></div>
    <div class="card col" style="gap:10px"><div class="card-title">Push history</div><div id="pushes"></div></div></div>`;
  const st = await api('/github/status').catch((e) => ({ error: e.message }));
  const S = state.settings;
  $('#conn').innerHTML = st.connected ? `<div class="row wrap"><span class="avatar">${st.avatar_url ? `<img src="${esc(st.avatar_url)}" alt="">` : icon('github')}</span><div class="grow"><b>@${esc(st.login)}</b> ${st.valid ? '<span class="badge ok">token valid</span>' : `<span class="badge err">token invalid</span> <span class="hint">${esc(st.error || '')}</span>`}
      <div class="hint">Scopes: ${esc((st.scopes || []).join(', ') || 'none')}${st.can_push ? '' : ' — missing <code>repo</code> scope, pushing is disabled'}</div></div>
      ${!st.valid || !st.can_push ? `<a class="btn primary" href="/api/auth/github/start?purpose=connect">${icon('refresh', 'sm')}Reconnect</a>` : ''}<button class="btn danger" id="disc">Disconnect</button></div>`
    : st.configured ? `<div class="row wrap"><span class="avatar">${icon('github')}</span><div class="grow"><b>Not connected</b><div class="hint">Authorize the DEPAI OAuth app to list repositories, import, create and push.</div></div><a class="btn primary" href="/api/auth/github/start?purpose=connect">${icon('github')}Connect GitHub</a></div>`
    : `<div class="banner">${icon('info')}<span>GitHub OAuth is not configured on this server. The administrator must set <code>GITHUB_CLIENT_ID</code>, <code>GITHUB_CLIENT_SECRET</code> and <code>GITHUB_CALLBACK_URL</code>. See <a href="/docs#github-integration" style="text-decoration:underline">GitHub Integration</a>.</span></div>`;
  $('#disc')?.addEventListener('click', async () => { if (!(await confirmDialog('Disconnect GitHub', 'Remove the stored GitHub token? Linked projects keep their repo settings but cannot push until you reconnect.', { confirm: 'Disconnect', danger: true }))) return; try { await api('/github/disconnect', { method: 'POST' }); location.reload(); } catch (e) { toastErr(e); } });

  const row = (k, t, d) => `<div class="set-row"><div><b>${t}</b><small>${d}</small></div><label class="switch"><input type="checkbox" data-k="${k}" ${S[k] ? 'checked' : ''}><span></span></label></div>`;
  $('#ps').innerHTML = row('auto_commit', 'Auto Commit', 'Prepare a commit with a suggested message after each successful agent run') + row('auto_push', 'Auto Push', 'Push automatically after agent runs — only to repos you authorized during a confirmed push')
    + row('push_confirmation', 'Push Confirmation', 'Always ask before pushing (recommended)')
    + `<div class="set-row"><div><b>Default Branch</b><small>Used when linking repositories</small></div><input class="input" data-t="default_branch" value="${esc(S.default_branch || 'main')}" style="width:150px"></div>
       <div class="set-row" style="flex-wrap:wrap"><div><b>Commit Message template</b><small><code>{summary}</code> is replaced with the run summary</small></div><input class="input" data-t="commit_message_template" value="${esc(S.commit_message_template || 'depai: {summary}')}" style="max-width:280px"></div>
       <p class="hint">Create Branch: choose “Create from” in the push dialog to push to a new branch.</p>`;
  $('#ps').addEventListener('change', async (e) => { const k = e.target.dataset.k || e.target.dataset.t; if (!k) return; const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value.trim();
    try { const r = await api('/account/settings', { method: 'PATCH', body: { [k]: v } }); Object.assign(state.settings, r.settings); toast('Saved', 'ok', 1200); } catch (er) { toastErr(er); e.target.type === 'checkbox' && (e.target.checked = !v); } });

  $('#chk').addEventListener('submit', async (e) => { e.preventDefault(); const r = $('#chkR'); r.innerHTML = '<span class="spinner"></span>';
    try { const d = await api('/github/check', { body: { repo: $('#url').value.trim() } });
      if (d.needs_connection) r.innerHTML = `<p class="hint">Connect GitHub first to check access to <b>${esc(d.ref?.owner)}/${esc(d.ref?.repo)}</b>.</p>`;
      else if (!d.ok) r.innerHTML = `<p class="hint" style="color:var(--err)">${esc(d.error)}</p>`;
      else r.innerHTML = `<div class="li">${icon('github')}<div class="grow"><b>${esc(d.repo.full_name)}</b><div class="hint">${d.repo.private ? 'private' : 'public'} · default ${esc(d.repo.default_branch)} · ${d.repo.can_push ? 'you can push' : 'read-only for you'}</div></div><button class="btn sm primary" data-imp="${esc(d.repo.full_name)}">${icon('download', 'sm')}Import</button></div>`;
    } catch (er) { r.innerHTML = `<p class="hint" style="color:var(--err)">${esc(er.message)}</p>`; } });
  root.addEventListener('click', async (e) => { const b = e.target.closest('[data-imp]'); if (!b) return; b.disabled = true; b.innerHTML = '<span class="spinner"></span>Importing';
    try { const r = await api('/github/import', { body: { repo: b.dataset.imp } }); toast(`Imported ${r.extracted} files from ${r.repo}@${r.branch}`, 'ok'); location.hash = `#/workspace/${r.project_id}?tab=editor`; } catch (er) { toastErr(er); b.disabled = false; b.textContent = 'Import'; } });

  let repos = [];
  const drawRepos = () => { const q = $('#rq').value.toLowerCase(); $('#repos').innerHTML = repos.filter((r) => !q || r.full_name.toLowerCase().includes(q)).map((r) => `<div class="li"><span>${icon(r.private ? 'lock' : 'globe', 'sm')}</span><div class="grow" style="min-width:0"><a class="truncate" href="${esc(r.html_url)}" target="_blank" rel="noopener"><b style="font-size:14px">${esc(r.full_name)}</b></a><div class="hint truncate">${esc(r.description || '')} ${r.language ? `· ${esc(r.language)}` : ''} · updated ${timeAgo(r.updated_at)}</div></div>${r.can_push ? '' : '<span class="badge">read-only</span>'}<button class="btn sm" data-imp="${esc(r.full_name)}">Import</button></div>`).join('') || '<p class="hint">No repositories.</p>'; };
  $('#rq').addEventListener('input', drawRepos);
  if (st.connected && st.valid) { $('#repos').innerHTML = '<div class="skeleton" style="height:80px"></div>'; api('/github/repos').then((r) => { repos = r.repos; drawRepos(); }).catch((e) => { $('#repos').innerHTML = `<p class="hint">${esc(e.message)}</p>`; }); }
  else $('#repos').innerHTML = '<p class="hint">Connect GitHub to list repositories.</p>';
  $('#newRepo').addEventListener('click', () => {
    if (!st.connected) return toast('Connect GitHub first', 'err');
    const m = modal({ title: 'Create repository', body: `<form class="col" style="gap:12px" id="nr"><div class="field"><label>Name</label><input class="input" name="name" required pattern="[A-Za-z0-9._-]{1,100}"></div><div class="field"><label>Description</label><input class="input" name="description" maxlength="350"></div><label class="row"><input type="checkbox" name="private" checked> Private</label></form>`, foot: `<button class="btn ghost" data-close>Cancel</button><button class="btn primary" data-ok>Create on GitHub</button>` });
    m.el.querySelector('[data-ok]').addEventListener('click', async () => { const f = $('#nr'); if (!f.reportValidity()) return; const d = new FormData(f);
      try { const r = await api('/github/repos', { body: { name: d.get('name'), description: d.get('description'), private: d.get('private') === 'on' } }); toast(`Created ${r.repo.full_name}`, 'ok'); m.close(); repos.unshift({ full_name: r.repo.full_name, html_url: r.repo.html_url, private: d.get('private') === 'on', can_push: true, updated_at: new Date().toISOString() }); drawRepos(); } catch (er) { toastErr(er); } });
  });
  api('/github/pushes').then(({ pushes }) => { $('#pushes').innerHTML = pushes.length ? `<div class="table-wrap"><table class="t"><thead><tr><th>Repository</th><th>Branch</th><th>Project</th><th>Trigger</th><th>Status</th><th>Commit</th><th>When</th></tr></thead><tbody>${pushes.map((p) => `<tr><td>${esc(p.full_name)}</td><td class="mono" style="font-size:12px">${esc(p.branch)}</td><td>${esc(p.project_name || '—')}</td><td class="hint">${esc(p.trigger)}</td><td><span class="badge ${p.status === 'success' ? 'ok' : p.status === 'failed' ? 'err' : ''}">${esc(p.status)}</span>${p.error ? `<div class="hint" style="color:var(--err)">${esc(p.error.slice(0, 140))}</div>` : ''}</td><td>${p.html_url ? `<a class="mono" style="font-size:12px;color:var(--blue)" href="${esc(p.html_url)}" target="_blank" rel="noopener">${esc((p.commit_sha || '').slice(0, 7))}</a>` : '—'}</td><td class="hint">${timeAgo(p.created_at)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="hint">No pushes yet.</p>'; }).catch(() => {});
}
