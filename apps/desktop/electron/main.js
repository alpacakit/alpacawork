import { app, BrowserWindow, ipcMain, Menu, nativeTheme, net, protocol, session, shell } from 'electron';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { matchUiLocale } from '@alpacawork/core/ui-language';
import { createConnectionChanges, discoverLocal, installationPath, readPreference, savePreference, verifyAddress, webAddress } from './connection.js';
import { runInstaller, supportsLocalInstall } from './installer.js';
import { labels } from './labels.js';
import { restrictPermissions } from './permissions.js';
import { createWindowLifecycle } from './window-lifecycle.js';

const onboardingOrigin = 'alpacawork://onboarding';
const assets = new Set(['index.html', 'waiting.html', 'main.js', 'waiting.js', 'messages.js', 'shell.js', 'style.css', 'icon.png']);
const settingsPage = '/index.html';
const waitingPage = '/waiting.html';
const mac = process.platform === 'darwin';
const workspacePartition = 'persist:workspace';
const connectionChanges = createConnectionChanges();
const windows = createWindowLifecycle(() => clearInterval(recoveryTimer));
const securePreferences = { nodeIntegration: false, contextIsolation: true, sandbox: true };
protocol.registerSchemesAsPrivileged([{ scheme: 'alpacawork', privileges: { standard: true, secure: true } }]);

let main;
let settings;
let server;
let preference = null;
let declinedRecovery;
let recoveryTimer;
let locale;
let appearance;

function fault(error) {
  console.error('alpacawork desktop:', error);
}

function systemLocale() {
  return matchUiLocale([app.getLocale(), ...app.getPreferredSystemLanguages()]) ?? 'en';
}

function assetsPath(...parts) {
  return join(app.getAppPath(), ...parts);
}

function pageUrl(path, options = {}) {
  const query = new URLSearchParams({
    lang: matchUiLocale([options.locale]) ?? locale,
    theme: typeof options.dark === 'boolean' ? options.dark ? 'dark' : 'light' : '',
    firstRun: options.firstRun === true ? '1' : '',
  });
  return onboardingOrigin + path + '?' + query;
}

