/* Locks page zoom on every device. Viewport meta handles Android/most browsers; this covers
   iOS Safari (ignores user-scalable=no), double-tap zoom, trackpad pinch and Ctrl/Cmd +/-/wheel. */
(() => {
  const stop = (e) => { if (e.cancelable) e.preventDefault(); };
  // iOS pinch gestures
  ['gesturestart', 'gesturechange', 'gestureend'].forEach((t) => document.addEventListener(t, stop, { passive: false }));
  // multi-finger pinch on touch screens
  document.addEventListener('touchmove', (e) => { if (e.touches.length > 1 || (e.scale && e.scale !== 1)) stop(e); }, { passive: false });
  // double-tap zoom
  let last = 0;
  document.addEventListener('touchend', (e) => {
    const now = Date.now();
    if (now - last < 300 && !e.target.closest('input, textarea, select, [contenteditable], .monaco-editor')) stop(e);
    last = now;
  }, { passive: false });
  // trackpad pinch / Ctrl+wheel (desktop)
  window.addEventListener('wheel', (e) => { if (e.ctrlKey || e.metaKey) stop(e); }, { passive: false });
  // Ctrl/Cmd + '+', '-', '=', '0'
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && ['+', '-', '=', '_', '0'].includes(e.key)) stop(e);
  });
})();
