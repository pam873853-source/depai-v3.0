import { icon, $, $$, esc, api, initReveal } from './core.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const hydrateIcons = (root = document) => $$('i[data-i]', root).forEach((el) => { el.outerHTML = icon(el.dataset.i); });
hydrateIcons();
$('#yr').textContent = new Date().getFullYear();

/* Navbar */
const nav = $('#nav');
const onScroll = () => nav.classList.toggle('scrolled', scrollY > 8);
addEventListener('scroll', onScroll, { passive: true }); onScroll();
const menu = $('#mobileMenu'); const tog = $('#navToggle');
tog.addEventListener('click', () => { const o = menu.classList.toggle('open'); tog.setAttribute('aria-expanded', o); tog.innerHTML = icon(o ? 'x' : 'menu'); });
$$('a', menu).forEach((a) => a.addEventListener('click', () => { menu.classList.remove('open'); tog.innerHTML = icon('menu'); tog.setAttribute('aria-expanded', 'false'); }));
const links = $$('.nav-links a[href^="#"]');
const secIO = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) links.forEach((l) => l.classList.toggle('active', l.getAttribute('href') === '#' + e.target.id)); }), { rootMargin: '-45% 0px -50% 0px' });
['home', 'features', 'models', 'how', 'pricing'].forEach((id) => { const s = document.getElementById(id); if (s) secIO.observe(s); });

/* Session-aware CTAs (real session check) */
api('/auth/me', { allow401: true }).then((me) => {
  if (!me?.authenticated) return;
  $$('[data-auth-cta]').forEach((el) => { el.innerHTML = `<a class="btn primary" href="/app">Open Dashboard</a>`; });
  $$('[data-start]').forEach((a) => (a.href = '/app#/chat'));
}).catch(() => {});

initReveal();

/* ---------------- Hero demo (illustrative animation, labelled DEMO) ---------------- */
const STEPS = ['Analyzing requirements', 'Selecting AI model', 'Planning project structure', 'Creating folders', 'Writing source files', 'Running tests', 'Fixing errors', 'Preparing ZIP archive', 'Project completed'];
const USER = 'Buatkan saya website REST API Management menggunakan Node.js.';
const AI = 'Saya akan menganalisis kebutuhan proyek.';
const body = $('#demoBody');
let demoToken = 0; let demoVisible = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, reduce ? 0 : ms));
async function typeInto(el, text, speed, tok) {
  el.innerHTML = '<span></span><span class="caret"></span>'; const s = el.firstChild;
  for (let i = 0; i < text.length; i++) { if (tok !== demoToken) return false; s.textContent += text[i]; await sleep(speed + Math.random() * speed); }
  el.lastChild.remove(); return true;
}
async function runDemo() {
  const tok = ++demoToken;
  body.innerHTML = '';
  const u = document.createElement('div'); u.className = 'bubble user'; body.append(u);
  if (!(await typeInto(u, USER, 22, tok))) return;
  await sleep(450); if (tok !== demoToken) return;
  const a = document.createElement('div'); a.className = 'bubble ai'; body.append(a);
  if (!(await typeInto(a, AI, 18, tok))) return;
  const steps = document.createElement('div'); steps.className = 'steps'; body.append(steps);
  steps.innerHTML = STEPS.map((s) => `<div class="step"><span class="st"></span><span>${esc(s)}</span></div>`).join('');
  const els = [...steps.children];
  for (let i = 0; i < els.length; i++) {
    if (tok !== demoToken) return;
    const el = els[i]; el.classList.add('show', 'active'); el.firstChild.innerHTML = '<span class="spinner"></span>';
    await sleep(i === els.length - 1 ? 300 : 650 + Math.random() * 350); if (tok !== demoToken) return;
    el.classList.remove('active'); el.classList.add('done'); el.firstChild.innerHTML = icon('check', 'sm');
  }
  const z = document.createElement('div'); z.className = 'demo-zip'; z.innerHTML = `${icon('zip')}<span class="grow">rest-api-management.zip</span><span class="badge ok">ready</span>`;
  body.append(z); requestAnimationFrame(() => z.classList.add('show'));
  await sleep(3800);
  if (tok === demoToken && demoVisible) runDemo();
}
new IntersectionObserver(([e]) => {
  demoVisible = e.isIntersecting;
  if (e.isIntersecting) runDemo(); else demoToken++; // restart each time it re-enters view
}, { threshold: 0.3 }).observe($('#demo'));

