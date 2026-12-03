import { api, icon, esc, $, toast, toastErr, confirmDialog, timeAgo } from '../core.js';
import { state, refreshMe, refreshSidebar } from '../app.js';
import { MODES, modelPicker } from './shared.js';

export async function render(root, ctx) {
  const fn = { profile, 'api-settings': apiSettings, security, preferences }[ctx.route];
  return fn(root);
}

async function profile(root) {
  const u = state.user;
  root.innerHTML = `<div class="page" style="max-width:820px"><div class="page-head"><div><h2>Profile</h2><p>${esc(u.email)} · ${u.email_verified ? '<span class="badge ok">verified</span>' : '<span class="badge warn">not verified</span>'} · role ${esc(u.role)}</p></div></div>
    <form class="card col" id="pf" style="gap:14px"><div class="row"><span class="avatar" style="width:56px;height:56px;font-size:20px">${u.avatar_url || u.github_avatar ? `<img src="${esc(u.avatar_url || u.github_avatar)}" alt="">` : esc((u.display_name || u.email).slice(0, 1).toUpperCase())}</span><div class="hint">${u.github_login ? `GitHub: @${esc(u.github_login)}` : 'GitHub not connected'}</div></div>
      <div class="form-grid">${[['display_name', 'Display name', 120], ['company', 'Company', 120], ['location', 'Location', 120], ['website', 'Website', 300], ['avatar_url', 'Avatar URL (https)', 500], ['timezone', 'Timezone', 64]].map(([k, l, m]) => `<div class="field"><label for="${k}">${l}</label><input class="input" id="${k}" name="${k}" maxlength="${m}" value="${esc(u[k] || '')}"></div>`).join('')}</div>
      <div class="field"><label for="bio">Bio</label><textarea class="textarea" id="bio" name="bio" rows="3" maxlength="1000">${esc(u.bio || '')}</textarea></div>
      <div class="row" style="justify-content:flex-end"><button class="btn primary">${icon('save', 'sm')}Save profile</button></div></form></div>`;
  if (!u.timezone) $('#timezone').value = Intl.DateTimeFormat().resolvedOptions().timeZone;
  $('#pf').addEventListener('submit', async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.currentTarget));
    try { await api('/account/profile', { method: 'PATCH', body: d }); await refreshMe(); refreshSidebar(); toast('Profile saved', 'ok'); } catch (er) { toastErr(er); } });
}

