import { app, BrowserWindow, ipcMain, Menu, nativeTheme, net, protocol, session, shell } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createConnectionChanges, discoverLocal, readPreference, savePreference, verifyAddress, webAddress } from './connection.js';
import { runInstaller } from './installer.js';

const origin = 'alpacawork://onboarding';
const assets = new Set(['index.html', 'waiting.html', 'main.js', 'waiting.js', 'messages.js', 'shell.js', 'style.css', 'icon.png']);
const languages = new Set(['en', 'ja', 'es', 'pt-BR', 'zh-CN']);
const settingsPage = '/index.html';
const waitingPage = '/waiting.html';
const securePreferences = { nodeIntegration: false, contextIsolation: true, sandbox: true };
const connectionChanges = createConnectionChanges();
protocol.registerSchemesAsPrivileged([{ scheme: 'alpacawork', privileges: { standard: true, secure: true } }]);

let main;
let settings;
let server;
let preference = null;
let installing;
let replacement;
let recoveryTimer;

function fault(error) {
  console.error('alpacawork desktop:', error);
}

function pageUrl(path, options = {}) {
  const query = new URLSearchParams({
    lang: languages.has(options.locale) ? options.locale : '',
    theme: typeof options.dark === 'boolean' ? options.dark ? 'dark' : 'light' : '',
    firstRun: options.firstRun === true ? '1' : '',
  });
  return origin + path + '?' + query;
}

function initializeOnboarding() {
  protocol.handle('alpacawork', async request => {
    const url = new URL(request.url);
    const name = url.pathname.slice(1);
    if (url.hostname !== 'onboarding' || !assets.has(name)) return new Response(null, { status: 404 });
    const asset = await net.fetch(pathToFileURL(join(app.getAppPath(), 'src', name)).href);
    const headers = new Headers(asset.headers);
    headers.set('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'");
    return new Response(asset.body, { headers });
  });
}

function onboardingWindow() {
  const window = new BrowserWindow({
    title: 'alpacawork',
    width: 540, height: 480, minWidth: 480, minHeight: 360, useContentSize: true, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#07090c' : '#ebeff7',
    webPreferences: { ...securePreferences, preload: join(import.meta.dirname, 'onboarding.cjs') },
  });
  if (process.platform !== 'darwin') window.removeMenu();
  window.setContentSize(540, 480);
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  return window;
}

async function showSettings(options) {
  if (settings) {
    settings.focus();
    return;
  }
  const window = onboardingWindow();
  settings = window;
  window.on('close', event => {
    if (connectionChanges.active) {
      event.preventDefault();
      installing?.abort();
    }
  });
  window.on('closed', () => { settings = undefined; });
  try {
    await window.loadURL(pageUrl(settingsPage, options));
    window.show();
  } catch (error) {
    window.destroy();
    throw error;
  }
}

function ownMain(window) {
  main = window;
  window.on('close', event => {
    if (main !== window) return;
    if (connectionChanges.active) {
      event.preventDefault();
      installing?.abort();
      return;
    }
    settings?.destroy();
  });
  window.on('closed', () => {
    if (main === window) main = undefined;
  });
}

async function showWaiting() {
  const previous = main;
  const window = onboardingWindow();
  ownMain(window);
  await window.loadURL(pageUrl(waitingPage));
  server = undefined;
  window.show();
  previous?.destroy();
}

function openExternal(address) {
  const url = webAddress(address);
  if (url) shell.openExternal(url.href).catch(fault);
}

async function showServer(url, { workspace, remember = false } = {}) {
  const previous = main;
  const area = server && previous ? previous.getContentBounds() : { width: 1280, height: 800 };
  const window = new BrowserWindow({
    ...area, title: 'alpacawork', useContentSize: true, show: false, minWidth: 480, minHeight: 360,
    backgroundColor: '#767676', autoHideMenuBar: true,
    webPreferences: {
      ...securePreferences,
      partition: 'persist:workspace',
      preload: join(import.meta.dirname, 'server-page.cjs'),
    },
  });
  if (process.platform !== 'darwin') window.setMenuBarVisibility(false);
  window.setContentSize(area.width, area.height);
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    openExternal(target);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, target) => {
    if (webAddress(target)?.origin === url.origin) return;
    event.preventDefault();
    openExternal(target);
  });
  window.webContents.on('will-redirect', (event, target, _inPlace, isMainFrame) => {
    if (isMainFrame && webAddress(target)?.origin !== url.origin) event.preventDefault();
  });
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  // The workspace title changes as the project loads. Read theme-color then as
  // well as on focus, when the content's appearance may have caught up.
  window.webContents.on('page-title-updated', () => syncBackground(window).catch(fault));
  window.on('focus', () => syncBackground(window).catch(fault));
  try {
    await window.loadURL(url.href);
    if (remember) await rememberConnection(workspace ? null : url);
  } catch (error) {
    window.destroy();
    throw error;
  }
  ownMain(window);
  server = { url, workspace };
  replacement = undefined;
  window.show();
  previous?.destroy();
  syncBackground(window).catch(fault);
}

