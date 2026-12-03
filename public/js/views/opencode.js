import { api, icon, esc, $, toast, toastErr, timeAgo } from '../core.js';
import { state } from '../app.js';
import { credentialForm } from './connections.js';
import { invalidateModels } from './shared.js';

export async function render(root) {
  root.innerHTML = `<div class="page" style="max-width:1000px"><div class="page-head"><div><h2>OpenCode</h2><p>Connect a running <a href="https://opencode.ai/docs/server/" target="_blank" rel="noopener" style="color:var(--blue)">opencode serve</a> instance. DEPAI lists only the models that server actually exposes and can delegate agent runs to it.</p></div></div>
    <div class="card col" id="oc" style="gap:14px"><div class="skeleton" style="height:120px"></div></div>
    <div class="card col" style="gap:4px"><div class="card-title">Engine</div>
      <div class="set-row"><div><b>Default agent engine</b><small>DEPAI engine uses its own tool loop + sandbox. OpenCode engine sends the task to your OpenCode server session.</small></div>
        <div class="seg" id="eng"><button data-e="depai">DEPAI</button><button data-e="opencode">OpenCode</button></div></div></div>
    <div class="card col" style="gap:8px"><div class="card-title">How to run an OpenCode server</div>
      <pre class="tree-pre">npm i -g opencode-ai
export OPENCODE_SERVER_PASSWORD='choose-a-strong-password'
opencode serve --hostname 0.0.0.0 --port 4096
# expose it over HTTPS (reverse proxy / tunnel), then paste the URL + password above</pre>
      <p class="hint">Model access depends on the providers configured inside OpenCode (its own auth / API keys). Having an OpenCode key does not grant every model — DEPAI shows exactly what <code>/config/providers</code> returns.</p></div></div>`;
  const drawEng = () => $('#eng').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.e === (state.settings.default_engine || 'depai')));
  drawEng();
  $('#eng').addEventListener('click', async (e) => { const b = e.target.closest('[data-e]'); if (!b) return; try { await api('/account/settings', { method: 'PATCH', body: { default_engine: b.dataset.e } }); state.settings.default_engine = b.dataset.e; drawEng(); toast('Default engine updated', 'ok'); } catch (er) { toastErr(er); } });
  async function load() {
    const { providers } = await api('/providers'); const p = providers.find((x) => x.slug === 'opencode'); const c = p.credentials[0];
    const { models } = await api('/models'); const ocModels = models.filter((m) => m.provider_slug === 'opencode');
    $('#oc').innerHTML = `<div class="row wrap between"><div class="row"><span class="avatar" style="border-radius:10px">${icon('box', 'sm')}</span><div><b>OpenCode Server</b><div class="hint">${c ? `${esc(c.base_url || 'server default')} · ${c.status === 'active' ? '<span style="color:var(--ok)">connected</span>' : esc(c.status)}${c.last_tested_at ? ` · tested ${timeAgo(c.last_tested_at)}` : ''}` : p.shared_available ? 'Using the server-wide OPENCODE_BASE_URL' : 'Not connected'}</div></div></div>
      <div class="row wrap">${c ? `<button class="btn" data-test>${icon('refresh', 'sm')}Test connection</button><button class="btn" data-edit>${icon('edit', 'sm')}Edit</button>` : `<button class="btn primary" data-add>${icon('plug', 'sm')}Connect OpenCode</button>`}${c || p.shared_available ? `<button class="btn" data-sync>${icon('refresh', 'sm')}Sync models</button>` : ''}</div></div>
      ${c?.last_error ? `<div class="banner" style="border-color:rgba(242,139,130,.35);background:var(--err-soft);color:var(--err)">${icon('alert')}<span>${esc(c.last_error)}</span></div>` : ''}
      <div><b style="font-size:13.5px">Models exposed by this server (${ocModels.length})</b><div class="list" style="margin-top:6px">${ocModels.map((m) => `<div class="li"><span class="mono grow truncate" style="font-size:12.5px;min-width:0">${esc(m.model_id)}</span><span class="grow hint hide-sm">${esc(m.display_name)}</span>${m.supports_tools ? '<span class="badge blue">tools</span>' : ''}</div>`).join('') || '<p class="hint">No models synced yet. Connect and test the server.</p>'}</div></div>`;
    $('#oc').onclick = async (e) => {
      try {
        if (e.target.closest('[data-add]')) { if (await credentialForm(p)) load(); }
        if (e.target.closest('[data-edit]')) { if (await credentialForm(p, c)) load(); }
        if (e.target.closest('[data-test]')) { const t = await api(`/providers/opencode/test?credential_id=${c.id}`, { method: 'POST' }); t.ok ? toast(`OpenCode: ${t.detail} (${t.latency_ms} ms)`, 'ok') : toast(`OpenCode: ${t.error}`, 'err', 7000); invalidateModels(); load(); }
        if (e.target.closest('[data-sync]')) { const r = await api('/providers/opencode/refresh-models', { method: 'POST' }); toast(`Synced ${r.count ?? ''} models`, 'ok'); invalidateModels(); load(); }
      } catch (er) { toastErr(er); }
    };
  }
  load().catch((e) => { $('#oc').innerHTML = `<p class="hint">${esc(e.message)}</p>`; });
}
