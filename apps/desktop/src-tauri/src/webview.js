(() => {
  if (window.top !== window || !['http:', 'https:'].includes(location.protocol)) return;

  const invoke = (command, args) => window.__TAURI__.core.invoke(command, args);
  const reloadWarnings = {
    en: 'Reload this page? Unsaved changes may be lost.',
    ja: 'このページを再読み込みしますか？ 保存していない入力が失われることがあります。',
    es: '¿Volver a cargar esta página? Es posible que se pierdan los cambios sin guardar.',
    pt: 'Recarregar esta página? Alterações não salvas podem ser perdidas.',
    zh: '要重新加载此页面吗？未保存的更改可能会丢失。',
  };
  const reconnectWarnings = {
    en: 'Switch the connection? Drafts and attachments on this page may be left behind.',
    ja: '接続先を切り替えますか？ この画面の下書きや添付を引き継げないことがあります。',
    es: '¿Cambiar la conexión? Es posible que los borradores y archivos adjuntos de esta página no se conserven.',
    pt: 'Mudar a conexão? Os rascunhos e anexos desta página podem não ser mantidos.',
    zh: '要切换连接吗？此页面的草稿和附件可能无法保留。',
  };
  function localizedWarning(warnings) {
    const language = (document.documentElement.lang || navigator.language).split('-')[0].toLowerCase();
    return Object.prototype.hasOwnProperty.call(warnings, language) ? warnings[language] : warnings.en;
  }

  function connectionChangeWarning() {
    // Older servers cannot describe their pending work, so ask on their behalf.
    let warning = localizedWarning(reconnectWarnings);
    window.dispatchEvent(new CustomEvent('alpacawork:connection-change-warning', {
      detail: text => { if (typeof text === 'string') warning = text; },
    }));
    return warning;
  }

  let checking = false;
  let offered;
  let timer;
  async function checkLocalConnection(retry = false) {
    if (checking) return;
    checking = true;
    clearTimeout(timer);
    let result;
    try {
      result = await invoke('probe_local_connection');
    } catch (error) {
      console.error(error);
    } finally {
      checking = false;
    }
    if (result?.status === 'moved') {
      if (retry || offered !== result.url) {
        offered = result.url;
        const target = new URL(result.url);
        target.pathname = location.pathname;
        target.search = location.search;
        target.hash = location.hash;
        const warning = connectionChangeWarning();
        if (!warning || window.confirm(warning)) location.replace(target.href);
      }
    } else if (result?.status === 'serving') {
      offered = undefined;
    }
    if (result && result.status !== 'inactive') {
      timer = setTimeout(checkLocalConnection, 5000);
    }
  }

  Object.defineProperty(window, 'alpacaworkDesktop', {
    value: Object.freeze({
      connectionChangeWarning,
      requestReload: () => {
        if (offered) {
          void checkLocalConnection(true);
          return;
        }
        // Let the page protect its drafts. Ask first if it cannot report
        // whether it is safe to lose the current document.
        const request = new Event('alpacawork:reload', { cancelable: true });
        if (window.dispatchEvent(request) && window.confirm(localizedWarning(reloadWarnings))) location.reload();
      },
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
  // The page names light or dark only when the person chose one; anything else, another page included, follows the OS.
  // On macOS, forcing the title bar also forces the page's prefers-color-scheme, so the applied theme is never sent.
  let themeUpdate = Promise.resolve();
  const syncTheme = () => {
    // Read the latest choice when each update is sent and let a later event recover from a failed request.
    themeUpdate = themeUpdate.then(() => {
      const choice = document.documentElement.dataset.themeChoice;
      const theme = choice === 'light' || choice === 'dark' ? choice : null;
      return invoke('set_window_theme', { theme });
    }).catch(error => console.error('Could not apply the window theme', error));
  };
  document.addEventListener('DOMContentLoaded', () => {
    new MutationObserver(syncTheme).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme-choice'],
    });
    window.addEventListener('pageshow', syncTheme);
    window.addEventListener('focus', syncTheme);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') syncTheme();
    });
    syncTheme();
    new MutationObserver(syncBackground).observe(document.head, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['content', 'media'],
    });
    system.addEventListener('change', syncBackground);
    syncBackground();
    if (location.protocol === 'http:' && location.hostname === '127.0.0.1') {
      timer = setTimeout(checkLocalConnection, 5000);
      window.addEventListener('online', () => void checkLocalConnection());
    }
  }, { once: true });
})();
