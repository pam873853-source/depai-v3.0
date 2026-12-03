import { api, icon, esc, $, $$, toast, toastErr } from '../core.js';
import { go } from '../app.js';
import { modelPicker } from './shared.js';

const TYPES = [
  ['web', 'Website / Landing page', 'globe', 'HTML, CSS, JS or a framework of your choice'], ['webapp', 'Web application', 'grid', 'Full-stack app with UI, API and database'],
  ['api', 'REST / GraphQL API', 'plug', 'Backend service with routes, validation and tests'], ['cli', 'CLI tool', 'terminal', 'Command-line utility with argument parsing'],
  ['bot', 'Bot / Automation', 'bot', 'Discord/Telegram bot, scraper-free automations, cron jobs'], ['lib', 'Library / Package', 'package', 'Reusable module with docs and tests'],
  ['mobile', 'Mobile (React Native/Flutter)', 'cpu', 'Cross-platform mobile app scaffold'], ['other', 'Something else', 'sparkle', 'Describe anything — the structure adapts to your request'],
];

export async function render(root) {
  let type = 'webapp'; let model = null;
  root.innerHTML = `<div class="page" style="max-width:980px"><div class="page-head"><div><h2>Project Builder</h2><p>Describe the project. DEPAI creates a real workspace, plans the folder structure for your stack, writes the files, runs install/build/test in the sandbox and packages a ZIP.</p></div></div>
    <div class="card col" style="gap:18px">
      <div class="field"><label>Project type</label><div class="grid3" id="types" style="gap:10px">${TYPES.map(([k, l, i, d]) => `<button type="button" class="card pad-sm" data-k="${k}" style="text-align:left;cursor:pointer;display:flex;gap:10px;align-items:flex-start">${icon(i)}<span><b style="font-size:14px">${l}</b><br><span class="hint">${d}</span></span></button>`).join('')}</div></div>
      <div class="form-grid"><div class="field"><label for="pn">Project name</label><input class="input" id="pn" maxlength="120" placeholder="my-awesome-app"></div>
        <div class="field"><label for="stack">Preferred stack (optional)</label><input class="input" id="stack" placeholder="e.g. Next.js + Tailwind + PostgreSQL"></div></div>
      <div class="field"><label for="desc">What should it do?</label><textarea class="textarea" id="desc" rows="6" placeholder="Features, pages, data models, integrations, constraints…"></textarea></div>
      <div class="row wrap"><label class="row" style="font-size:14px"><input type="checkbox" id="tests" checked> Include tests</label><label class="row" style="font-size:14px"><input type="checkbox" id="readme" checked> README & setup docs</label><label class="row" style="font-size:14px"><input type="checkbox" id="docker"> Dockerfile</label></div>
      <div class="row wrap between"><div class="row wrap"><span class="hint">Model:</span><button class="btn sm" id="mBtn">${icon('cpu', 'sm')}<span>Auto (smart routing)</span>${icon('chevronDown', 'sm')}</button>
        <select class="input" id="engine" style="width:auto;height:34px"><option value="depai">DEPAI engine</option><option value="opencode">OpenCode engine</option></select></div>
        <div class="row"><button class="btn" id="emptyBtn">${icon('folder')}Create empty project</button><button class="btn primary" id="buildBtn">${icon('bolt')}Build with AI Agent</button></div></div>
    </div></div>`;
  const drawTypes = () => $$('#types [data-k]').forEach((b) => { b.style.borderColor = b.dataset.k === type ? 'var(--blue-line)' : ''; b.style.background = b.dataset.k === type ? 'var(--blue-soft)' : ''; b.setAttribute('aria-pressed', b.dataset.k === type); });
  $('#types').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) { type = b.dataset.k; drawTypes(); } }); drawTypes();
  $('#mBtn').addEventListener('click', (e) => modelPicker(e.currentTarget, { selected: model?.id, onPick: (m) => { model = m; $('#mBtn span').textContent = m ? m.display_name : 'Auto (smart routing)'; } }));
  const name = () => $('#pn').value.trim() || ($('#desc').value.trim().split(/\s+/).slice(0, 5).join(' ') || 'New project');
  $('#emptyBtn').addEventListener('click', async () => {
    try { const { project } = await api('/projects', { body: { name: name(), description: $('#desc').value.trim() } }); toast('Project created', 'ok'); go(`workspace/${project.id}?tab=editor`); } catch (e) { toastErr(e); }
  });
  $('#buildBtn').addEventListener('click', async (e) => {
    const desc = $('#desc').value.trim(); if (desc.length < 10) { toast('Describe the project in a bit more detail (10+ characters).', 'err'); $('#desc').focus(); return; }
    const b = e.currentTarget; b.disabled = true; b.innerHTML = '<span class="spinner"></span>Creating…';
    try {
      const t = TYPES.find((x) => x[0] === type);
      const { project } = await api('/projects', { body: { name: name(), description: desc } });
      const { conversation } = await api('/conversations', { body: { title: `Build: ${name()}`, project_id: project.id, mode: 'agent', model_id: model?.id ?? null } });
      const prompt = `Build a new ${t[1]} project named "${name()}".${$('#stack').value.trim() ? `\nPreferred stack: ${$('#stack').value.trim()}.` : ''}\n\nRequirements:\n${desc}\n\nDeliverables:\n- A clean, conventional folder structure for this stack (decide it from the requirements; do not force a template).\n- Complete, working source code — no placeholders or TODO stubs.\n${$('#tests').checked ? '- Automated tests, and run them.\n' : ''}${$('#readme').checked ? '- README.md with setup, environment variables and run instructions.\n' : ''}${$('#docker').checked ? '- A production Dockerfile.\n' : ''}- Install dependencies and run build/tests in the sandbox if available; fix any errors you find.\n- Start with update_plan and keep it updated.`;
      sessionStorage.setItem(`depai_autosend_${conversation.id}`, JSON.stringify({ prompt, engine: $('#engine').value, model_id: model?.id ?? null }));
      go(`chat/${conversation.id}`);
    } catch (er) { toastErr(er); b.disabled = false; b.innerHTML = `${icon('bolt')}Build with AI Agent`; }
  });
}
