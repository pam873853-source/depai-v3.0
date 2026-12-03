/* DEPAI V3.0 — theme manager: "system" | "dark" | "light".
 * Loaded synchronously in <head> (before CSS paints) so there is no flash of the wrong theme.
 * The choice is stored in localStorage and, when signed in, also in the account preferences. */
(function () {
  var KEY = 'depai_theme';
  var MODES = ['system', 'dark', 'light'];
  var LABELS = { system: 'Sistem', dark: 'Gelap', light: 'Terang' };
  var ICONS = {
    system: '<svg viewBox="0 0 24 24" class="icon sm" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
    dark: '<svg viewBox="0 0 24 24" class="icon sm" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>',
    light: '<svg viewBox="0 0 24 24" class="icon sm" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  };
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  var listeners = [];
  var root = document.documentElement;

  function pref() { try { var v = localStorage.getItem(KEY); return MODES.indexOf(v) >= 0 ? v : 'system'; } catch (e) { return 'system'; } }
  function resolve(p) { return p === 'system' ? (mq && mq.matches ? 'light' : 'dark') : p; }

  function apply(p) {
    var t = resolve(p);
    root.setAttribute('data-theme', t);
    root.setAttribute('data-theme-pref', p);
    root.style.colorScheme = t;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'light' ? '#FAFAFA' : '#090909');
    var hl = document.querySelector('link[href*="highlight.js"][href*="/styles/"]');
    if (hl) hl.setAttribute('href', hl.getAttribute('href').replace(/github(-dark)?\.min\.css$/, t === 'light' ? 'github.min.css' : 'github-dark.min.css'));
    syncSwitches(p);
    for (var i = 0; i < listeners.length; i++) { try { listeners[i](t, p); } catch (e) {} }
  }

  function set(p, opts) {
    if (MODES.indexOf(p) < 0) return;
    try { localStorage.setItem(KEY, p); } catch (e) {}
    apply(p);
    if (!(opts && opts.silent)) {
      try { window.dispatchEvent(new CustomEvent('depai:theme-pref', { detail: p })); } catch (e) {}
    }
  }

  function syncSwitches(p) {
    var els = document.querySelectorAll('[data-theme-switch] button[data-mode]');
    for (var i = 0; i < els.length; i++) {
      var on = els[i].getAttribute('data-mode') === p;
      els[i].classList.toggle('on', on);
      els[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  /** Render a 3-way switch inside every [data-theme-switch] element. */
  function mount(scope) {
    var hosts = (scope || document).querySelectorAll('[data-theme-switch]:not([data-ready])');
    for (var i = 0; i < hosts.length; i++) {
      var h = hosts[i]; var compact = h.hasAttribute('data-compact');
      h.setAttribute('data-ready', '');
      h.classList.add('theme-switch');
      h.setAttribute('role', 'group');
      h.setAttribute('aria-label', 'Tema tampilan');
      h.innerHTML = MODES.map(function (m) {
        return '<button type="button" data-mode="' + m + '" title="Mode ' + LABELS[m] + '" aria-label="Mode ' + LABELS[m] + '">' + ICONS[m] + (compact ? '' : '<span>' + LABELS[m] + '</span>') + '</button>';
      }).join('');
      h.addEventListener('click', function (e) {
        var b = e.target.closest ? e.target.closest('button[data-mode]') : null;
        if (b) set(b.getAttribute('data-mode'));
      });
    }
    syncSwitches(pref());
  }

  if (mq) {
    var onOs = function () { if (pref() === 'system') apply('system'); };
    if (mq.addEventListener) mq.addEventListener('change', onOs); else if (mq.addListener) mq.addListener(onOs);
  }
  // Keep several open tabs in sync.
  window.addEventListener('storage', function (e) { if (e.key === KEY) apply(pref()); });

  window.DepaiTheme = {
    get: pref, resolved: function () { return resolve(pref()); }, set: set, mount: mount,
    onChange: function (fn) { listeners.push(fn); }, labels: LABELS,
  };

  apply(pref());
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { apply(pref()); mount(); });
  else mount();
})();
