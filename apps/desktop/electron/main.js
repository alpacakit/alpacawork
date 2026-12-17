import { app, autoUpdater as nativeUpdater, BrowserWindow, dialog, ipcMain, Menu, MessageChannelMain, nativeTheme, net, powerMonitor, protocol, screen, session, shell } from 'electron';
import electronUpdater from 'electron-updater';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { matchUiLocale } from '@alpacawork/core/ui-language';
import { installationPath } from '@alpacawork/core/installation-path';
import { desktopWorkspaceChannels as channels } from '@alpacawork/contract/desktop-workspace';
import { discoverLocal, readPreference, savePreference, verifyAddress, webAddress } from './connection.js';
import { editMenuItems } from './edit-menu.js';
import { runInstaller, supportsLocalInstall } from './installer.js';
import { labels } from './labels.js';
import { mayLeave, readLeaveStatus } from './leave.js';
import { onboardingChannels } from './onboarding-channels.js';
import { shouldWaitForServer } from './navigation.js';
import { restrictPermissions } from './permissions.js';
import { createWindowLifecycle } from './window-lifecycle.js';
import { createWindowStateStore, workspaceRestore } from './window-state.js';
import { createUpdaterStore } from './updater-store.js';
import { createDesktopUpdates } from './updates.js';

const onboardingOrigin = 'alpacawork://onboarding';
const assets = new Set(['index.html', 'waiting.html', 'main.js', 'waiting.js', 'messages.js', 'update-bar.js', 'style.css', 'icon.png']);
const settingsPage = '/index.html';
const waitingPage = '/waiting.html';
const mac = process.platform === 'darwin';
const workspacePartition = 'persist:workspace';
const windows = createWindowLifecycle(() => updates?.quitCommitted());
const securePreferences = { nodeIntegration: false, contextIsolation: true, sandbox: true };
protocol.registerSchemesAsPrivileged([{ scheme: 'alpacawork', privileges: { standard: true, secure: true } }]);

let current;
let settings;
let changingConnection = false;
let preference = null;
let locale;
let surfaceColor;
let updates;
let windowStateStore;
let pendingRestore;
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

function pageUrl(path, options) {
  return onboardingOrigin + path + '?' + new URLSearchParams({ lang: locale, ...options });
}

function waitingServer() {
  return preference?.host ?? '';
}

function requestWaitingCheck(window) {
  window.webContents.send(onboardingChannels.checkRequested, waitingServer());
}

async function changeConnection(change) {
  if (changingConnection) return 'busy';
  changingConnection = true;
  try {
    return await change();
  } finally {
    changingConnection = false;
  }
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
    const items = editMenuItems(params, labels[locale]);
    if (items.length) Menu.buildFromTemplate(items).popup({ window });
  });
  if (!mac) window.setMenuBarVisibility(false);
  return window;
}

async function loadWindow(window, url, source) {
  const signal = AbortSignal.any([source, windows.signalFor(window)]);
  // Cancellation destroys the window until the caller releases it.
  const discard = () => { if (!window.isDestroyed()) window.destroy(); };
  const release = () => signal.removeEventListener('abort', discard);
  signal.addEventListener('abort', discard, { once: true });
  try {
    signal.throwIfAborted();
    await window.loadURL(url);
    signal.throwIfAborted();
    return { window, signal, release, discard };
  } catch (error) {
    const cancelled = signal.aborted;
    release();
    discard();
    if (!cancelled) throw error;
    return null;
  }
}

