import { titlebarHeight } from './titlebar.js';
import { findBarChannels as channels } from './find-bar-channels.js';

const width = 340;
const height = 44;
const gap = 8;

/**
 * Chromium's own text search for a window's page, with the small bar Electron leaves to the app. The bar is a view of its
 * own over the page, so the search never matches what is typed into it and the page keeps its layout.
 */
export function createFindBar(window, { createView, url, text, fault }) {
  const page = window.webContents;
  let bar;
  let open = false;
  let query = '';

  function place() {
    const [contentWidth] = window.getContentSize();
    bar.setBounds({
      x: Math.max(gap, contentWidth - width - gap * 2), y: titlebarHeight(process.platform) + gap,
      width: Math.min(width, contentWidth - gap * 2), height,
    });
  }

  function search(value) {
    query = value;
    // Electron's `findNext` starts a new search; without it the call moves through the current one.
    if (query) page.findInPage(query, { findNext: true });
    else {
      page.stopFindInPage('clearSelection');
      bar.webContents.send(channels.result, null);
    }
  }

  function step(forward) {
    if (open && query) page.findInPage(query, { forward });
    else show();
  }

  function close() {
    if (!open) return;
    open = false;
    window.contentView.removeChildView(bar);
    page.stopFindInPage('keepSelection');
    page.focus();
  }

  function create() {
    bar = createView();
    bar.setBorderRadius(10);
    const contents = bar.webContents;
    contents.on('will-navigate', event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.ipc.on(channels.search, (_event, value) => { if (open) search(String(value)); });
    contents.ipc.on(channels.step, (_event, forward) => step(forward === true));
    contents.ipc.on(channels.close, close);
    // The bar asks for its text and focus once it can use them.
    contents.ipc.on(channels.ready, present);
    contents.loadURL(url).catch(fault);
  }

  function present() {
    if (!open) return;
    bar.webContents.send(channels.show, text());
    bar.webContents.focus();
  }

  function show() {
    if (!bar) create();
    if (!open) {
      open = true;
      window.contentView.addChildView(bar);
      place();
    }
    present();
  }

  page.on('found-in-page', (_event, { activeMatchOrdinal, matches }) => {
    if (open) bar.webContents.send(channels.result, { current: activeMatchOrdinal, total: matches });
  });
  // Moving within the web UI keeps the bar, as in a browser; loading another document ends the search.
  page.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) close();
  });
  window.on('resize', () => {
    if (!open) return;
    place();
    // A window that shrinks at once leaves the bar outside it until now, and a view out of sight loses the keyboard.
    if (window.isFocused() && !page.isFocused()) bar.webContents.focus();
  });
  // Electron leaves a child view's page running after its window is gone.
  window.once('closed', () => bar?.webContents.close());

  return { show, step };
}