/* ---------------- Workflow diagram ---------------- */
const NODES = [
  ['chat', 'User Prompt', 'Your request'], ['bot', 'DEPAI AI Agent', 'Orchestrator'], ['box', 'OpenCode Engine', 'Optional engine'], ['route', 'AI Model Router', 'Task · capability · cost'],
  ['cpu', 'Selected AI Model', 'Best available match'], ['brain', 'Planning & Reasoning', 'update_plan'], ['code', 'Coding Workspace', 'Files & editor'], ['terminal', 'Terminal & File System', 'Isolated sandbox'],
  ['wrench', 'Testing & Debugging', 'Run · read · fix'], ['github', 'GitHub Repository', 'Reviewed push'], ['checkCircle', 'Project Completed', 'Summary + ZIP'],
];
const MODELS = ['Claude', 'GPT', 'Gemini', 'DeepSeek', 'Qwen', 'Mistral', 'Llama', 'OpenCode'];
const flow = $('#flow');
// Snake order on 4 columns: row0 L→R, row1 R→L, row2 L→R
function layout() {
  const cols = innerWidth <= 560 ? 1 : innerWidth <= 960 ? 2 : 4;
  return NODES.map((_, i) => { const r = Math.floor(i / cols); const c = i % cols; return { r, c: r % 2 ? cols - 1 - c : c }; });
}
function renderFlow() {
  const pos = layout();
  flow.innerHTML = `<svg class="lines" aria-hidden="true"><path class="base" id="flowBase"/><path class="flowline" id="flowPath"/>
    ${[0, 1, 2].map((k) => `<circle class="pkt" r="3.5"><animateMotion dur="9s" begin="${k * 3}s" repeatCount="indefinite" rotate="auto"><mpath href="#flowPath"/></animateMotion></circle>`).join('')}</svg>` +
    NODES.map(([ic, t, s], i) => `<div class="fnode ${i === NODES.length - 1 ? 'final' : ''}" style="grid-row:${pos[i].r + 1};grid-column:${pos[i].c + 1}" data-n="${i}">
      <span class="n">${String(i + 1).padStart(2, '0')}</span><span class="ic">${icon(ic)}</span><span><b>${t}</b><small>${s}</small></span></div>`).join('') +
    `<div class="models-strip" style="grid-row:${Math.max(...pos.map((p) => p.r)) + 2}">${MODELS.map((m) => `<span class="mchip" data-m="${m}"><span class="dot ok"></span>${m}</span>`).join('')}</div>`;
  requestAnimationFrame(drawLines);
}
function drawLines() {
  const box = flow.getBoundingClientRect();
  const pts = $$('.fnode', flow).map((n) => { const r = n.getBoundingClientRect(); return [r.left - box.left + r.width / 2, r.top - box.top + r.height / 2]; });
  if (!pts.length) return;
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]; const [x1, y1] = pts[i];
    if (Math.abs(y1 - y0) < 2) d += ` L${x1},${y1}`;
    else { const my = (y0 + y1) / 2; d += ` C${x0},${my} ${x1},${my} ${x1},${y1}`; }
  }
  $('#flowBase').setAttribute('d', d); $('#flowPath').setAttribute('d', d);
}
let flowTimer = null; let active = 0;
function tick() {
  const nodes = $$('.fnode', flow); nodes.forEach((n, i) => n.classList.toggle('on', i === active));
  const chips = $$('.mchip', flow); chips.forEach((c) => c.classList.remove('sel'));
  if (active === 3 || active === 4) chips[Math.floor(Math.random() * chips.length)]?.classList.add('sel');
  active = (active + 1) % NODES.length;
}
renderFlow();
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(renderFlow, 120); });
new IntersectionObserver(([e]) => {
  clearInterval(flowTimer);
  if (e.isIntersecting) { active = 0; drawLines(); tick(); if (!reduce) flowTimer = setInterval(tick, 900); }
}, { threshold: 0.2 }).observe(flow);

/* ---------------- Pricing (from the database) ---------------- */
api('/public/plans').then(({ plans }) => {
  const el = $('#plans');
  if (!plans.length) { el.innerHTML = '<p class="muted">No plans configured.</p>'; return; }
  el.innerHTML = plans.map((p, i) => `<div class="plan reveal ${p.code === 'pro' ? 'hl' : ''}" style="--d:${i * 0.06}s">
    <div class="row between"><h3>${esc(p.name)}</h3>${p.code === 'pro' ? '<span class="badge blue">Popular</span>' : ''}</div>
    <div class="price">${p.price_cents ? `$${(p.price_cents / 100).toFixed(0)}` : 'Free'}<small>${p.price_cents ? ` / ${esc(p.billing_interval)}` : ''}</small></div>
    <p class="muted" style="font-size:14.5px">${esc(p.description)}</p>
    <ul>${(p.features || []).map((f) => `<li>${icon('check', 'sm')}${esc(f)}</li>`).join('')}<li>${icon('check', 'sm')}ZIP upload up to ${p.max_upload_mb} MB</li></ul>
    <a class="btn ${p.code === 'pro' ? 'primary' : ''}" href="/auth?view=register">${p.price_cents ? 'Get Started' : 'Start Free'}</a>
    ${p.price_cents ? '<p class="hint">Paid plans are activated by the instance administrator; no payment gateway is bundled.</p>' : ''}
  </div>`).join('');
  initReveal(el);
}).catch(() => { $('#plans').innerHTML = '<p class="muted">Pricing is temporarily unavailable.</p>'; });
