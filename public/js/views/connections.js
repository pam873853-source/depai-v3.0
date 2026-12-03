import { api, icon, esc, $, $$, toast, toastErr, confirmDialog, modal, timeAgo } from '../core.js';
import { invalidateModels } from './shared.js';

const statusBadge = (c) => c.status === 'active' ? `<span class="badge ok">connected${c.last_tested_at ? ` · tested ${timeAgo(c.last_tested_at)}` : ''}</span>` : c.status === 'error' ? '<span class="badge err">error</span>' : c.status === 'untested' ? '<span class="badge warn">not tested</span>' : `<span class="badge">${esc(c.status)}</span>`;

export function credentialForm(p, cred = null) {
  const oc = p.slug === 'opencode'; const needUrl = oc || p.metadata?.requires_base_url;
  return new Promise((resolve) => {
    let saved = false;
    const m = modal({ title: `${cred ? 'Update' : 'Connect'} ${p.name}`, body: `<form class="col" style="gap:12px" id="cf">
      <div class="field"><label>Label</label><input class="input" name="label" value="${esc(cred?.label || 'default')}" maxlength="120"></div>
      ${needUrl || p.default_base_url ? `<div class="field"><label>${oc ? 'OpenCode server URL' : 'Base URL'}${needUrl ? '' : ' (optional override)'}</label><input class="input" name="base_url" value="${esc(cred?.base_url || '')}" placeholder="${esc(oc ? 'https://opencode.example.com' : p.default_base_url || 'https://api.example.com/v1')}" ${needUrl && !cred ? 'required' : ''}></div>` : ''}
      ${oc ? `<div class="field"><label>Username (optional)</label><input class="input" name="username" value="${esc(cred?.extra_config?.username || '')}" placeholder="opencode"></div>` : ''}
      <div class="field"><label>${oc ? 'Server password (OPENCODE_SERVER_PASSWORD)' : 'API key'}${cred?.has_key ? ` — stored, ends with ••••${esc(cred.key_last4 || '')}` : ''}</label>
        <input class="input" name="api_key" type="password" autocomplete="off" placeholder="${cred?.has_key ? 'Leave empty to keep the stored key' : oc ? 'Optional if the server has no password' : 'sk-…'}" ${!cred && !oc ? 'required' : ''}></div>
      <p class="hint">${icon('lock', 'sm')} Keys are encrypted with AES-256-GCM on the server and are never sent back to the browser. A saved key is only marked connected after a successful live test.</p>
      ${p.docs_url ? `<a class="hint" href="${esc(p.docs_url)}" target="_blank" rel="noopener">Provider documentation ↗</a>` : ''}<p class="hint" data-err style="color:var(--err)"></p></form>`,
      foot: `<button class="btn ghost" data-close>Cancel</button><button class="btn primary" data-save>Save & test</button>`, onClose: () => resolve(saved) });
    $('[data-save]', m.el).addEventListener('click', async (e) => {
      const f = $('#cf'); if (!f.reportValidity()) return; const d = Object.fromEntries(new FormData(f)); const b = e.currentTarget; b.disabled = true; b.innerHTML = '<span class="spinner"></span>Testing…';
      try {
        let id = cred?.id;
        if (cred) await api(`/providers/credentials/${cred.id}`, { method: 'PATCH', body: { label: d.label, ...(d.api_key ? { api_key: d.api_key } : {}), ...(d.base_url !== undefined ? { base_url: d.base_url } : {}) } });
        else id = (await api('/providers/credentials', { body: { provider: p.slug, label: d.label, api_key: d.api_key || undefined, base_url: d.base_url || undefined, username: d.username || undefined } })).id;
        const t = await api(`/providers/${p.slug}/test?credential_id=${id}`, { method: 'POST' });
        saved = true; invalidateModels();
        if (t.ok) { toast(`${p.name} connected · ${t.detail || ''}${t.models?.count != null ? ` · ${t.models.count} models` : ''}`, 'ok', 6000); m.close(); }
        else { $('[data-err]', m.body).textContent = `Saved, but the live test failed: ${t.error}`; b.disabled = false; b.textContent = 'Save & test'; }
      } catch (er) { $('[data-err]', m.body).textContent = er.message; b.disabled = false; b.textContent = 'Save & test'; }
    });
  });
}

