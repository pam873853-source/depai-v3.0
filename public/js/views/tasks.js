import { api, icon, esc, $, toast, toastErr, confirmDialog, timeAgo } from '../core.js';
import { runBadge } from './shared.js';

const ST = ['todo', 'in_progress', 'done', 'failed', 'cancelled'];
export async function render(root) {
  root.innerHTML = `<div class="page"><div class="page-head"><div><h2>Tasks</h2><p>Your own tasks plus the plan steps agents create. Agent runs are listed below.</p></div></div>
    <form class="card row wrap" id="nf" style="gap:10px"><input class="input grow" id="nt" placeholder="New task title…" maxlength="300" required style="min-width:200px"><select class="input" id="np" style="width:auto"><option value="">No project</option></select><button class="btn primary" type="submit">${icon('plus')}Add task</button></form>
    <div class="table-wrap"><table class="t"><thead><tr><th>Task</th><th>Project</th><th>Source</th><th>Status</th><th>Updated</th><th></th></tr></thead><tbody id="tb"></tbody></table></div>
    <h3 style="font-size:16px">Agent runs</h3><div class="table-wrap"><table class="t"><thead><tr><th>Prompt</th><th>Project</th><th>Model</th><th>Status</th><th>Steps</th><th>Started</th></tr></thead><tbody id="rb"></tbody></table></div></div>`;
  api('/projects').then(({ projects }) => { $('#np').innerHTML += projects.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join(''); }).catch(() => {});
  async function load() {
    try {
      const { tasks } = await api('/account/tasks');
      $('#tb').innerHTML = tasks.map((t) => `<tr data-id="${t.id}"><td>${esc(t.title)}</td><td class="hint">${esc(t.project_name || '—')}</td><td class="hint">${t.agent_run_id ? 'agent plan' : 'you'}</td>
        <td><select class="input" data-s style="height:30px;width:auto;font-size:13px">${ST.map((s) => `<option ${s === t.status ? 'selected' : ''}>${s}</option>`).join('')}</select></td><td class="hint">${timeAgo(t.updated_at || t.created_at)}</td>
        <td><button class="btn ghost icon-btn sm" data-d aria-label="Delete">${icon('trash', 'sm')}</button></td></tr>`).join('') || '<tr><td colspan="6" class="hint" style="padding:16px">No tasks yet.</td></tr>';
      const { runs } = await api('/runs');
      $('#rb').innerHTML = runs.map((r) => `<tr><td><span class="truncate" style="max-width:380px;display:inline-block" title="${esc(r.prompt)}">${esc(r.prompt)}</span>${r.error ? `<div class="hint" style="color:var(--err)">${esc(r.error.slice(0, 160))}</div>` : ''}</td><td>${r.project_id ? `<a href="#/workspace/${r.project_id}">${esc(r.project_name || 'open')}</a>` : '—'}</td><td class="hint">${esc(r.model || r.engine)}</td><td>${runBadge(r.status)}</td><td>${r.step_count}</td><td class="hint">${timeAgo(r.created_at)}</td></tr>`).join('') || '<tr><td colspan="6" class="hint" style="padding:16px">No agent runs yet.</td></tr>';
    } catch (e) { toastErr(e); }
  }
  $('#nf').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/account/tasks', { body: { title: $('#nt').value.trim(), project_id: $('#np').value || null } }); $('#nt').value = ''; load(); } catch (er) { toastErr(er); } });
  $('#tb').addEventListener('change', async (e) => { const s = e.target.closest('[data-s]'); if (!s) return; try { await api(`/account/tasks/${s.closest('tr').dataset.id}`, { method: 'PATCH', body: { status: s.value } }); toast('Updated', 'ok', 1200); } catch (er) { toastErr(er); } });
  $('#tb').addEventListener('click', async (e) => { const d = e.target.closest('[data-d]'); if (!d) return; if (!(await confirmDialog('Delete task', 'Delete this task?', { confirm: 'Delete', danger: true }))) return; try { await api(`/account/tasks/${d.closest('tr').dataset.id}`, { method: 'DELETE' }); load(); } catch (er) { toastErr(er); } });
  load();
}
