import { app, BrowserWindow, dialog, ipcMain, Menu, MessageChannelMain, nativeTheme, net, protocol, session, shell } from 'electron';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { matchUiLocale } from '@alpacawork/core/ui-language';
import { installationPath } from '@alpacawork/core/installation-path';
import { desktopWorkspaceChannels as channels } from '@alpacawork/contract/desktop-workspace';
import { createConnectionChanges, discoverLocal, readPreference, savePreference, verifyAddress, webAddress } from './connection.js';
import { editMenuItems } from './edit-menu.js';
import { runInstaller, supportsLocalInstall } from './installer.js';
import { labels } from './labels.js';
import { mayLeave } from './leave.js';
import { shouldWaitForServer } from './navigation.js';
import { restrictPermissions } from './permissions.js';
import { createWindowLifecycle } from './window-lifecycle.js';

const onboardingOrigin = 'alpacawork://onboarding';
const assets = new Set(['index.html', 'waiting.html', 'main.js', 'waiting.js', 'messages.js', 'style.css', 'icon.png']);
const settingsPage = '/index.html';
const waitingPage = '/waiting.html';
const mac = process.platform === 'darwin';
const workspacePartition = 'persist:workspace';
const connectionChanges = createConnectionChanges();
const windows = createWindowLifecycle();
const securePreferences = { nodeIntegration: false, contextIsolation: true, sandbox: true };
protocol.registerSchemesAsPrivileged([{ scheme: 'alpacawork', privileges: { standard: true, secure: true } }]);