export async function render(root) {
  root.innerHTML = `<div class="page"><div class="page-head"><div><h2>API Connections</h2><p>Bring your own keys. Only providers with a working credential make their models selectable — a key alone does not unlock every model.</p></div></div><div class="grid2" id="pv"><div class="skeleton" style="height:160px"></div><div class="skeleton" style="height:160px"></div></div></div>`;
  async function load() {
    const { providers } = await api('/providers');
    $('#pv').innerHTML = providers.map((p) => `<div class="card col" style="gap:12px" data-slug="${p.slug}">
      <div class="row"><span class="avatar" style="border-radius:10px">${icon(p.slug === 'opencode' ? 'box' : p.slug === 'custom' ? 'plug' : 'cpu', 'sm')}</span><div class="grow"><b>${esc(p.name)}</b><div class="hint">${esc(p.kind.replace('_', ' '))} · ${p.model_count} known models</div></div>
        <button class="btn sm ${p.credentials.length ? '' : 'primary'}" data-add>${icon('plus', 'sm')}${p.credentials.length ? 'Add key' : 'Connect'}</button></div>
      ${p.shared_available ? `<div class="hint">${icon('info', 'sm')} The instance administrator provides a shared key for this provider.</div>` : ''}
      ${p.credentials.map((c) => `<div class="li" data-cred="${c.id}" style="flex-wrap:wrap"><div class="grow" style="min-width:160px"><div class="row" style="gap:8px"><b style="font-size:13.5px">${esc(c.label)}</b>${statusBadge(c)}</div>
          <div class="hint mono">${c.has_key ? `••••${esc(c.key_last4 || '')}` : 'no key'}${c.base_url ? ` · ${esc(c.base_url)}` : ''}</div>${c.last_error ? `<div class="hint" style="color:var(--err)">${esc(c.last_error.slice(0, 200))}</div>` : ''}</div>
        <div class="row" style="gap:2px"><button class="btn ghost sm" data-test>${icon('refresh', 'sm')}Test</button><button class="btn ghost icon-btn sm" data-edit aria-label="Edit">${icon('edit', 'sm')}</button><button class="btn ghost icon-btn sm" data-del aria-label="Delete">${icon('trash', 'sm')}</button></div></div>`).join('')}
    </div>`).join('');
    $('#pv')._p = providers;
  }
  $('#pv').addEventListener('click', async (e) => {
    const card = e.target.closest('[data-slug]'); if (!card) return; const p = $('#pv')._p.find((x) => x.slug === card.dataset.slug);
    const credEl = e.target.closest('[data-cred]'); const cred = credEl && p.credentials.find((c) => c.id === credEl.dataset.cred);
    try {
      if (e.target.closest('[data-add]')) { if (await credentialForm(p)) load(); }
      if (e.target.closest('[data-edit]')) { if (await credentialForm(p, cred)) load(); }
      if (e.target.closest('[data-test]')) { const b = e.target.closest('[data-test]'); b.innerHTML = '<span class="spinner"></span>'; const t = await api(`/providers/${p.slug}/test?credential_id=${cred.id}`, { method: 'POST' }); invalidateModels();
        t.ok ? toast(`${p.name}: ${t.detail || 'connected'} (${t.latency_ms} ms)`, 'ok') : toast(`${p.name}: ${t.error}`, 'err', 7000); load(); }
      if (e.target.closest('[data-del]')) { if (!(await confirmDialog('Remove credential', `Delete the "${cred.label}" key for ${p.name}? Its models will no longer be selectable.`, { confirm: 'Delete', danger: true }))) return; await api(`/providers/credentials/${cred.id}`, { method: 'DELETE' }); invalidateModels(); toast('Removed', 'ok'); load(); }
    } catch (er) { toastErr(er); }
  });
  await load();
}
