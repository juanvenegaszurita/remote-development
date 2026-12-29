// Puts the day or night palette on <html> before the page is drawn (F41), so that it does not
// open in one and switch to the other. The same rule as src/theme.ts: what was chosen, or, with
// nothing chosen, the one of the device. A plain script, because the page's CSP does not allow
// an inline one.
/* global window, document, localStorage */
(function () {
  try {
    var mode = localStorage.getItem('devpod-theme');
    var dark =
      mode === 'dark' ||
      (mode !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
    var bar = document.querySelector('meta[name="theme-color"]');
    if (bar) bar.setAttribute('content', dark ? '#0f1415' : '#f7fafa');
  } catch {
    // Without storage or media queries the day palette stays.
  }
})();
