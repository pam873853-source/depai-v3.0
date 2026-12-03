import { api, icon, esc, $, fmtNum } from '../core.js';

export async function render(root) {
  let range = '7d'; const charts = [];
  root.innerHTML = `<div class="page"><div class="page-head"><div><h2>Usage Analytics</h2><p>Computed from recorded requests, runs, pushes and ZIP operations. New accounts show zeros — no sample data.</p></div>
    <div class="seg" id="rg"><button data-r="24h">24 hours</button><button data-r="7d" class="active">7 days</button><button data-r="30d">30 days</button></div></div>
    <div class="stats" id="tot"></div>
    <div class="grid2"><div class="card"><div class="card-title">Requests & agent runs</div><div class="chart-box"><canvas id="c1" aria-label="Requests chart"></canvas></div></div>
      <div class="card"><div class="card-title">Tokens</div><div class="chart-box"><canvas id="c2" aria-label="Tokens chart"></canvas></div></div></div>
    <div class="grid2"><div class="card"><div class="card-title">Model usage</div><div id="mods"></div></div><div class="card"><div class="card-title">Most active projects</div><div id="projs"></div></div></div></div>`;
  async function load() {
    const d = await api(`/analytics?range=${range}`); const t = d.totals;
    const succ = Number(t.tasks_succeeded); const fail = Number(t.tasks_failed);
    $('#tot').innerHTML = [['bolt', 'AI requests', fmtNum(t.requests)], ['chart', 'Tokens', fmtNum(t.tokens)], ['alert', 'Failed requests', fmtNum(t.failed_requests)], ['briefcase', 'Active projects', `${t.active_projects}<small class="hint" style="font-size:13px"> / ${t.total_projects}</small>`],
      ['file', 'Generated files', fmtNum(t.generated_files)], ['checkCircle', 'Task success rate', succ + fail ? `${Math.round((succ / (succ + fail)) * 100)}%` : '—'], ['github', 'GitHub pushes', t.github_pushes], ['upload', 'ZIP uploads', t.zip_uploads], ['download', 'ZIP downloads', t.zip_downloads], ['route', 'Avg latency', t.avg_latency_ms ? `${t.avg_latency_ms} ms` : '—']]
      .map(([i, k, v]) => `<div class="stat"><span class="k">${icon(i, 'sm')}${k}</span><span class="v">${v}</span></div>`).join('');
    const labels = d.series.map((s) => { const dt = new Date(s.bucket); return range === '24h' ? dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : dt.toLocaleDateString([], { month: 'short', day: 'numeric' }); });
    charts.forEach((c) => c.destroy()); charts.length = 0;
    const C = window.Chart;
    if (C) {
      const cs = getComputedStyle(document.documentElement); const v = (n) => cs.getPropertyValue(n).trim();
      C.defaults.color = v('--muted'); C.defaults.borderColor = v('--border'); C.defaults.font.family = getComputedStyle(document.body).fontFamily;
      const opts = { responsive: true, maintainAspectRatio: false, animation: document.body.classList.contains('reduced-motion') ? false : { duration: 500 }, plugins: { legend: { labels: { boxWidth: 10, boxHeight: 10 } } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } }, x: { grid: { display: false } } } };
      charts.push(new C($('#c1'), { type: 'bar', data: { labels, datasets: [{ label: 'Requests', data: d.series.map((s) => s.requests), backgroundColor: v('--blue'), borderRadius: 4 }, { label: 'Agent runs', data: d.series.map((s) => s.runs), backgroundColor: v('--dim'), borderRadius: 4 }] }, options: opts }));
      charts.push(new C($('#c2'), { type: 'line', data: { labels, datasets: [{ label: 'Tokens', data: d.series.map((s) => Number(s.tokens)), borderColor: v('--text'), backgroundColor: v('--blue-soft'), fill: true, tension: .35, pointRadius: 0 }] }, options: opts }));
    } else { $('#c1').parentElement.innerHTML = '<p class="hint">Chart library failed to load.</p>'; }
    $('#mods').innerHTML = d.models.length ? `<div class="list">${d.models.map((m) => `<div class="li"><span class="grow truncate"><b style="font-size:13.5px">${esc(m.model_name)}</b> <span class="hint">${esc(m.provider_slug)}</span></span><span class="hint">${m.requests} req · ${fmtNum(m.tokens)} tok · ${m.success_rate}% ok</span></div>`).join('')}</div>` : '<p class="hint">No model requests in this range.</p>';
    $('#projs').innerHTML = d.projects.length ? `<div class="list">${d.projects.map((p) => `<a class="li" href="#/workspace/${p.id}"><span class="grow truncate">${esc(p.name)}</span><span class="hint">${p.runs} runs · ${p.files_changed} files changed</span></a>`).join('')}</div>` : '<p class="hint">No agent activity in this range.</p>';
  }
  $('#rg').addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (!b) return; range = b.dataset.r; $('#rg').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b)); load(); });
  await load();
  let alive = true;
  window.DepaiTheme?.onChange(() => { if (alive) load(); });   // redraw charts with the new palette
  return () => { alive = false; charts.forEach((c) => c.destroy()); };
}
