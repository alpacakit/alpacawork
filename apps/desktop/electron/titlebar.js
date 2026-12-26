/** Room for the macOS traffic lights, which stay over the page once the native title bar is hidden. */
const height = 28;

const hidden = platform => platform === 'darwin';

/** Height the title bar drawn over the page takes from its top. */
export function titlebarHeight(platform) {
  return hidden(platform) ? height : 0;
}

/** BrowserWindow frame options for the platform. Other platforms keep their native frame. */
export function titlebarOptions(platform) {
  return hidden(platform) ? { titleBarStyle: 'hidden' } : {};
}

/**
 * Draws the hidden title bar from the preload: a strip in the page's ground that moves the window. The page only keeps
 * its content below `--desktop-titlebar-height` (the web UI's `--screen-top`), so a window can be moved whatever the
 * connected server's page knows. The strip reads `--bg` and `--layer-bar` from the web UI and `--bg` from the first-run
 * page, so renaming either there turns it transparent or misplaces it.
 */
export function drawTitlebar(platform, webFrame) {
  if (!hidden(platform)) return;
  // The document takes neither a style nor an element before this.
  document.addEventListener('DOMContentLoaded', () => {
    webFrame.insertCSS(`
      :root { --desktop-titlebar-height: ${height}px; }
      [data-desktop-titlebar] {
        position: fixed;
        inset: 0 0 auto;
        z-index: var(--layer-bar, 10);
        height: ${height}px;
        background: var(--bg);
        -webkit-app-region: drag;
        user-select: none;
      }
    `);
    const strip = document.createElement('div');
    strip.dataset.desktopTitlebar = '';
    strip.setAttribute('aria-hidden', 'true');
    document.body.append(strip);
  }, { once: true });
}
