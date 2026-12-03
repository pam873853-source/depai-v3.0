import { api, icon, esc, $, toast, toastErr, modal, confirmDialog, fmtCtx } from '../core.js';
import { state } from '../app.js';
import { capBadges, invalidateModels } from './shared.js';

export async function render(root) {
  root.innerHTML = `<div class="page"><div class="page-head"><div><h2>AI Models</h2><p>Only models from providers with a verified connection are shown as active. Refresh to pull the live model list from each provider.</p></div>
    <div class="row wrap"><button class="btn" id="custom">${icon('plus')}Custom model ID</button><a class="btn" href="#/connections">${icon('plug')}Custom provider endpoint</a><button class="btn primary" id="refresh">${icon('refresh')}Refresh models</button></div></div>
    <div class="row wrap"><input class="input" id="q" placeholder="Search by name, provider or model ID…" style="max-width:380px" aria-label="Search"><div class="seg" id="flt"><button class="active" data-f="all">All</button><button data-f="fav">Favorites</button><button data-f="recent">Recent</button><button data-f="tools">Tool calling</button><button data-f="vision">Vision</button></div>
      <label class="row hint"><input type="checkbox" id="showAll"> Include not-connected providers</label></div>
    <div class="table-wrap"><table class="t"><thead><tr><th></th><th>Model</th><th>Provider</th><th>Model ID</th><th>Context</th><th>Capabilities</th><th>Status</th><th></th></tr></thead><tbody id="tb"></tbody></table></div><p class="hint" id="cnt"></p></div>`;
  let data; let f = 'all';
  async function load() {
    $('#tb').innerHTML = '<tr><td colspan="8"><div class="skeleton" style="height:80px"></div></td></tr>';
    try { data = await api(`/models?connected=${!$('#showAll').checked}`); draw(); } catch (e) { $('#tb').innerHTML = `<tr><td colspan="8" class="hint">${esc(e.message)}</td></tr>`; }
  }
  function draw() {
    const s = $('#q').value.toLowerCase();
    let ms = data.models.filter((m) => !s || `${m.display_name} ${m.model_id} ${m.provider_name}`.toLowerCase().includes(s));
    if (f === 'fav') ms = ms.filter((m) => m.is_favorite); if (f === 'recent') ms = data.recent.map((id) => ms.find((m) => m.id === id)).filter(Boolean);
    if (f === 'tools') ms = ms.filter((m) => m.supports_tools); if (f === 'vision') ms = ms.filter((m) => m.supports_vision);
    $('#cnt').textContent = `${ms.length} shown · ${data.total} total`;
    $('#tb').innerHTML = ms.slice(0, 500).map((m) => `<tr data-id="${m.id}"><td><button class="btn ghost icon-btn sm" data-fav aria-label="Favorite" style="color:${m.is_favorite ? 'var(--warn)' : 'var(--dim)'}">${icon('star', 'sm')}</button></td>
      <td><b style="font-size:13.5px">${esc(m.display_name)}</b>${m.owner_user_id ? ' <span class="badge">custom</span>' : ''}${data.default_model_id === m.id ? ' <span class="badge blue">default</span>' : ''}</td><td class="hint">${esc(m.provider_name)}</td>
      <td class="mono" style="font-size:12px">${esc(m.model_id)}</td><td>${fmtCtx(m.context_window)}</td><td><div class="row wrap" style="gap:4px">${capBadges(m)}</div></td>
      <td>${m.connected ? '<span class="badge ok">available</span>' : '<span class="badge">provider not connected</span>'}</td>
      <td><div class="row" style="gap:2px;justify-content:flex-end">${m.connected ? `<button class="btn ghost sm" data-def>${data.default_model_id === m.id ? 'Unset default' : 'Set default'}</button>` : ''}${m.owner_user_id ? `<button class="btn ghost icon-btn sm" data-del aria-label="Delete">${icon('trash', 'sm')}</button>` : ''}</div></td></tr>`).join('')
      || `<tr><td colspan="8"><div class="empty">${icon('cpu', 'lg')}<p>${data.total ? 'No models match.' : 'No connected models. Connect a provider (OpenRouter, OpenAI, Anthropic, Gemini, OpenCode, …) then press Refresh.'}</p>${data.total ? '' : '<a class="btn primary sm" href="#/connections">Connect a provider</a>'}</div></td></tr>`;
  }
  $('#q').addEventListener('input', draw); $('#showAll').addEventListener('change', load);
  $('#flt').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (!b) return; f = b.dataset.f; $('#flt').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b)); draw(); });
  $('#tb').addEventListener('click', async (e) => {
    const tr = e.target.closest('tr[data-id]'); if (!tr) return; const m = data.models.find((x) => x.id === tr.dataset.id);
    try {
      if (e.target.closest('[data-fav]')) { await api(`/models/${m.id}/favorite`, { body: { favorite: !m.is_favorite } }); m.is_favorite = !m.is_favorite; invalidateModels(); draw(); }
      if (e.target.closest('[data-def]')) { const v = data.default_model_id === m.id ? null : m.id; await api('/account/settings', { method: 'PATCH', body: { default_model_id: v } }); data.default_model_id = v; state.settings.default_model_id = v; toast(v ? `${m.display_name} is now your default model` : 'Default cleared — Auto routing', 'ok'); draw(); }
      if (e.target.closest('[data-del]')) { if (!(await confirmDialog('Delete custom model', `Remove ${m.model_id}?`, { confirm: 'Delete', danger: true }))) return; await api(`/models/custom/${m.id}`, { method: 'DELETE' }); invalidateModels(); load(); }
    } catch (er) { toastErr(er); }
  });
  $('#refresh').addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true; b.innerHTML = '<span class="spinner"></span>Refreshing…';
    try { const { results } = await api('/models/refresh', { method: 'POST' });
      if (!results.length) toast('No connected providers to refresh. Add a key under API Connections.', 'info');
      results.forEach((r) => r.ok ? toast(`${r.provider}: ${r.count ?? r.upserted ?? ''} models synced`, 'ok') : toast(`${r.provider}: ${r.error}`, 'err', 7000)); invalidateModels(); await load(); }
    catch (er) { toastErr(er); } b.disabled = false; b.innerHTML = `${icon('refresh')}Refresh models`;
  });
  $('#custom').addEventListener('click', async () => {
    const { providers } = await api('/providers');
    const m = modal({ title: 'Add custom model ID', body: `<form class="col" style="gap:12px" id="mf"><div class="field"><label>Provider</label><select class="input" name="provider">${providers.map((p) => `<option value="${p.slug}">${esc(p.name)}${p.credentials.some((c) => c.status === 'active') || p.shared_available ? '' : ' (not connected)'}</option>`).join('')}</select></div>
      <div class="field"><label>Model ID (exactly as the provider expects)</label><input class="input mono" name="model_id" required placeholder="e.g. anthropic/claude-sonnet-4.5"></div>
      <div class="field"><label>Display name</label><input class="input" name="display_name"></div><div class="field"><label>Context window (tokens)</label><input class="input" name="context_window" type="number" min="1"></div>
      <label class="row"><input type="checkbox" name="supports_tools" checked> Supports tool calling</label><label class="row"><input type="checkbox" name="supports_vision"> Supports vision</label>
      <p class="hint">The model becomes selectable only if its provider has a working connection. Calls fail with a clear error if the ID is not valid at the provider.</p></form>`,
      foot: `<button class="btn ghost" data-close>Cancel</button><button class="btn primary" data-ok>Add model</button>` });
    $('[data-ok]', m.el).addEventListener('click', async () => {
      const fm = $('#mf'); if (!fm.reportValidity()) return; const d = new FormData(fm);
      try { await api('/models/custom', { body: { provider: d.get('provider'), model_id: d.get('model_id').trim(), display_name: d.get('display_name').trim() || undefined, context_window: d.get('context_window') ? Number(d.get('context_window')) : undefined, supports_tools: d.get('supports_tools') === 'on', supports_vision: d.get('supports_vision') === 'on' } });
        toast('Custom model added', 'ok'); m.close(); invalidateModels(); load(); } catch (er) { toastErr(er); }
    });
  });
  load();
}
