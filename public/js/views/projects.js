import { api, icon, esc, $, toast, toastErr, confirmDialog, promptDialog, timeAgo, fmtBytes } from '../core.js';
import { go, setTopRight } from '../app.js';
import { menu, downloadZip, previewExport, pushDialog, linkRepoDialog, runBadge } from './shared.js';

export async function render(root) {
  setTopRight(`<a class="btn sm primary" href="#/builder">${icon('plus', 'sm')}New project</a>`);
  root.innerHTML = `<div class="page"><div class="page-head"><div><h2>Projects</h2><p>Every workspace you or the agent created.</p></div>
    <div class="row wrap"><input class="input" id="q" placeholder="Filter…" style="width:220px" aria-label="Filter projects"><label class="row hint"><input type="checkbox" id="arch"> Show archived</label></div></div>
    <div class="table-wrap"><table class="t"><thead><tr><th>Name</th><th>Stack</th><th>Files</th><th>GitHub</th><th>Last run</th><th>Activity</th><th></th></tr></thead><tbody id="tb"></tbody></table></div></div>`;
  let rows = [];
  async function load() {
    $('#tb').innerHTML = '<tr><td colspan="7"><div class="skeleton" style="height:60px"></div></td></tr>';
    try { rows = (await api(`/projects?archived=${$('#arch').checked}`)).projects; draw(); } catch (e) { $('#tb').innerHTML = `<tr><td colspan="7" class="hint">${esc(e.message)}</td></tr>`; }
  }
  function draw() {
    const f = $('#q').value.toLowerCase();
    const list = rows.filter((p) => !f || p.name.toLowerCase().includes(f));
    $('#tb').innerHTML = list.map((p) => `<tr data-id="${p.id}"><td><a href="#/workspace/${p.id}" class="row" style="gap:8px">${icon('folder', 'sm')}<span class="truncate" style="max-width:260px">${esc(p.name)}</span></a>${p.status === 'archived' ? '<span class="badge">archived</span>' : ''}</td>
      <td class="hint">${esc([p.language, p.framework].filter(Boolean).join(' · ') || '—')}</td><td>${p.total_files} <span class="hint">${fmtBytes(p.total_bytes)}</span></td>
      <td class="hint">${p.github_full_name ? `${esc(p.github_full_name)}${p.last_push_at ? `<div>pushed ${timeAgo(p.last_push_at)}</div>` : ''}` : '—'}</td><td>${p.last_run_status ? runBadge(p.last_run_status) : '—'}</td><td class="hint">${timeAgo(p.last_activity_at)}</td>
      <td><button class="btn ghost icon-btn sm" data-m aria-label="Actions">${icon('more', 'sm')}</button></td></tr>`).join('')
      || `<tr><td colspan="7"><div class="empty">${icon('briefcase', 'lg')}<p>No projects.</p><a class="btn primary sm" href="#/builder">Create one</a></div></td></tr>`;
  }
  $('#q').addEventListener('input', draw); $('#arch').addEventListener('change', load);
  $('#tb').addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]'); if (!b) return; const p = rows.find((x) => x.id === b.closest('tr').dataset.id);
    const act = (fn) => async () => { try { await fn(); } catch (er) { toastErr(er); } };
    menu(b, [
      { label: 'Open workspace', icon: 'code', run: () => go(`workspace/${p.id}`) }, { label: 'Chat with project', icon: 'chat', run: () => go(`chat/new?project=${p.id}`) },
      { label: 'Download ZIP', icon: 'download', run: () => downloadZip(p.id, p.slug) }, { label: 'Preview ZIP', icon: 'eye', run: () => previewExport(p.id) },
      p.github_full_name ? { label: 'Push to GitHub', icon: 'github', run: () => pushDialog(p) } : { label: 'Connect GitHub repo', icon: 'github', run: () => linkRepoDialog(p, load) }, '-',
      { label: 'Rename', icon: 'edit', run: act(async () => { const n = await promptDialog('Rename project', { label: 'Name', value: p.name }); if (!n) return; await api(`/projects/${p.id}`, { method: 'PATCH', body: { name: n } }); load(); }) },
      { label: 'Duplicate', icon: 'copy', run: act(async () => { await api(`/projects/${p.id}/duplicate`, { method: 'POST' }); toast('Duplicated', 'ok'); load(); }) },
      { label: p.status === 'archived' ? 'Unarchive' : 'Archive', icon: 'box', run: act(async () => { await api(`/projects/${p.id}`, { method: 'PATCH', body: { status: p.status === 'archived' ? 'active' : 'archived' } }); load(); }) },
      { label: 'Delete', icon: 'trash', run: act(async () => { if (!(await confirmDialog('Delete project', `Permanently delete "${p.name}", its files, versions and runs? This cannot be undone.`, { confirm: 'Delete', danger: true }))) return; await api(`/projects/${p.id}`, { method: 'DELETE' }); toast('Project deleted', 'ok'); load(); }) },
    ], { align: 'right' });
  });
  load();
}