async function apiSettings(root) {
  const S = state.settings;
  root.innerHTML = `<div class="page" style="max-width:820px"><div class="page-head"><div><h2>API Settings</h2><p>Defaults used for new chats and agent runs. Provider keys live in <a href="#/connections" style="color:var(--blue)">API Connections</a>; they are encrypted and never returned to the browser.</p></div></div>
    <div class="card col" style="gap:4px">
      <div class="set-row"><div><b>Default model</b><small>Auto routes each request to the best connected model and tells you why</small></div><button class="btn sm" id="dm">${icon('cpu', 'sm')}<span>Loading…</span></button></div>
      <div class="set-row"><div><b>Default mode</b><small>Mode pre-selected in the composer</small></div><select class="input" id="mode" style="width:auto">${MODES.map(([k, l]) => `<option value="${k}" ${S.default_mode === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="set-row"><div><b>Default agent engine</b><small>DEPAI tool loop or your OpenCode server</small></div><select class="input" id="eng" style="width:auto"><option value="depai" ${S.default_engine !== 'opencode' ? 'selected' : ''}>DEPAI engine</option><option value="opencode" ${S.default_engine === 'opencode' ? 'selected' : ''}>OpenCode engine</option></select></div>
      <div class="set-row"><div><b>Allow agent deletions without approval</b><small>Off (recommended): every delete the agent proposes waits for your approval</small></div><label class="switch"><input type="checkbox" id="del" ${S.allow_agent_delete ? 'checked' : ''}><span></span></label></div>
    </div>
    <div class="card col" style="gap:8px"><div class="card-title">Integration status</div><div id="ist" class="list"><div class="skeleton" style="height:80px"></div></div></div></div>`;
  const save = async (b) => { try { const r = await api('/account/settings', { method: 'PATCH', body: b }); Object.assign(state.settings, r.settings); toast('Saved', 'ok', 1200); } catch (e) { toastErr(e); } };
  const { models } = await api('/models').catch(() => ({ models: [] }));
  const cur = models.find((m) => m.id === S.default_model_id);
  $('#dm span').textContent = cur ? cur.display_name : S.default_model_id ? 'Unavailable model (Auto used)' : 'Auto (smart routing)';
  $('#dm').addEventListener('click', (e) => modelPicker(e.currentTarget, { selected: S.default_model_id, onPick: (m) => { $('#dm span').textContent = m ? m.display_name : 'Auto (smart routing)'; save({ default_model_id: m?.id ?? null }); } }));
  $('#mode').addEventListener('change', (e) => save({ default_mode: e.target.value }));
  $('#eng').addEventListener('change', (e) => save({ default_engine: e.target.value }));
  $('#del').addEventListener('change', async (e) => { if (e.target.checked && !(await confirmDialog('Allow unattended deletions', 'The agent will be able to delete project files without asking. Versions are still recorded.', { confirm: 'Allow', danger: true }))) { e.target.checked = false; return; } save({ allow_agent_delete: e.target.checked }); });
  const st = await api('/status').catch(() => null);
  if (st) $('#ist').innerHTML = [
    [st.credentials?.length > 0, `${st.credentials?.filter?.((c) => c.status === 'active').length || 0} active provider credential(s)`],
    [!!st.github, st.github ? `GitHub @${st.github.login}` : 'GitHub not connected'],
    [st.sandbox.configured, `Sandbox: ${st.sandbox.provider}${st.sandbox.configured ? '' : ' (not configured)'}`],
    [st.known_models > 0, `${st.known_models} models in registry`],
  ].map(([ok, t]) => `<div class="li">${icon(ok ? 'checkCircle' : 'info')}<span style="color:${ok ? 'var(--text)' : 'var(--muted)'}">${esc(t)}</span></div>`).join('');
}

async function security(root) {
  const u = state.user;
  root.innerHTML = `<div class="page" style="max-width:920px"><div class="page-head"><div><h2>Security</h2><p>Password, e-mail verification, active sessions and audit log.</p></div></div>
    ${u.email_verified ? '' : `<div class="banner">${icon('info')}<span class="grow">Your e-mail is not verified.</span><button class="btn sm" id="resend">Resend verification</button></div>`}
    <form class="card col" id="cp" style="gap:12px"><div class="card-title">Change password</div><div class="form-grid">
      <div class="field"><label for="cur">Current password</label><input class="input" id="cur" type="password" autocomplete="current-password"></div><div></div>
      <div class="field"><label for="np">New password</label><input class="input" id="np" type="password" autocomplete="new-password" minlength="10" required></div>
      <div class="field"><label for="np2">Confirm new password</label><input class="input" id="np2" type="password" autocomplete="new-password" required></div></div>
      <p class="hint">At least 10 characters with upper- and lower-case letters and a number. Other sessions are signed out.</p><div class="row" style="justify-content:flex-end"><button class="btn primary">Update password</button></div></form>
    <div class="card col" style="gap:8px"><div class="card-title">Active sessions</div><div id="ss" class="list"></div></div>
    <div class="card col" style="gap:8px"><div class="card-title">Audit log</div><div id="al" class="table-wrap" style="border:0"></div></div></div>`;
  $('#resend')?.addEventListener('click', async () => { try { const r = await api('/auth/resend-verification', { method: 'POST' }); toast(r.already_verified ? 'Already verified' : r.email_sent ? 'Verification e-mail sent' : 'E-mail delivery is not configured on this server', r.email_sent || r.already_verified ? 'ok' : 'err'); } catch (e) { toastErr(e); } });
  $('#cp').addEventListener('submit', async (e) => { e.preventDefault(); if ($('#np').value !== $('#np2').value) return toast('Passwords do not match', 'err');
    try { await api('/auth/change-password', { body: { current_password: $('#cur').value || undefined, new_password: $('#np').value } }); toast('Password updated. Other sessions were signed out.', 'ok'); e.target.reset(); loadSessions(); }
    catch (er) { toast(Array.isArray(er.details) ? er.details.map((d) => d.message).join(' · ') : er.message, 'err'); } });
  async function loadSessions() {
    const { sessions } = await api('/auth/sessions');
    $('#ss').innerHTML = sessions.map((s) => `<div class="li">${icon('globe', 'sm')}<div class="grow" style="min-width:0"><div class="truncate" style="font-size:13.5px">${esc(s.user_agent || 'Unknown device')}</div><div class="hint">${esc(s.ip || '')} · active ${timeAgo(s.last_seen_at)} · expires ${new Date(s.expires_at).toLocaleDateString()}</div></div>${s.current ? '<span class="badge blue">this device</span>' : `<button class="btn sm" data-rv="${s.id}">Revoke</button>`}</div>`).join('');
  }
  $('#ss').addEventListener('click', async (e) => { const b = e.target.closest('[data-rv]'); if (!b) return; try { await api(`/auth/sessions/${b.dataset.rv}`, { method: 'DELETE' }); toast('Session revoked', 'ok'); loadSessions(); } catch (er) { toastErr(er); } });
  loadSessions().catch(toastErr);
  api('/account/audit').then(({ logs }) => { $('#al').innerHTML = logs.length ? `<table class="t"><thead><tr><th>Action</th><th>Target</th><th>IP</th><th>When</th></tr></thead><tbody>${logs.map((l) => `<tr><td class="mono" style="font-size:12.5px">${esc(l.action)}</td><td class="hint">${esc(l.target_type || '')}</td><td class="hint">${esc(l.ip || '')}</td><td class="hint">${timeAgo(l.created_at)}</td></tr>`).join('')}</tbody></table>` : '<p class="hint">No events.</p>'; }).catch(() => {});
}

async function preferences(root) {
  const S = state.settings;
  root.innerHTML = `<div class="page" style="max-width:820px"><div class="page-head"><div><h2>Preferences</h2><p>Interface behaviour, saved to your account.</p></div></div>
    <div class="card col" style="gap:4px">
      <div class="set-row set-row-theme"><div class="grow"><b>Tema</b><small>Sistem mengikuti pengaturan perangkat (gelap/terang) secara otomatis</small></div><div data-theme-switch></div></div>
      <div class="set-row"><div><b>Reduce motion</b><small>Disables scroll and micro-animations (also follows your OS setting)</small></div><label class="switch"><input type="checkbox" data-k="reduced_motion" ${S.reduced_motion ? 'checked' : ''}><span></span></label></div>
      <div class="set-row"><div><b>Collapsed sidebar</b><small>Icon-only sidebar on desktop, with tooltips</small></div><label class="switch"><input type="checkbox" data-k="sidebar_collapsed" ${S.sidebar_collapsed ? 'checked' : ''}><span></span></label></div>
      <div class="set-row"><div><b>Send with Enter</b><small>Off: use Ctrl/⌘ + Enter to send</small></div><label class="switch"><input type="checkbox" data-p="enter_to_send" ${(S.preferences?.enter_to_send ?? true) ? 'checked' : ''}><span></span></label></div>
      <div class="set-row"><div><b>Show activity panel by default</b><small>Open the agent activity panel in every chat</small></div><label class="switch"><input type="checkbox" data-p="activity_panel" ${S.preferences?.activity_panel ? 'checked' : ''}><span></span></label></div>
    </div><div class="card col" style="gap:8px"><div class="card-title">Notifications</div><div id="nt" class="list"></div></div></div>`;
  window.DepaiTheme?.mount(root);
  root.addEventListener('change', async (e) => {
    const k = e.target.dataset.k; const p = e.target.dataset.p; if (!k && !p) return;
    const body = k ? { [k]: e.target.checked } : { preferences: { ...(S.preferences || {}), [p]: e.target.checked } };
    try { const r = await api('/account/settings', { method: 'PATCH', body }); Object.assign(state.settings, r.settings); toast('Saved', 'ok', 1200);
      if (k === 'reduced_motion') document.body.classList.toggle('reduced-motion', e.target.checked);
      if (k === 'sidebar_collapsed') document.getElementById('shell').classList.toggle('collapsed', e.target.checked);
    } catch (er) { toastErr(er); }
  });
  api('/account/notifications').then(({ notifications }) => { $('#nt').innerHTML = notifications.map((n) => `<${n.link ? `a href="${esc(n.link)}"` : 'div'} class="li">${icon(n.read_at ? 'bell' : 'info', 'sm')}<div class="grow"><b style="font-size:13.5px">${esc(n.title)}</b><div class="hint">${esc(n.body || '')}</div></div><span class="hint">${timeAgo(n.created_at)}</span></${n.link ? 'a' : 'div'}>`).join('') || '<p class="hint">No notifications.</p>';
    if (notifications.some((n) => !n.read_at)) api('/account/notifications/read', { method: 'POST', body: {} }).catch(() => {}); }).catch(() => {});
}