async function syncBackground(window) {
  if (window.isDestroyed() || !webAddress(window.webContents.getURL())) return;
  const color = await window.webContents.executeJavaScript(`
    [...document.querySelectorAll('meta[name="theme-color"]')]
      .find(meta => !meta.media || matchMedia(meta.media).matches)?.content
  `);
  if (!window.isDestroyed() && /^#[a-f0-9]{6}$/i.test(color)) window.setBackgroundColor(color);
}

function trusted(window, event, page) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame) return false;
  const url = URL.parse(event.senderFrame.url);
  return url?.protocol === 'alpacawork:' && url.hostname === 'onboarding' && url.pathname === page;
}

function onboardingCommand(channel, page, action) {
  ipcMain.handle('onboarding:' + channel, (event, ...args) => {
    const window = page === waitingPage ? main : settings;
    if (!trusted(window, event, page)) throw new Error('Unexpected onboarding sender');
    return action(window, ...args);
  });
}

function serverCommand(channel, action) {
  ipcMain.handle('workspace:' + channel, (event, options) => {
    if (!server || event.sender !== main?.webContents ||
        event.senderFrame !== main.webContents.mainFrame ||
        webAddress(event.senderFrame?.url)?.origin !== server.url.origin) {
      throw new Error('Unexpected workspace sender');
    }
    return action(options);
  });
}

function preferenceFile() {
  return join(app.getPath('userData'), 'server-url');
}

async function rememberConnection(url) {
  await savePreference(preferenceFile(), url);
  preference = url;
}

function logPath() {
  return join(app.getPath('userData'), 'install.log');
}

async function confirmConnectionChange() {
  if (!server) return true;
  return main.webContents.executeJavaScript(`
    (() => {
      let warning;
      window.dispatchEvent(new CustomEvent('alpacawork:connection-change-warning', {
        detail: text => { if (typeof text === 'string') warning = text; },
      }));
      return warning === '' || window.confirm(warning ?? 'Switch the connection?');
    })()
  `, true);
}

async function retry() {
  const window = main;
  if (!window || window.isDestroyed()) return;
  if (!server) {
    window.webContents.send('onboarding:retry');
    return;
  }
  if (await recoverLocal(true)) return;
  if (main !== window || window.isDestroyed() || connectionChanges.active) return;
  await window.webContents.executeJavaScript(`
    if (window.dispatchEvent(new Event('alpacawork:reload', { cancelable: true })) {
      if (window.confirm('Reload this page? Unsaved changes may be lost.')) location.reload();
    }
  `);
}

async function recoverLocal(explicit = false) {
  const current = server;
  const window = main;
  if (!current?.workspace || !window) return false;
  const isCurrent = () => server === current && main === window && !window.isDestroyed();
  return connectionChanges.probe(false, isCurrent, discoverLocal, async discovered => {
    if (discovered.workspace !== current.workspace) return false;
    if (discovered.url.origin === current.url.origin) {
      replacement = undefined;
      return false;
    }
    if (explicit || replacement !== discovered.url.origin) {
      replacement = discovered.url.origin;
      if (await confirmConnectionChange()) {
        const target = new URL(window.webContents.getURL());
        const url = new URL(target.pathname + target.search + target.hash, discovered.url);
        await showServer(url, { workspace: discovered.workspace });
      }
    }
    return true;
  });
}

