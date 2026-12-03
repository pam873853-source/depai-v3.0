import { $, icon, renderMarkdown, esc, goBack, mountBackButtons } from './core.js';

const SECTIONS = [
  ['getting-started', 'Getting Started'], ['ai-agent', 'How to Use AI Agent'], ['opencode-setup', 'OpenCode Setup'],
  ['ai-model-configuration', 'AI Model Configuration', 'ai-models'], ['github-integration', 'GitHub Integration'],
  ['project-builder', 'Project Builder'], ['zip-upload-guide', 'ZIP Upload Guide', 'zip-upload'],
  ['zip-download-guide', 'ZIP Download Guide', 'zip-download'], ['api-configuration', 'API Configuration'],
  ['database-setup', 'Database Setup'], ['deployment-guide', 'Deployment Guide'], ['troubleshooting', 'Troubleshooting'],
];

$('#logo').innerHTML = icon('logo');
let backFallback = '/';
mountBackButtons(document, backFallback);
// Header back button: use the real fallback (app when signed in) at click time.
$('#backBtn').dataset.fallback = '/';
const toc = $('#toc'), doc = $('#doc');
toc.insertAdjacentHTML('beforeend', SECTIONS.map(([id, t]) => `<a href="#${id}" data-id="${id}">${esc(t)}</a>`).join(''));
$('#tocBtn').addEventListener('click', () => { const o = toc.classList.toggle('open'); $('#tocBtn').setAttribute('aria-expanded', String(o)); });
toc.addEventListener('click', (e) => { if (e.target.closest('a')) toc.classList.remove('open'); });

function waitLibs() {
  return new Promise((r) => { const t0 = Date.now(); (function c() { if ((window.marked && window.DOMPurify) || Date.now() - t0 > 4000) r(); else setTimeout(c, 40); })(); });
}

async function load() {
  await waitLibs();
  const texts = await Promise.all(SECTIONS.map(async ([id, , file]) => {
    try { const r = await fetch(`/docs/${file || id}.md`); if (!r.ok) throw new Error(r.status); return await r.text(); }
    catch (e) { return `# ${id}\n\nCould not load this section (${e.message}).`; }
  }));
  doc.innerHTML = SECTIONS.map(([id, title], i) => {
    const prev = SECTIONS[i - 1], next = SECTIONS[i + 1];
    return `<section id="${id}">
      <div class="sec-nav"><button type="button" class="btn ghost sm back-btn" data-back aria-label="Kembali">${icon('arrowLeft', 'sm')}<span class="lbl">Kembali</span></button><span class="crumb">Docs / ${esc(title)}</span></div>
      <div class="md">${renderMarkdown(texts[i])}</div>
      <div class="sec-foot">
        ${prev ? `<a class="btn sm" href="#${prev[0]}">${icon('chevronLeft', 'sm')}${esc(prev[1])}</a>` : ''}
        ${next ? `<a class="btn sm" href="#${next[0]}">${esc(next[1])}${icon('chevronRight', 'sm')}</a>` : ''}
        <a class="btn ghost sm" href="#top" data-top>${icon('arrowUp', 'sm')}Ke atas</a>
      </div></section>`;
  }).join('');
  mountBackButtons(doc);
  doc.querySelectorAll('[data-back]').forEach((b) => { b.dataset.fallback = backFallback; });
  doc.addEventListener('click', (e) => { if (e.target.closest('[data-top]')) { e.preventDefault(); scrollTo({ top: 0 }); history.replaceState(null, '', location.pathname); } });
  doc.querySelectorAll('a[href^="#"], a[href^="/"]').forEach((a) => { a.removeAttribute('target'); a.removeAttribute('rel'); });
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  const links = new Map([...toc.querySelectorAll('a')].map((a) => [a.dataset.id, a]));
  const io = new IntersectionObserver((ents) => {
    for (const e of ents) if (e.isIntersecting) { links.forEach((a) => a.classList.remove('on')); links.get(e.target.id)?.classList.add('on'); }
  }, { rootMargin: '-20% 0px -70% 0px' });
  doc.querySelectorAll('section').forEach((s) => io.observe(s));
}
fetch('/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json()).then((d) => {
  if (!d.authenticated) { $('#appLink').textContent = 'Sign in'; $('#appLink').href = '/auth'; return; }
  backFallback = '/app';
  document.querySelectorAll('[data-back]').forEach((b) => { b.dataset.fallback = '/app'; });
}).catch(() => {});
load();