function onboardingWindow(parent) {
  const window = createWindow(assetsPath('dist', 'onboarding.cjs'), {
    width: 540, height: 480, parent, autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#07090c' : '#ebeff7',
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  return window;
}

async function showSettings({ firstRun = false } = {}) {
  const parent = current?.window;
  const source = windows.signalFor(parent);
  if (source.aborted) return;
  if (settings) {
    settings.focus();
    return;
  }
  const window = onboardingWindow(parent);
  settings = window;
  window.on('closed', () => { settings = undefined; });
  // Connection settings follow the workspace theme even if Linux gives the new renderer the system theme.
  const theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  const loaded = await loadWindow(window, pageUrl(settingsPage, { theme, firstRun: firstRun ? '1' : '' }), source);
  if (!loaded || loaded.signal.aborted) return;
  loaded.release();
  window.show();
  sendOnboardingUpdates(window, settingsPage, updates.read());
}

function present(loaded, server, restore = pendingRestore) {
  if (!loaded || loaded.signal.aborted) return false;
  const { window } = loaded;
  const previous = current?.window;
  loaded.release();
  current = { window, server };
  settings?.setParentWindow(window);
  window.once('closed', () => {
    if (current?.window === window) current = undefined;
  });
  if (!server) {
    surfaceColor = undefined;
    nativeTheme.themeSource = 'system';
  }
  if ((server && settings) || restore?.backgroundRestore) window.showInactive();
  else window.show();
  if (restore?.minimized && (server || restore.backgroundRestore)) window.minimize();
  if (!server && restore?.backgroundRestore) {
    window.once('focus', () => {
      if (pendingRestore === restore) pendingRestore = { ...restore, backgroundRestore: false, minimized: false };
    });
  }
  if (server) pendingRestore = null;
  previous?.destroy();
  // The waiting page can request its first check only after it owns the main window.
  if (server) window.webContents.send(channels.readAppearance);
  else requestWaitingCheck(window);
  publishWindowUpdates(updates.read());
  return true;
}

async function showWaiting(signal = windows.signalFor(current?.window)) {
  if (signal.aborted) return false;
  const server = waitingServer();
  const options = { server, background: pendingRestore?.backgroundRestore ? '1' : '' };
  return present(await loadWindow(onboardingWindow(), pageUrl(waitingPage, options), signal), null);
}

function openExternal(address) {
  const url = webAddress(address);
  if (url) shell.openExternal(url.href).catch(fault);
}

async function openWorkspace(url, signal, bounds) {
  if (signal.aborted) return null;
  const area = bounds ?? (current?.server ? current.window.getNormalBounds() : { width: 1280, height: 800 });
  const window = createWindow(assetsPath('dist', 'server-page.cjs'), {
    ...area, useContentSize: false, backgroundColor: surfaceColor ?? '#767676', autoHideMenuBar: true,
    webPreferences: { partition: workspacePartition },
  }, window => leaveWorkspace(window, 'close', () => {
    saveOnQuit();
    window.destroy();
  }).catch(fault));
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
  function onLoadFailure(_event, code, _description, _url, isMainFrame) {
    if (current?.window === window && shouldWaitForServer(code, isMainFrame)) {
      contents.removeListener('did-fail-load', onLoadFailure);
      pendingRestore = workspaceSnapshot(false);
      showWaiting(windows.signalFor(window)).catch(fault);
    }
  }
  contents.on('did-fail-load', onLoadFailure);
  return loadWindow(window, url.href, signal);
}

async function switchWorkspace(url, urlToRemember, source) {
  const previous = current?.window;
  const signal = AbortSignal.any([source, windows.signalFor(previous)]);
  const loaded = await openWorkspace(url, signal);
  if (!loaded) return false;
  try {
    if (!await leaveWorkspace(previous, 'switch', () => rememberConnection(urlToRemember), loaded.signal))
      return false;
    return present(loaded, url, null);
  } finally {
    if (current?.window !== loaded.window) {
      loaded.release();
      loaded.discard();
    }
  }
}

function atOnboardingPage(address, page) {
  const url = URL.parse(address);
  return url?.protocol === 'alpacawork:' && url.hostname === 'onboarding' && url.pathname === page;
}

function trustedOnboarding(window, event, page) {
  return window && !window.isDestroyed() && event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame && atOnboardingPage(event.senderFrame?.url, page);
}

function onboardingCommand(channel, page, action) {
  ipcMain.handle(channel, (event, ...args) => {
    const window = page === waitingPage ? current?.window : settings;
    if (!trustedOnboarding(window, event, page)) throw new Error('Unexpected onboarding sender');
    return action(window, ...args);
  });
}

function connectedOrigin(contents) {
  const origin = current?.server?.origin;
  return origin && contents && !contents.isDestroyed() && contents === current.window.webContents &&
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
  signal.throwIfAborted();
  const contents = window.webContents;
  if (!connectedOrigin(contents) || contents.isCrashed() || contents.isLoadingMainFrame()) return undefined;
  const frame = contents.mainFrame;
  const address = frame.url;
  const { port1, port2 } = new MessageChannelMain();
  const close = () => port1.close();
  signal.addEventListener('abort', close, { once: true });
  try {
    const response = new Promise(resolve => {
      port1.once('message', ({ data }) => resolve(data));
      port1.once('close', () => resolve(undefined));
      port1.start();
    });
    frame.postMessage(channels.readLeaveRisk, action, [port2]);
    const risk = await response;
    if (connectedOrigin(contents) && contents.mainFrame === frame && frame.url === address &&
        !contents.isLoadingMainFrame() && !contents.isCrashed()) return risk;
    return undefined;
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
  const connected = window && window === current?.window && current.server;
  if (connected) leaving.add(window);
  try {
    if (connected && !await mayLeave(deadline => readLeaveRisk(window, action, deadline), async () => {
      const { leaveWarning, stayButton, leaveButton } = labels[locale];
      const parent = settings && (action === 'switch' || settings.isFocused()) ? settings : window;
      const { response } = await dialog.showMessageBox(parent, {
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
  if (!current) return;
  const { window, server } = current;
  if (server) await reloadWorkspace(window);
  else requestWaitingCheck(window);
}

async function checkConnection(window) {
  const signal = windows.signalFor(window);
  const target = preference;
  const result = target ? await verifyAddress(target.href, signal) : await discoverLocal();
  if (signal.aborted || window !== current?.window || preference !== target) return 'waiting';
  if (!result.url) return result.state ?? 'waiting';
  return changeConnection(async () => {
    const restore = workspaceRestore(pendingRestore, result.url, screen.getAllDisplays(), screen.getPrimaryDisplay());
    let loaded = await openWorkspace(restore.url, signal, restore.bounds).catch(() => null);
    if (!loaded && restore.url !== result.url) {
      loaded = await openWorkspace(result.url, signal, restore.bounds).catch(() => null);
    }
    if (!present(loaded, result.url, restore)) return 'waiting';
    if (!target) settings?.webContents.send(onboardingChannels.localConnected);
    return 'connected';
  });
}

function wireUpdateCommands() {
  const commands = {
    readUpdates: updates.read,
    setAutomaticUpdates: updates.setAutomatic,
    checkUpdates: () => updates.check(),
    applyUpdate: updates.applyNow,
    openUpdateDownload: updates.openDownload,
  };
  for (const [command, action] of Object.entries(commands)) {
    ipcMain.handle(channels[command], (event, ...args) => {
      if (!trustedWorkspace(event)) throw new Error('Unexpected workspace sender');
      return action(...args);
    });
    ipcMain.handle(onboardingChannels[command], (event, ...args) => {
      if ((!current?.server && trustedOnboarding(current?.window, event, waitingPage)) ||
          trustedOnboarding(settings, event, settingsPage)) return action(...args);
      throw new Error('Unexpected onboarding sender');
    });
  }
}

function sendOnboardingUpdates(window, page, state) {
  if (window && !window.isDestroyed() && atOnboardingPage(window.webContents.getURL(), page)) {
    window.webContents.send(onboardingChannels.updatesChanged, state);
  }
}

function publishWindowUpdates(state) {
  if (connectedOrigin(current?.window.webContents)) current.window.webContents.send(channels.updatesChanged, state);
  if (!current?.server) sendOnboardingUpdates(current?.window, waitingPage, state);
  sendOnboardingUpdates(settings, settingsPage, state);
}

function workspaceSnapshot(backgroundRestore) {
  if (!current?.server) return pendingRestore && { ...pendingRestore, backgroundRestore };
  const { window, server } = current;
  return {
    bounds: window.getNormalBounds(),
    minimized: window.isMinimized(),
    url: connectedOrigin(window.webContents) ? window.webContents.getURL() : server.href,
    backgroundRestore,
  };
}

function saveWindow(backgroundRestore) {
  const snapshot = workspaceSnapshot(backgroundRestore);
  if (!snapshot) return;
  windowStateStore.save(snapshot);
  return () => windowStateStore.save({ ...snapshot, backgroundRestore: false });
}

function saveOnQuit() {
  try {
    saveWindow(false);
  } catch (error) {
    fault(error);
  }
}

function wireCommands() {
  wireUpdateCommands();
  onboardingCommand(onboardingChannels.openSettings, waitingPage, (_window, firstRun) => showSettings({ firstRun }));
  onboardingCommand(onboardingChannels.checkConnection, waitingPage, checkConnection);
  onboardingCommand(onboardingChannels.readServer, settingsPage, () => preference?.href);
  onboardingCommand(onboardingChannels.closeSettings, settingsPage, window => window.close());
  onboardingCommand(onboardingChannels.connect, settingsPage, (window, address) => changeConnection(async () => {
    const signal = windows.signalFor(window);
    const result = await verifyAddress(address, signal);
    if (result.issue) return result;
    try {
      return { connected: await switchWorkspace(result.url, result.url, signal) };
    } catch (error) {
      fault(error);
      return { issue: 'unreachable' };
    }
  }));
  onboardingCommand(onboardingChannels.install, settingsPage, (window, language) => changeConnection(() =>
    supportsLocalInstall ? windows.install(window, signal => installLocal(window, language, signal)) : 'unsupported'));
  onboardingCommand(onboardingChannels.cancelInstall, settingsPage, windows.cancelInstall);
  onboardingCommand(onboardingChannels.openLog, settingsPage, async () => {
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
    if (color) current.window.setBackgroundColor(color);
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
          if (!signal.aborted) window.webContents.send(onboardingChannels.installProgress, step);
        });
      if (outcome !== 'done') return outcome;
      local = await discoverLocal();
    }
    if (signal.aborted) return 'cancelled';
    if (local.state === 'serving') {
      return await switchWorkspace(local.url, null, signal)
        ? 'done' : 'cancelled';
    }
    if (!await leaveWorkspace(current?.window, 'switch', () => rememberConnection(null), signal)) return 'cancelled';
    if (signal.aborted) return 'cancelled';
    if (current?.server) return await showWaiting(signal) ? 'done' : 'cancelled';
    requestWaitingCheck(current.window);
    return 'done';
  } catch (error) {
    if (signal.aborted) return 'cancelled';
    fault(error);
    return 'other';
  }
}

function setMenu() {
  const text = labels[locale];
  const item = (role, key = role) => ({ role, label: text[key] });
  const separator = { type: 'separator' };
  const openSettings = { label: text.settings, accelerator: 'CmdOrCtrl+Shift+,', click: () => showSettings().catch(fault) };
  const reload = {
    label: text.reload, accelerator: 'CmdOrCtrl+R',
    click: () => { if (current?.window.isFocused()) retry().catch(fault); },
  };
  const update = desktopUpdateMenuItem(text);
  const appMenu = mac ? {
    role: 'appMenu', submenu: [
      item('about'), update, separator, openSettings, separator, item('services'),
      separator, item('hide'), item('hideOthers'), item('unhide'), separator, item('quit'),
    ],
  } : { label: 'alpacawork', submenu: [openSettings, update, item('quit')] };
  const editMenu = {
    role: 'editMenu', label: text.edit, submenu: [
      item('undo'), item('redo'), separator, item('cut'), item('copy'), item('paste'),
      ...(mac ? [item('pasteAndMatchStyle')] : []),
      item('delete'), ...(mac ? [] : [separator]), item('selectAll'),
    ],
  };
  const viewMenu = {
    label: text.view, submenu: [
      reload,
      ...(mac ? [separator, item('resetZoom'), item('zoomIn'), item('zoomOut'),
        separator, item('togglefullscreen', 'fullScreen')] : []),
    ],
  };
  const menu = [appMenu, editMenu, viewMenu];
  if (mac) {
    menu.push({
      role: 'windowMenu', label: text.window,
      submenu: [item('minimize'), item('zoom'), separator, item('front')],
    });
    app.setAboutPanelOptions({
      applicationName: 'alpacawork',
      applicationVersion: app.getVersion(),
      copyright: 'Copyright © alpacakit',
    });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
}

async function runMenuUpdate() {
  const { phase } = updates.read();
  if (phase.kind === 'ready') {
    if (phase.manualDownloadUrl) await updates.openDownload();
    else await updates.applyNow();
    return;
  }
  const state = await updates.check();
  const parent = settings ?? current?.window;
  if (connectedOrigin(current?.window.webContents)) return;
  const text = labels[locale];
  const result = state.phase;
  if (result.kind !== 'current' && result.kind !== 'failed') return;
  const options = result.kind === 'current'
    ? { type: 'info', message: text.updateCurrent }
    : { type: 'warning', message: text.updateFailed, detail: text.updateFailure[result.code] };
  if (parent && !parent.isDestroyed()) await dialog.showMessageBox(parent, options);
  else await dialog.showMessageBox(options);
}

function desktopUpdateMenuItem(text) {
  const { phase } = updates.read();
  return {
    label: phase.kind === 'ready'
      ? (phase.manualDownloadUrl ? text.updateDownload : text.updateRestart)
      : text.updateCheck,
    enabled: app.isPackaged && phase.kind !== 'checking' && phase.kind !== 'downloading',
    click: () => runMenuUpdate().catch(fault),
  };
}

async function start() {
  locale = systemLocale();
  initializeOnboarding();
  restrictPermissions(session.fromPartition(workspacePartition), connectedOrigin);
  windowStateStore = createWindowStateStore(userData);
  try {
    pendingRestore = windowStateStore.consume();
  } catch (error) {
    fault(error);
  }
  updates = createDesktopUpdates({
    app,
    platform: process.platform,
    updater: app.isPackaged ? electronUpdater.autoUpdater : null,
    nativeUpdater,
    powerMonitor,
    store: createUpdaterStore(userData),
    restartContext: () => ({
      isInstalling: windows.isInstalling(),
      changingConnection,
      settingsOpen: !!settings,
      leaveDialogOpen: leaving.has(current?.window),
    }),
    readSafety: () => {
      const window = current?.window;
      if (!current?.server) return 'unknown';
      const signal = windows.signalFor(window);
      return readLeaveStatus(deadline => readLeaveRisk(window, 'close', deadline), signal);
    },
    confirmLeave: leave => leaveWorkspace(current?.window, 'close', leave,
      windows.signalFor(settings ?? current?.window)),
    saveWindow,
    openExternal: url => shell.openExternal(url),
    publish: state => {
      publishWindowUpdates(state);
      setMenu();
    },
    fault,
  });
  const stopUpdates = updates.start();
  app.once('will-quit', stopUpdates);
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
  app.on('second-instance', () => (settings ?? current?.window)?.focus());
  app.on('window-all-closed', () => {
    if (!updates?.quitCommitted()) app.quit();
  });
  app.on('before-quit', event => {
    if (updates?.interceptQuit()) {
      event.preventDefault();
      return;
    }
    // Update restarts have already saved the correct foreground or background state.
    if (!updates?.quitCommitted()) saveOnQuit();
    windows.quit();
  });
  app.whenReady().then(start).catch(error => {
    fault(error);
    app.exit(1);
  });
}