function waitingFor(window, target) {
  return () => main === window && !window.isDestroyed() && !server && preference === target;
}

function wireCommands() {
  onboardingCommand('open-settings', waitingPage, (_window, options) => showSettings(options ?? {}));
  onboardingCommand('try-server', waitingPage, window => {
    const target = preference;
    if (!target) return 'automatic';
    return connectionChanges.probe('waiting', waitingFor(window, target), () => verifyAddress(target.href), async result => {
      if (!result.url) return 'waiting';
      await showServer(result.url);
      return 'connected';
    });
  });
  onboardingCommand('local-status', waitingPage, window => connectionChanges.probe(
    { state: 'stopped' }, waitingFor(window, null), discoverLocal, async ({ state, url, workspace }) => {
      if (state === 'serving') {
        await showServer(url, { workspace });
        settings?.webContents.send('onboarding:local-connected');
      }
      return { state };
    },
  ));
  onboardingCommand('read-server', settingsPage, () => preference?.href);
  onboardingCommand('close-settings', settingsPage, window => { window.close(); });
  onboardingCommand('connect', settingsPage, (_window, address) => connectionChanges.apply({ issue: 'unreachable' }, async () => {
    const result = await verifyAddress(address);
    if (result.issue) return result;
    if (!await confirmConnectionChange()) return { connected: false };
    await showServer(result.url, { remember: true });
    return { connected: true };
  }));
  onboardingCommand('install', settingsPage, (window, language) => connectionChanges.apply('other', async () => {
    installing = new AbortController();
    try {
      let local = await discoverLocal();
      if (local.state !== 'serving') {
        const script = join(app.getAppPath(), 'installers', 'unix.sh');
        const outcome = await runInstaller(script, languages.has(language) ? language : 'en',
          logPath(), installing.signal, step => window.webContents.send('onboarding:install-progress', step));
        if (outcome !== 'done') return outcome;
        local = await discoverLocal();
      }
      if (installing.signal.aborted || !await confirmConnectionChange()) return 'cancelled';
      if (local.state === 'serving') {
        await showServer(local.url, { workspace: local.workspace, remember: true });
      } else {
        await rememberConnection(null);
        await showWaiting();
      }
      return 'done';
    } catch (error) {
      fault(error);
      return 'other';
    } finally {
      installing = undefined;
    }
  }));
  onboardingCommand('cancel-install', settingsPage, () => { installing?.abort(); });
  onboardingCommand('open-log', settingsPage, async () => {
    const error = await shell.openPath(logPath());
    if (error) throw new Error(error);
  });
  serverCommand('open-settings', options => showSettings(options ?? {}));
  serverCommand('reload', retry);
}

async function start() {
  initializeOnboarding();
  const workspaceSession = session.fromPartition('persist:workspace');
  workspaceSession.setPermissionCheckHandler(() => false);
  workspaceSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  wireCommands();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: 'alpacawork', submenu: [
      { label: 'Connection Settings', click: () => showSettings({}).catch(fault) },
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => { if (main?.isFocused()) retry().catch(fault); } },
      { role: 'quit' },
    ] },
    { role: 'editMenu' },
  ]));
  try {
    preference = await readPreference(preferenceFile());
  } catch (error) {
    fault(error);
  }
  const args = app.isPackaged ? process.argv.slice(1) : process.argv.slice(2);
  const address = args.find(arg => !arg.startsWith('-'));
  if (address) preference = webAddress(address) ?? preference;
  await showWaiting();
  if (address && !webAddress(address)) await showSettings({});
  recoveryTimer = setInterval(() => recoverLocal().catch(fault), 5000);
}

app.setName('alpacawork Electron');
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => (settings ?? main)?.focus());
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    clearInterval(recoveryTimer);
    installing?.abort();
  });
  app.whenReady().then(start).catch(error => {
    fault(error);
    app.exit(1);
  });
}
