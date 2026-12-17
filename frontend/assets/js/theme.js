// Apply the Dashboard preference before styles load.
(() => {
  function restoreTheme() {
    let theme;
    try { theme = localStorage.getItem('themePreference'); } catch (_) { /* storage unavailable */ }
    if (theme !== 'dark' && theme !== 'light') theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
  }
  restoreTheme();
  window.addEventListener('storage', (e) => { if (e.key === 'themePreference') restoreTheme(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) restoreTheme(); });
})();
