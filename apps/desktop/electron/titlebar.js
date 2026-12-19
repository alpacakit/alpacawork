/** macOS keeps its native traffic lights over a page-painted title bar. */
export const hiddenTitlebar = platform => platform === 'darwin';

/** BrowserWindow frame options for the platform. Other platforms keep their native frame. */
export function titlebarOptions(platform) {
  return hiddenTitlebar(platform) ? { titleBarStyle: 'hidden' } : {};
}

/** Marks a trusted desktop page before paint so its stylesheet reserves the drag strip. */
export function markHiddenTitlebar(platform) {
  if (!hiddenTitlebar(platform)) return;
  const mark = () => {
    const root = document.documentElement;
    if (!root) return false;
    root.dataset.desktopTitlebar = 'hidden';
    return true;
  };
  if (mark()) return;
  const observer = new MutationObserver(() => { if (mark()) observer.disconnect(); });
  observer.observe(document, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', () => { mark(); observer.disconnect(); }, { once: true });
}
