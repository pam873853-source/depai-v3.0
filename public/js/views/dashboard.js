import { api, icon, esc, $, timeAgo, fmtNum } from '../core.js';
import { state } from '../app.js';
import { runBadge } from './shared.js';

export async function render(root) {
  const u = state.user;
  root.innerHTML = `<div class="page"><div class="page-head"><div><h2>Welcome${u.display_name ? `, ${esc(u.display_name.split(' ')[0])}` : ''}</h2><p>Everything below comes from your real account data.</p></div>
    <div class="row wrap"><a class="btn" href="#/builder">${icon('layers')}Project Builder</a><a class="btn primary" href="#/agent">${icon('bot')}Start AI Agent</a></div></div>
    <div class="stats" id="stats">${'<div class="skeleton" style="height:92px"></div>'.repeat(5)}</div>
    <div class="grid2"><div class="card"><div class="card-title">Setup checklist</div><div class="list checklist" id="check"><div class="skeleton" style="height:160px"></div></div></div>
      <div class="card"><div class="row between"><div class="card-title">Recent agent runs</div><a class="hint" href="#/tasks">All</a></div><div class="list" id="runs"></div></div></div>
    <div class="grid2"><div class="card"><div class="row between"><div class="card-title">Recent projects</div><a class="hint" href="#/projects">All</a></div><div class="list" id="projs"></div></div>
      <div class="card"><div class="row between"><div class="card-title">Recent chats</div><a class="hint" href="#/history">All</a></div><div class="list" id="chats"></div></div></div></div>`;
  const [d, st, prov, gh] = await Promise.all([api('/analytics/dashboard'), api('/status').catch(() => null), api('/providers').catch(() => ({ providers: [] })), api('/github/status').catch(() => ({}))]);
  const s = d.stats;
  $('#stats').innerHTML = [['briefcase', 'Projects', s.projects], ['chat', 'Conversations', s.conversations], ['bot', 'Active runs', s.active_runs], ['bolt', 'Requests (24h)', s.requests_24h], ['chart', 'Tokens (24h)', fmtNum(s.tokens_24h)]]
    .map(([i, k, v]) => `<div class="stat"><span class="k">${icon(i, 'sm')}${k}</span><span class="v">${v}</span></div>`).join('');
  const connected = prov.providers.filter((p) => p.credentials.some((c) => c.status === 'active') || p.shared_available);
  const verified = prov.providers.some((p) => p.credentials.some((c) => c.status === 'active' && c.last_tested_at));
  const items = [
    [state.user.email_verified, 'Verify your e-mail', '#/security'],
    [connected.length > 0, connected.length ? `AI provider connected (${connected.map((p) => p.name).join(', ')})` : 'Connect an AI provider or OpenCode server', '#/connections'],
    [verified, 'Test a provider connection', '#/connections'],
    [gh.connected && gh.valid, gh.connected ? `GitHub connected as @${gh.login}` : gh.configured ? 'Connect GitHub' : 'GitHub OAuth is not configured on this server', '#/github'],
    [st?.sandbox?.configured, st?.sandbox?.configured ? `Execution sandbox ready (${st.sandbox.provider})` : 'Execution sandbox not configured (terminal disabled)', '#/docs'],
    [s.projects > 0, 'Create your first project', '#/builder'],
  ];
  $('#check').innerHTML = items.map(([ok, t, href]) => `<a class="li ${ok ? 'ok' : ''}" href="${href}">${icon(ok ? 'checkCircle' : 'info')}<span class="grow">${esc(t)}</span>${icon('chevronRight', 'sm')}</a>`).join('');
  const empty = (t) => `<p class="hint" style="padding:10px 0">${t}</p>`;
  $('#runs').innerHTML = d.recent_runs.map((r) => `<a class="li" href="#/workspace/${r.project_id}">${runBadge(r.status)}<span class="grow truncate">${esc(r.prompt)}</span><span class="hint">${timeAgo(r.created_at)}</span></a>`).join('') || empty('No agent runs yet.');
  $('#projs').innerHTML = d.recent_projects.map((p) => `<a class="li" href="#/workspace/${p.id}">${icon('folder')}<div class="grow" style="min-width:0"><div class="truncate">${esc(p.name)}</div><div class="hint">${esc(p.language || 'empty')} · ${p.total_files} files${p.github_full_name ? ` · ${esc(p.github_full_name)}` : ''}</div></div><span class="hint">${timeAgo(p.last_activity_at)}</span></a>`).join('') || empty('No projects yet.');
  $('#chats').innerHTML = d.recent_conversations.map((c) => `<a class="li" href="#/chat/${c.id}">${icon('chat')}<span class="grow truncate">${esc(c.title)}</span><span class="hint">${timeAgo(c.last_message_at)}</span></a>`).join('') || empty('No conversations yet.');
}