let main;
let settings;
let server;
let preference = null;
let locale;
let surfaceColor;
const leaving = new WeakSet();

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
    lang: locale,
    firstRun: options.firstRun === true ? '1' : '',
  });
  // A new onboarding renderer can keep the system color scheme on Linux.
  if (path === settingsPage) query.set('theme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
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

function createWindow(preload, options, closeWorkspace) {
  const window = new BrowserWindow({
    title: 'alpacawork', show: false, minWidth: 480, minHeight: 360, useContentSize: true,
    icon: assetsPath('build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    ...options,
    webPreferences: { ...securePreferences, ...options.webPreferences, preload },
  });
  windows.watch(window, closeWorkspace && (() => closeWorkspace(window)));
  window.webContents.on('context-menu', (_event, params) => {
    const items = editMenuItems(params);
    if (items.length) Menu.buildFromTemplate(items).popup({ window });
  });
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
  const window = createWindow(assetsPath('electron', 'onboarding.cjs'), {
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
  if (await loadWindow(window, pageUrl(settingsPage, options), source)) {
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
  surfaceColor = undefined;
  nativeTheme.themeSource = 'system';
  window.show();
  previous?.destroy();
  window.webContents.send('onboarding:retry');
  return true;
}

function openExternal(address) {
  const url = webAddress(address);
  if (url) shell.openExternal(url.href).catch(fault);
}

async function showServer(url, { remember, signal: source }) {
  const signal = AbortSignal.any([source, windows.signalFor(main)]);
  if (signal.aborted) return false;
  const previous = main;
  const area = server && previous ? previous.getContentBounds() : { width: 1280, height: 800 };
  const window = createWindow(assetsPath('dist', 'server-page.cjs'), {
    ...area, backgroundColor: surfaceColor ?? '#767676', autoHideMenuBar: true,
    webPreferences: { partition: workspacePartition },
  }, window => leaveWorkspace(window, 'close', () => window.destroy()).catch(fault));
  const contents = window.webContents;
  contents.setWindowOpenHandler(({ url: target }) => {
    openExternal(target);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, target) => {
    if (webAddress(target)?.origin !== url.origin) {
      event.preventDefault();
      openExternal(target);
    } else if (window === main && target === contents.getURL()) {
      // A renderer-initiated reload goes through the same path as the menu.
      event.preventDefault();
      reloadWorkspace(window).catch(fault);
    }
  });
  contents.on('will-redirect', (event, target, _inPlace, isMainFrame) => {
    if (isMainFrame && webAddress(target)?.origin !== url.origin) event.preventDefault();
  });
  contents.on('will-attach-webview', event => event.preventDefault());
  if (mac) {
    contents.on('did-finish-load', () => contents.setVisualZoomLevelLimits(1, 3).catch(fault));
  }
  const loaded = await loadWindow(window, url.href, signal, async lifetime => {
    if (remember === undefined) return true;
    return leaveWorkspace(previous, 'switch', () => rememberConnection(remember), lifetime);
  });
  if (!loaded) return false;
  ownMain(window);
  server = url;
  function onLoadFailure(_event, code, _description, _url, isMainFrame) {
    if (main === window && shouldWaitForServer(code, isMainFrame)) {
      contents.removeListener('did-fail-load', onLoadFailure);
      showWaiting(windows.signalFor(window)).catch(fault);
    }
  }
  contents.on('did-fail-load', onLoadFailure);
  if (settings) window.showInactive();
  else window.show();
  previous?.destroy();
  contents.send(channels.readAppearance);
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
  const origin = server?.origin;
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

/** @param {import('@alpacawork/contract/desktop-workspace').DesktopLeave} action */
async function readLeaveRisk(window, action, signal) {
  const contents = window.webContents;
  if (!connectedOrigin(contents) || contents.isCrashed()) return false;
  const frame = contents.mainFrame;
  const { port1, port2 } = new MessageChannelMain();
  const close = () => port1.close();
  signal.addEventListener('abort', close, { once: true });
  try {
    const response = new Promise(resolve => {
      port1.once('message', ({ data }) => resolve(data));
      port1.once('close', () => resolve(false));
      port1.start();
    });
    frame.postMessage(channels.readLeaveRisk, action, [port2]);
    return await response;
  } catch (error) {
    port2.close();
    throw error;
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}

async function leaveWorkspace(window, action, leave, signal = windows.signalFor(window)) {
  if (signal.aborted || leaving.has(window)) return false;
  const connected = window && window === main && server;
  if (connected) leaving.add(window);
  try {
    if (connected && !await mayLeave(deadline => readLeaveRisk(window, action, deadline), async () => {
      const { leaveWarning, stayButton, leaveButton } = labels[locale];
      const { response } = await dialog.showMessageBox(action === 'switch' && settings ? settings : window, {
        type: 'question', message: leaveWarning, buttons: [stayButton, leaveButton], defaultId: 0, cancelId: 0, signal,
      });
      return response === 1;
    }, signal)) return false;
    if (signal.aborted) return false;
    await leave();
    return true;
  } finally {
    if (connected) leaving.delete(window);
  }
}

function reloadWorkspace(window) {
  return leaveWorkspace(window, 'reload', () => window.webContents.reload());
}

async function retry() {
  const window = main;
  if (!window || window.isDestroyed()) return;
  if (server) await reloadWorkspace(window);
  else window.webContents.send('onboarding:retry');
}

async function checkConnection(window) {
  const signal = windows.signalFor(window);
  const target = preference;
  const result = target ? await verifyAddress(target.href, signal) : await discoverLocal();
  if (signal.aborted || window !== main || preference !== target) return 'waiting';
  if (!result.url) return result.state ?? 'waiting';
  return connectionChanges.apply('waiting', async () => {
    if (!await showServer(result.url, { signal }).catch(() => false)) return 'waiting';
    if (!target) settings?.webContents.send('onboarding:local-connected');
    return 'connected';
  });
}

function wireCommands() {
  onboardingCommand('open-settings', waitingPage, (_window, firstRun) => showSettings({ firstRun }));
  onboardingCommand('check-connection', waitingPage, checkConnection);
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
      return { connected: await showServer(result.url, { remember: result.url, signal }) };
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
  ipcMain.handle(channels.openSettings, event => {
    if (!trustedWorkspace(event)) throw new Error('Unexpected workspace sender');
    return showSettings();
  });
  ipcMain.on(channels.appearance, (event, value) => {
    if (!trustedWorkspace(event) || !value || typeof value !== 'object') return;
    const language = matchUiLocale([value.locale]) ?? systemLocale();
    if (language !== locale) {
      locale = language;
      setMenu();
    }
    const theme = value.theme === 'light' || value.theme === 'dark' ? value.theme : 'system';
    const color = typeof value.color === 'string' && /^#[a-f0-9]{6}$/i.test(value.color) ? value.color : undefined;
    surfaceColor = color;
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
      return await showServer(local.url, { remember: null, signal })
        ? 'done' : 'cancelled';
    }
    if (!await leaveWorkspace(main, 'switch', () => rememberConnection(null), signal)) return 'cancelled';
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
  await showWaiting();
}

// Electron's default userData would overlap the server's ~/.config/alpacawork.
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
