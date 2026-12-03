import { api, icon, esc, $, toast, toastErr, timeAgo, fmtBytes } from '../core.js';
import { go } from '../app.js';
import { upload, pickFiles, downloadZip, previewExport, pickProject } from './shared.js';

export async function render(root) {
  const cfg = await api('/public/config').catch(() => ({}));
  const lim = cfg.limits || {};
  root.innerHTML = `<div class="page"><div class="page-head"><div><h2>ZIP Manager</h2><p>Upload a project archive or download any project as a clean ZIP.</p></div>
    <button class="btn" id="exportBtn">${icon('download')}Download a project</button></div>
    <div class="grid2"><div class="card col" style="gap:14px"><div class="card-title">Upload ZIP</div>
      <div class="drop" id="drop" tabindex="0" role="button" aria-label="Choose ZIP file">${icon('upload', 'lg')}<b>Drop a .zip here or click to choose</b><span class="hint">Max ${lim.zip_upload_mb || '—'} MB upload · ${lim.zip_extracted_mb || '—'} MB extracted · ${lim.zip_max_entries || '—'} entries</span></div>
      <div class="field"><label for="zn">Project name (optional)</label><input class="input" id="zn" maxlength="120" placeholder="Defaults to the ZIP file name"></div>
      <div id="prog" class="hidden col" style="gap:6px"><div class="row between"><span class="hint" id="progT">Uploading…</span><span class="hint" id="progP">0%</span></div><div class="progress"><i id="progBar"></i></div></div>
      <div id="result"></div></div>
      <div class="card col" style="gap:10px"><div class="card-title">Security checks</div><div class="list">
        ${[['shield', 'ZIP Slip / path traversal blocked', 'Entries with ../, absolute paths or drive letters are rejected'], ['link', 'Symlinks are skipped', 'Symbolic links inside archives are never extracted'], ['alert', 'ZIP-bomb protection', 'Compression ratio, total size and entry count limits'], ['lock', 'Nothing is executed', 'Files are stored and analysed only. You decide what to run.'], ['eye', 'Secrets stay private', '.env and key files are excluded from downloads']]
          .map(([i, t, d]) => `<div class="li">${icon(i)}<div><b style="font-size:14px">${t}</b><div class="hint">${d}</div></div></div>`).join('')}</div></div></div>
    <div class="tabs"><button class="tab active" data-t="up">Upload history</button><button class="tab" data-t="down">Download history</button></div>
    <div class="table-wrap" id="hist"></div></div>`;
  const drop = $('#drop');
  const choose = async () => { const [f] = await pickFiles({ accept: '.zip,application/zip' }); if (f) doUpload(f); };
  drop.addEventListener('click', choose); drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); }); drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) doUpload(f); });
  async function doUpload(f) {
    if (!/\.zip$/i.test(f.name)) return toast('Only .zip files are accepted', 'err');
    if (lim.zip_upload_mb && f.size > lim.zip_upload_mb * 1048576) return toast(`File is ${fmtBytes(f.size)}; limit is ${lim.zip_upload_mb} MB`, 'err');
    $('#prog').classList.remove('hidden'); $('#result').innerHTML = ''; $('#progT').textContent = `Uploading ${f.name}…`;
    const fd = new FormData(); fd.append('file', f); if ($('#zn').value.trim()) fd.append('name', $('#zn').value.trim());
    try {
      const r = await upload('/projects/import-zip', fd, (p) => { $('#progBar').style.width = `${p * 100}%`; $('#progP').textContent = `${Math.round(p * 100)}%`; if (p >= 1) $('#progT').textContent = 'Validating & extracting safely…'; });
      $('#prog').classList.add('hidden');
      const a = r.analysis;
      $('#result').innerHTML = `<div class="result-card"><div class="row">${icon('checkCircle')}<b>Extracted ${r.extracted} files</b>${r.skipped.length ? `<span class="badge warn">${r.skipped.length} skipped</span>` : ''}</div>
        <div class="hint">Language: ${esc(a.primary_language || 'n/a')} · Frameworks: ${esc(a.frameworks.join(', ') || 'none')} · Scripts: ${esc(Object.keys(a.scripts || {}).join(', ') || 'none')}</div>
        ${r.skipped.length ? `<details><summary class="hint" style="cursor:pointer">Skipped entries</summary><div class="tree-pre" style="max-height:140px;margin-top:6px">${esc(r.skipped.map((s) => `${s.path || s.name} — ${s.reason}`).join('\n'))}</div></details>` : ''}
        <div class="tree-pre">${esc(a.tree)}</div>
        <div class="row wrap"><a class="btn sm primary" href="#/workspace/${r.project_id}?tab=editor">${icon('code', 'sm')}Open workspace</a><a class="btn sm" href="#/chat/new?project=${r.project_id}">${icon('bot', 'sm')}Ask agent about it</a></div></div>`;
      loadHist('up');
    } catch (e) { $('#prog').classList.add('hidden'); $('#result').innerHTML = `<div class="banner" style="border-color:rgba(242,139,130,.35);background:var(--err-soft);color:var(--err)">${icon('alert')}<span>${esc(e.message)}</span></div>`; loadHist('up'); }
  }
  $('#exportBtn').addEventListener('click', async () => { const p = await pickProject('Download which project?'); if (p) previewExport(p.id); });
  let tab = 'up';
  root.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (!b) return; tab = b.dataset.t; root.querySelectorAll('.tabs .tab').forEach((x) => x.classList.toggle('active', x === b)); loadHist(tab); });
  async function loadHist(t = tab) {
    const el = $('#hist'); el.innerHTML = '<div class="skeleton" style="height:80px;margin:12px"></div>';
    try {
      const r = await api('/account/zip-history');
      if (t === 'up') el.innerHTML = r.uploads.length ? `<table class="t"><thead><tr><th>File</th><th>Status</th><th>Size</th><th>Extracted</th><th>Project</th><th>When</th></tr></thead><tbody>${r.uploads.map((u) => `<tr><td>${esc(u.file_name)}</td><td><span class="badge ${u.status === 'extracted' ? 'ok' : u.status === 'rejected' ? 'err' : ''}">${esc(u.status)}</span>${u.rejection_reason ? `<div class="hint">${esc(u.rejection_reason)}</div>` : ''}</td><td>${fmtBytes(u.size_bytes)}</td><td>${u.extracted_count ?? 0}/${u.entry_count ?? 0}${u.skipped_count ? ` <span class="hint">(${u.skipped_count} skipped)</span>` : ''}</td><td>${u.project_id ? `<a href="#/workspace/${u.project_id}">${esc(u.project_name || 'open')}</a>` : '—'}</td><td class="hint">${timeAgo(u.created_at)}</td></tr>`).join('')}</tbody></table>` : '<p class="hint" style="padding:14px">No uploads yet.</p>';
      else el.innerHTML = r.downloads.length ? `<table class="t"><thead><tr><th>File</th><th>Files</th><th>Size</th><th>Excluded</th><th>Project</th><th>When</th><th></th></tr></thead><tbody>${r.downloads.map((d) => `<tr><td>${esc(d.file_name)}</td><td>${d.file_count}</td><td>${fmtBytes(d.size_bytes)}</td><td>${d.excluded_count}</td><td>${esc(d.project_name || '—')}</td><td class="hint">${timeAgo(d.created_at)}</td><td>${d.project_id ? `<button class="btn ghost sm" data-dl="${d.project_id}">${icon('download', 'sm')}Again</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="hint" style="padding:14px">No downloads yet.</p>';
    } catch (e) { el.innerHTML = `<p class="hint" style="padding:14px">${esc(e.message)}</p>`; }
  }
  $('#hist').addEventListener('click', (e) => { const b = e.target.closest('[data-dl]'); if (b) downloadZip(b.dataset.dl).then(() => loadHist('down')); });
  loadHist('up');
}
