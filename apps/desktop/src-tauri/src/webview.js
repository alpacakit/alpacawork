(() => {
  if (window.top !== window || !['http:', 'https:'].includes(location.protocol)) return;

  const invoke = (command, args) => window.__TAURI__.core.invoke(command, args);
  Object.defineProperty(window, 'alpacaworkDesktop', {
    value: Object.freeze({
      openConnectionSettings: locale => invoke('open_connection_settings', {
        locale,
        dark: document.documentElement.dataset.theme === 'dark',
      }),
    }),
  });

  // The server sets theme-color before React paints and updates it on theme changes.
  const system = matchMedia('(prefers-color-scheme: dark)');
  let applied;
  const syncBackground = () => {
    const theme = [...document.querySelectorAll('meta[name="theme-color"]')]
      .find(meta => !meta.media || matchMedia(meta.media).matches);
    const hex = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(theme?.content ?? '');
    if (!hex || applied === hex[0]) return;
    applied = hex[0];
    const rgb = hex.slice(1).map(channel => Number.parseInt(channel, 16));
    void invoke('set_window_background', { rgb }).catch(error => console.error(error));
  };
  document.addEventListener('DOMContentLoaded', () => {
    new MutationObserver(syncBackground).observe(document.head, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['content', 'media'],
    });
    system.addEventListener('change', syncBackground);
    syncBackground();
  }, { once: true });
})();
