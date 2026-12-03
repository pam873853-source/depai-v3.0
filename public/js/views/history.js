import { api, icon, esc, $, toast, toastErr, confirmDialog, promptDialog, timeAgo } from '../core.js';
import { setTopRight } from '../app.js';

export async function render(root) {
  setTopRight(`<a class="btn sm primary" href="#/chat/new">${icon('plus', 'sm')}New chat</a>`);
  root.innerHTML = `<div class="page"><div class="page-head"><div><h2>Chat History</h2><p>Search, rename, pin or delete conversations.</p></div></div>
    <input class="input" id="q" placeholder="Search conversations…" style="max-width:420px" aria-label="Search">
    <div class="table-wrap"><table class="t"><thead><tr><th>Title</th><th>Project</th><th>Model</th><th>Messages</th><th>Last activity</th><th></th></tr></thead><tbody id="tb"></tbody></table></div></div>`;
  let timer;
  async function load() {
    const tb = $('#tb'); tb.innerHTML = '<tr><td colspan="6"><div class="skeleton" style="height:60px"></div></td></tr>';
    try {
      const { conversations } = await api(`/conversations?search=${encodeURIComponent($('#q').value)}`);
      tb.innerHTML = conversations.map((c) => `<tr data-id="${c.id}"><td><a href="#/chat/${c.id}" class="row" style="gap:8px">${c.is_pinned ? `<span style="color:var(--warn)">${icon('star', 'sm')}</span>` : icon('chat', 'sm')}<span class="truncate" style="max-width:360px">${esc(c.title)}</span></a></td>
        <td class="hint">${esc(c.project_name || '—')}</td><td class="hint">${esc(c.model_name || 'Auto')}</td><td>${c.message_count}</td><td class="hint">${timeAgo(c.last_message_at)}</td>
        <td><div class="row" style="gap:2px;justify-content:flex-end"><button class="btn ghost icon-btn sm" data-a="pin" aria-label="Pin">${icon('star', 'sm')}</button><button class="btn ghost icon-btn sm" data-a="rename" aria-label="Rename">${icon('edit', 'sm')}</button><button class="btn ghost icon-btn sm" data-a="del" aria-label="Delete">${icon('trash', 'sm')}</button></div></td></tr>`).join('')
        || `<tr><td colspan="6"><div class="empty">${icon('history', 'lg')}<p>No conversations${$('#q').value ? ' match your search' : ' yet'}.</p><a class="btn primary sm" href="#/chat/new">Start a chat</a></div></td></tr>`;
      tb._data = conversations;
    } catch (e) { tb.innerHTML = `<tr><td colspan="6" class="hint">${esc(e.message)}</td></tr>`; }
  }
  $('#q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  $('#tb').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return; const id = b.closest('tr').dataset.id; const c = $('#tb')._data.find((x) => x.id === id);
    try {
      if (b.dataset.a === 'pin') { await api(`/conversations/${id}`, { method: 'PATCH', body: { is_pinned: !c.is_pinned } }); }
      if (b.dataset.a === 'rename') { const t = await promptDialog('Rename conversation', { label: 'Title', value: c.title }); if (!t) return; await api(`/conversations/${id}`, { method: 'PATCH', body: { title: t } }); toast('Renamed', 'ok'); }
      if (b.dataset.a === 'del') { if (!(await confirmDialog('Delete conversation', `Delete "${c.title}" and all its messages? Projects are kept.`, { confirm: 'Delete', danger: true }))) return; await api(`/conversations/${id}`, { method: 'DELETE' }); toast('Deleted', 'ok'); }
      load();
    } catch (er) { toastErr(er); }
  });
  load();
}
