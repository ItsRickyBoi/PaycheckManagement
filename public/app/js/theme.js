(function () {
  function resolveTheme() {
    try {
      var saved = localStorage.getItem('theme');
      if (saved === 'light' || saved === 'dark') return saved;
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
        return 'light';
      }
    } catch (_e) {
      // ignore storage errors
    }
    return 'dark';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
  }

  applyTheme(resolveTheme());

  window.AppTheme = {
    get: function () {
      return document.documentElement.getAttribute('data-theme') || 'dark';
    },
    set: function (next) {
      var t = next === 'light' ? 'light' : 'dark';
      applyTheme(t);
      try {
        localStorage.setItem('theme', t);
      } catch (_e) {
        // ignore
      }
      window.dispatchEvent(new CustomEvent('themechange', { detail: { theme: t } }));
    },
    toggle: function () {
      var cur = window.AppTheme.get();
      window.AppTheme.set(cur === 'dark' ? 'light' : 'dark');
    },
  };
})();