function initializeOnboarding() {
  restrictPermissions(session.defaultSession, () => undefined);
  protocol.handle('alpacawork', async request => {
    const url = new URL(request.url);
    const name = url.pathname.slice(1);
    if (url.hostname !== 'onboarding' || !assets.has(name)) return new Response(null, { status: 404 });
    const asset = await net.fetch(pathToFileURL(assetsPath('src', name)).href);
    const headers = new Headers(asset.headers);
    headers.set('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'");
    return new Response(asset.body, { headers });
  });
}

function createWindow(preload, options) {
  const window = new BrowserWindow({
    title: 'alpacawork', show: false, minWidth: 480, minHeight: 360, useContentSize: true,
    icon: assetsPath('build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    ...options,
    webPreferences: { ...securePreferences, ...options.webPreferences, preload: assetsPath('electron', preload) },
  });
  windows.watch(window);
  if (!mac) window.setMenuBarVisibility(false);
  return window;
}

async function loadWindow(window, url, source, ready = () => true) {
  const signal = AbortSignal.any([source, windows.signalFor(window)]);
  const destroy = () => { if (!window.isDestroyed()) window.destroy(); };
  let loaded = false;
  signal.addEventListener('abort', destroy, { once: true });
  try {
    signal.throwIfAborted();
    await window.loadURL(url);
    if (signal.aborted || !await ready(signal)) return false;
    loaded = !signal.aborted;
    return loaded;
  } catch (error) {
    if (signal.aborted) return false;
    throw error;
  } finally {
    signal.removeEventListener('abort', destroy);
    if (!loaded) destroy();
  }
}

function onboardingWindow(parent) {
  const window = createWindow('onboarding.cjs', {
    width: 540, height: 480, parent, autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#07090c' : '#ebeff7',
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  return window;
}

async function showSettings(options = {}) {
  const source = windows.signalFor(main);
  if (source.aborted) return;
  if (settings) {
    settings.focus();
    return;
  }
  const window = onboardingWindow(main);
  settings = window;
  window.on('closed', () => { settings = undefined; });
  if (await loadWindow(window, pageUrl(settingsPage, { dark: appearance?.dark, ...options }), source)) {
    window.show();
  }
}

function ownMain(window) {
  main = window;
  settings?.setParentWindow(window);
  window.on('closed', () => {
    if (main === window) main = undefined;
  });
}

async function showWaiting(signal = windows.signalFor(main)) {
  if (signal.aborted) return false;
  const previous = main;
  const window = onboardingWindow();
  if (!await loadWindow(window, pageUrl(waitingPage), signal)) return false;
  ownMain(window);
  server = undefined;
  appearance = undefined;
  nativeTheme.themeSource = 'system';
  window.show();
  previous?.destroy();
  return true;
}

function openExternal(address) {
  const url = webAddress(address);
  if (url) shell.openExternal(url.href).catch(fault);
}

async function showServer(url, { workspace, remember = false, confirm = false, signal: source }) {
  const signal = AbortSignal.any([source, windows.signalFor(main)]);
  if (signal.aborted) return false;
  const previous = main;
  const area = server && previous ? previous.getContentBounds() : { width: 1280, height: 800 };
  const window = createWindow('server-page.cjs', {
    ...area, backgroundColor: appearance?.color ?? '#767676', autoHideMenuBar: true,
    webPreferences: { partition: workspacePartition },
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(({ url: target }) => {
    openExternal(target);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, target) => {
    if (webAddress(target)?.origin === url.origin) return;
    event.preventDefault();
    openExternal(target);
  });
  contents.on('will-redirect', (event, target, _inPlace, isMainFrame) => {
    if (isMainFrame && webAddress(target)?.origin !== url.origin) event.preventDefault();
  });
  contents.on('will-attach-webview', event => event.preventDefault());
  if (mac) {
    contents.on('did-finish-load', () => contents.setVisualZoomLevelLimits(1, 3).catch(fault));
  }
  const loaded = await loadWindow(window, url.href, signal, async lifetime => {
    if (confirm && !await confirmConnectionChange()) return false;
    lifetime.throwIfAborted();
    if (remember) await rememberConnection(workspace ? null : url);
    return true;
  });
  if (!loaded) return false;
  ownMain(window);
  server = { url, workspace };
  declinedRecovery = undefined;
  if (settings) window.showInactive();
  else window.show();
  previous?.destroy();
  contents.send('workspace:read-appearance');
  return true;
}

function trustedOnboarding(window, event, page) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame) return false;
  const url = URL.parse(event.senderFrame.url);
  return url?.protocol === 'alpacawork:' && url.hostname === 'onboarding' && url.pathname === page;
}

function onboardingCommand(channel, page, action) {
  ipcMain.handle('onboarding:' + channel, (event, ...args) => {
    const window = page === waitingPage ? main : settings;
    if (!trustedOnboarding(window, event, page)) throw new Error('Unexpected onboarding sender');
    return action(window, ...args);
  });
}

function connectedOrigin(contents) {
  const origin = server?.url.origin;
  return origin && contents && !contents.isDestroyed() && contents === main?.webContents &&
    webAddress(contents.getURL())?.origin === origin ? origin : undefined;
}

function trustedWorkspace(event) {
  const origin = connectedOrigin(event.sender);
  return !!origin && event.senderFrame === event.sender.mainFrame &&
    webAddress(event.senderFrame?.url)?.origin === origin;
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
      return warning === '' || window.confirm(warning ?? ${JSON.stringify(labels[locale].switchWarning)});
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
    if (window.dispatchEvent(new Event('alpacawork:reload', { cancelable: true }))) {
      if (window.confirm(${JSON.stringify(labels[locale].reloadWarning)})) location.reload();
    }
  `, true);
}

async function recoverLocal(explicit = false) {
  const current = server;
  const window = main;
  if (!current?.workspace || !window) return false;
  const signal = windows.signalFor(window);
  const isCurrent = () => server === current && main === window && !signal.aborted;
  return connectionChanges.probe(false, isCurrent, discoverLocal, async discovered => {
    if (discovered.workspace !== current.workspace) return false;
    if (discovered.url.origin === current.url.origin) {
      declinedRecovery = undefined;
      return false;
    }
    if (explicit || declinedRecovery !== discovered.url.origin) {
      const target = new URL(window.webContents.getURL());
      const address = new URL(discovered.url);
      address.pathname = target.pathname;
      address.search = target.search;
      address.hash = target.hash;
      if (!await showServer(address, { workspace: discovered.workspace, confirm: true, signal }) && !signal.aborted) {
        declinedRecovery = discovered.url.origin;
      }
    }
    return true;
  });
}

function waitingFor(window, target) {
  const signal = windows.signalFor(window);
  return () => main === window && !signal.aborted && !server && preference === target;
}

function wireCommands() {
  onboardingCommand('open-settings', waitingPage, (_window, options) => showSettings(options ?? {}));
  onboardingCommand('try-server', waitingPage, window => {
    const target = preference;
    if (!target) return 'automatic';
    return connectionChanges.probe('waiting', waitingFor(window, target), () => verifyAddress(target.href), async result => {
      if (!result.url) return 'waiting';
      return await showServer(result.url, { signal: windows.signalFor(window) }) ? 'connected' : 'waiting';
    });
  });
  onboardingCommand('local-status', waitingPage, window => connectionChanges.probe(
    { state: 'stopped' }, waitingFor(window, null), discoverLocal, async ({ state, url, workspace }) => {
      if (state !== 'serving') return { state };
      if (!await showServer(url, { workspace, signal: windows.signalFor(window) })) return { state: 'stopped' };
      settings?.webContents.send('onboarding:local-connected');
      return { state };
    },
  ));
  onboardingCommand('read-server', settingsPage, () => preference?.href);
  onboardingCommand('close-settings', settingsPage, window => {
    window.close();
    if (server && !settings) main?.focus();
  });
  onboardingCommand('connect', settingsPage, (window, address) => connectionChanges.apply({ issue: 'unreachable' }, async () => {
    const signal = windows.signalFor(window);
    const result = await verifyAddress(address, signal);
    if (result.issue) return result;
    try {
      return { connected: await showServer(result.url, { remember: true, confirm: true, signal }) };
    } catch (error) {
      fault(error);
      return { issue: 'unreachable' };
    }
  }));
  onboardingCommand('install', settingsPage, (window, language) => connectionChanges.apply('other', () =>
    supportsLocalInstall ? windows.install(window, signal => installLocal(window, language, signal)) : 'unsupported'));
  onboardingCommand('cancel-install', settingsPage, windows.cancelInstall);
  onboardingCommand('open-log', settingsPage, async () => {
    const error = await shell.openPath(logPath());
    if (error) throw new Error(error);
  });
  ipcMain.handle('workspace:open-settings', event => {
    if (!trustedWorkspace(event)) throw new Error('Unexpected workspace sender');
    return showSettings();
  });
  ipcMain.on('workspace:appearance', (event, value) => {
    if (!trustedWorkspace(event) || !value || typeof value !== 'object') return;
    const language = matchUiLocale([value.locale]) ?? systemLocale();
    if (language !== locale) {
      locale = language;
      setMenu();
    }
    const theme = value.theme === 'light' || value.theme === 'dark' ? value.theme : 'system';
    const color = typeof value.color === 'string' && /^#[a-f0-9]{6}$/i.test(value.color) ? value.color : undefined;
    appearance = { dark: value.dark === true, color };
    if (color) main.setBackgroundColor(color);
    nativeTheme.themeSource = theme;
  });
}

async function installLocal(window, language, signal) {
  try {
    let local = await discoverLocal();
    if (signal.aborted) return 'cancelled';
    if (local.state !== 'serving') {
      const script = app.isPackaged ? join(process.resourcesPath, 'unix.sh') : assetsPath('installers', 'unix.sh');
      const outcome = await runInstaller(script, matchUiLocale([language]) ?? locale, logPath(),
        installationPath(process.env), signal, step => {
          if (!signal.aborted) window.webContents.send('onboarding:install-progress', step);
        });
      if (outcome !== 'done') return outcome;
      local = await discoverLocal();
    }
    if (signal.aborted) return 'cancelled';
    if (local.state === 'serving') {
      return await showServer(local.url, { workspace: local.workspace, remember: true, confirm: true, signal })
        ? 'done' : 'cancelled';
    }
    if (!await confirmConnectionChange() || signal.aborted) return 'cancelled';
    await rememberConnection(null);
    if (signal.aborted) return 'cancelled';
    if (server) return await showWaiting(signal) ? 'done' : 'cancelled';
    main.webContents.send('onboarding:retry');
    return 'done';
  } catch (error) {
    if (signal.aborted) return 'cancelled';
    fault(error);
    return 'other';
  }
}

function setMenu() {
  const text = labels[locale];
  const openSettings = { label: text.settings, accelerator: 'CmdOrCtrl+Shift+,', click: () => showSettings().catch(fault) };
  const reload = {
    label: text.reload, accelerator: 'CmdOrCtrl+R',
    click: () => { if (main?.isFocused()) retry().catch(fault); },
  };
  const appMenu = mac ? {
    role: 'appMenu', submenu: [
      { role: 'about' }, { type: 'separator' }, openSettings, { type: 'separator' }, { role: 'services' },
      { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' }, { role: 'quit' },
    ],
  } : { label: 'alpacawork', submenu: [openSettings, { role: 'quit' }] };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    appMenu,
    { role: 'editMenu' },
    { label: text.view, submenu: [reload] },
    ...(mac ? [{ role: 'windowMenu' }] : []),
  ]));
}

async function start() {
  locale = systemLocale();
  initializeOnboarding();
  restrictPermissions(session.fromPartition(workspacePartition), connectedOrigin);
  wireCommands();
  setMenu();
  try {
    preference = await readPreference(preferenceFile());
  } catch (error) {
    fault(error);
  }
  if (await showWaiting()) recoveryTimer = setInterval(() => recoverLocal().catch(fault), 5000);
}

const userData = join(app.getPath('appData'), 'alpacawork-desktop');
mkdirSync(userData, { recursive: true, mode: 0o700 });
app.setPath('userData', userData);
app.setPath('sessionData', userData);
if (process.platform === 'win32') app.setAppUserModelId('com.alpacakit.alpacawork');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => (settings ?? main)?.focus());
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', windows.quit);
  app.whenReady().then(start).catch(error => {
    fault(error);
    app.exit(1);
  });
}
