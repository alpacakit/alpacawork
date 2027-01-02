import { app, autoUpdater as nativeUpdater, BrowserWindow, dialog, ipcMain, Menu, MessageChannelMain, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, screen, session, shell, WebContentsView } from 'electron';
import electronUpdater from 'electron-updater';
import { appendFileSync, mkdirSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { matchUiLocale } from '@alpacawork/core/ui-language';
import { removeDesktopAppLeftovers, saveDesktopAppLocation } from '@alpacawork/core/desktop-app';
import { installationPath } from '@alpacawork/core/installation-path';
import { productFolders } from '@alpacawork/core/platform';
import { pushPayloadSchema } from '@alpacawork/contract';
import { desktopWorkspaceChannels as channels } from '@alpacawork/contract/desktop-workspace';
import { aboutPanelOptions } from './about.js';
import { discoverLocal, isLocalInstalled, readPreference, savePreference, verifyAddress, webAddress } from './connection.js';
import { editMenuItems } from './edit-menu.js';
import { createFindBar } from './find-bar.js';
import { runInstaller } from './installer.js';
import { labels } from './labels.js';
import { mayLeave, readLeaveStatus } from './leave.js';
import { onboardingChannels } from './onboarding-channels.js';
import { openDesktopPreferences, serverGuide, themeSource, uninstallGuide } from './preferences.js';
import { shouldWaitForServer } from './navigation.js';
import { restrictPermissions } from './permissions.js';
import { createWindowLifecycle } from './window-lifecycle.js';
import { createWindowStateStore, createWorkspaceRestoration, workspaceRestore } from './window-state.js';
import { createUpdaterStore } from './updater-store.js';
import { createDesktopUpdates } from './updates.js';
import { titlebarOptions } from './titlebar.js';
import { macBundle, quietArgument, removeProgram, removeProgramAfterQuit, uninstallArgument, uninstallExit, uninstallServer, uninstallTarget } from './uninstall.js';
import iconUrl from '../../web/public/icons/icon-512-x3.png?inline';
import dockIconUrl from '../build/icon-macos.png?inline';

const appIcon = nativeImage.createFromDataURL(iconUrl);
const dockIcon = nativeImage.createFromDataURL(dockIconUrl);
const onboardingOrigin = 'alpacawork://onboarding';
const assets = new Set(['index.html', 'waiting.html', 'uninstall.html', 'find.html', 'main.js', 'waiting.js', 'uninstall.js', 'find.js', 'messages.js', 'update-bar.js', 'style.css', 'icon.png']);
const settingsPage = '/index.html';
const waitingPage = '/waiting.html';
const uninstallPage = '/uninstall.html';
const findPage = '/find.html';
const mac = process.platform === 'darwin';
const workspacePartition = 'persist:workspace';
/** The Windows uninstaller runs the app this way to ask, and waits for its exit code. */
const uninstallOnly = process.argv.includes(uninstallArgument);
const windows = createWindowLifecycle(() => updates?.quitCommitted());
const restoration = createWorkspaceRestoration();
const securePreferences = { nodeIntegration: false, contextIsolation: true, sandbox: true };
// Chromium can stop the whole renderer, leaving the window blank, when it animates a background color on the compositor
// and the color changes (CHECK(animation) in layout_object.cc). Without the feature the main thread draws the same
// animation.
const windowPreferences = { ...securePreferences, disableBlinkFeatures: 'CompositeBGColorAnimation' };
protocol.registerSchemesAsPrivileged([{ scheme: 'alpacawork', privileges: { standard: true, secure: true } }]);

let current;
let settings;
/** The window that takes the app off this PC: what it removes, and whether that is done. */
let uninstaller;
let changingConnection = false;
let preference = null;
let updates;
let windowStateStore;
let desktopPreferences;
let serverAppearance;
const leaving = new WeakSet();
const workspaceBoot = new WeakMap();
const activeNotifications = new Set();

function fault(error) {
  console.error('alpacawork desktop:', error);
}

function preferencesFault(error) {
  fault(error);
  try {
    const detail = error.cause ? `: ${error.cause.message}` : '';
    appendFileSync(join(app.getPath('userData'), 'desktop.log'),
      `${new Date().toISOString()} ${error.message}${detail}\n`, { mode: 0o600 });
  } catch (logError) { fault(logError); }
}

function systemLocale() {
  return matchUiLocale([app.getLocale(), ...app.getPreferredSystemLanguages()]) ?? 'en';
}

function assetsPath(...parts) {
  return join(app.getAppPath(), ...parts);
}

function pageUrl(path, options) {
  const { language, theme } = desktopPreferences.appearance;
  return onboardingOrigin + path + '?' + new URLSearchParams({ lang: language, theme, ...options });
}

function onboardingColor() {
  return nativeTheme.shouldUseDarkColors ? '#07090c' : '#edf0f4';
}

function applyOnboardingAppearance(window, appearance) {
  nativeTheme.themeSource = appearance.theme;
  window.setBackgroundColor(onboardingColor());
  setMenu();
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
    const asset = name === 'icon.png'
      ? await fetch(iconUrl)
      : await net.fetch(pathToFileURL(assetsPath('src', name)).href);
    const headers = new Headers(asset.headers);
    headers.set('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'");
    return new Response(asset.body, { headers });
  });
}

function createWindow(preload, options, closeWorkspace) {
  const window = new BrowserWindow({
    title: 'alpacawork', show: false, minWidth: 480, minHeight: 360, useContentSize: true,
    ...titlebarOptions(process.platform),
    icon: appIcon,
    ...options,
    webPreferences: { ...windowPreferences, ...options.webPreferences, preload },
  });
  windows.watch(window, closeWorkspace && (() => closeWorkspace(window)));
  window.webContents.on('context-menu', (_event, params) => {
    const items = editMenuItems(params, labels[appLanguage()]);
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

function onboardingWindow(parent, height = 480) {
  const window = createWindow(assetsPath('dist', 'onboarding.cjs'), {
    width: 540, height, parent, autoHideMenuBar: true,
    backgroundColor: onboardingColor(),
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  return window;
}

/** Where the person is choosing a connection: the window over the main one, or the main window itself on the first run. */
function connectionWindow() {
  return settings ?? (!current?.server && atOnboardingPage(current?.window.webContents.getURL(), settingsPage)
    ? current.window : undefined);
}

async function showSettings({ retry = false } = {}) {
  const parent = current?.window;
  const source = windows.signalFor(parent);
  if (source.aborted) return;
  const open = uninstaller?.window ?? connectionWindow();
  if (open) {
    open.focus();
    return;
  }
  const window = onboardingWindow(parent);
  settings = window;
  window.on('closed', () => { settings = undefined; });
  const loaded = await loadWindow(window, pageUrl(settingsPage, {
    server: preference?.href ?? '',
    retry: retry ? '1' : '',
    ...(serverAppearance && { lang: serverAppearance.language, theme: serverAppearance.theme }),
  }), source);
  if (!loaded || loaded.signal.aborted) return;
  loaded.release();
  window.show();
  sendOnboardingUpdates(window, updates.read());
}

/** The app ends with this window once the uninstall is done. */
async function showUninstall() {
  if (uninstaller || changingConnection) {
    (uninstaller?.window ?? settings ?? current?.window)?.focus();
    return;
  }
  settings?.destroy();
  const parent = current?.window;
  const source = windows.signalFor(parent);
  const window = onboardingWindow(parent, 640);
  const opened = { window, target: uninstallTarget(), removed: false };
  uninstaller = opened;
  window.on('closed', () => {
    uninstaller = undefined;
    if (opened.removed) finishUninstall();
    else if (uninstallOnly) {
      // The uninstaller closed the app before it asked.
      app.relaunch({ args: [] });
      app.exit(uninstallExit.cancel);
    }
  });
  const { server, folder } = opened.target;
  const loaded = await loadWindow(window, pageUrl(uninstallPage, {
    ...(server && { server }), ...(folder && { folder }), ...(preference && { remote: '1' }),
    ...(serverAppearance && { lang: serverAppearance.language, theme: serverAppearance.theme }),
  }), source);
  if (!loaded || loaded.signal.aborted) return;
  loaded.release();
  window.show();
  window.focus();
}

async function uninstall({ deleteData, stopAgents, appOnly }) {
  const { window, target } = uninstaller;
  const withServer = !!target.command && !appOnly;
  if (withServer) {
    const blocked = await uninstallServer(target.command, { deleteData, stopAgents }, logPath());
    if (blocked) return { blocked };
  }
  const appStays = app.isPackaged && await removeProgram(process.execPath, path => shell.trashItem(path), fault);
  uninstaller.removed = true;
  // The workspace has no server any more, or no app to come back to.
  window.setParentWindow(null);
  current?.window.destroy();
  return { serverStays: !!target.server && !withServer, appStays };
}

/** What cannot go while the app runs. Nothing may write to the app's folder after this. */
function finishUninstall() {
  removeDesktopAppLeftovers(process.env, process.pid);
  if (app.isPackaged && !uninstallOnly) removeProgramAfterQuit(process.execPath);
  app.exit(uninstallOnly ? uninstallExit.remove : 0);
}

/** An uninstall nobody is there to answer: everything the window removes by default, or nothing. */
async function uninstallQuietly() {
  const { command } = uninstallTarget();
  const blocked = command && await uninstallServer(command, {}, logPath());
  if (blocked) app.exit(1);
  else finishUninstall();
}

/** Lets the server the app installed notice when the app is gone. Windows runs the app before it removes it. */
function rememberAppLocation() {
  if (!app.isPackaged || process.platform === 'win32' || uninstallTarget().server !== 'app') return;
  // A Mac app outside Applications may be a copy that is about to move, or on a disk image.
  if (mac && !app.isInApplicationsFolder()) return;
  try {
    saveDesktopAppLocation(process.env, mac ? macBundle(process.execPath) : process.execPath);
  } catch (error) { fault(error); }
}

function openFindBar(window) {
  return createFindBar(window, {
    createView: () => new WebContentsView({
      webPreferences: { ...windowPreferences, preload: assetsPath('dist', 'find-bar-page.cjs') },
    }),
    url: onboardingOrigin + findPage,
    text: () => {
      const language = appLanguage();
      const { find, findPrevious, findNext, findClose } = labels[language];
      return { language, find, previous: findPrevious, next: findNext, close: findClose };
    },
    fault,
  });
}

function present(loaded, server, restore) {
  if (!loaded || loaded.signal.aborted) return false;
  const { window } = loaded;
  const previous = current?.window;
  loaded.release();
  current = { window, server, findBar: server && openFindBar(window) };
  settings?.setParentWindow(window);
  uninstaller?.window.setParentWindow(window);
  window.once('closed', () => {
    if (current?.window === window) current = undefined;
  });
  serverAppearance = undefined;
  if (!server) applyOnboardingAppearance(window, desktopPreferences.appearance);
  else setMenu();
  restoration.show(window, { connected: !!server, keepFocus: !!(server && settings), restore });
  previous?.destroy();
  // The waiting page can request its first check only after it owns the main window.
  if (server) window.webContents.send(channels.readAppearance);
  else requestWaitingCheck(window);
  publishWindowUpdates(updates.read());
  return true;
}

/** The main window while no workspace is open: the first-run choices, or the page that waits for the chosen server. */
async function showDisconnected(signal = windows.signalFor(current?.window)) {
  const firstRun = !preference && !await isLocalInstalled();
  if (signal.aborted) return false;
  const loaded = firstRun
    ? await loadWindow(onboardingWindow(undefined, 630), pageUrl(settingsPage, { firstRun: '1' }), signal)
    : await loadWindow(onboardingWindow(), pageUrl(waitingPage, { server: waitingServer() }), signal);
  const shown = present(loaded, null);
  // The main window now offers the same choices. Closing settings aborts a setup started there, so it waits until the page is shown.
  if (shown && firstRun) settings?.destroy();
  return shown;
}

function openExternal(address) {
  const url = webAddress(address);
  if (url) shell.openExternal(url.href).catch(fault);
}

async function openWorkspace(url, signal, bounds) {
  if (signal.aborted) return null;
  const area = bounds ?? (current?.server ? current.window.getContentBounds() : { width: 1280, height: 800 });
  const workspace = {
    origin: url.origin,
    setupAppearance: desktopPreferences.appearance,
    notifications: Notification.isSupported() ? {
      token: desktopPreferences.notificationToken(url.origin),
      openedAt: Date.now(),
      deviceName: hostname().trim().slice(0, 80),
    } : undefined,
  };
  const window = createWindow(assetsPath('dist', 'server-page.cjs'), {
    // Saved restart bounds include the window frame.
    ...area, useContentSize: !bounds, backgroundColor: serverAppearance?.color ?? onboardingColor(), autoHideMenuBar: true,
    webPreferences: { partition: workspacePartition },
  }, window => leaveWorkspace(window, 'close', () => {
    saveOnQuit();
    window.destroy();
  }).catch(fault));
  const contents = window.webContents;
  workspaceBoot.set(contents, workspace);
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
      restoration.remember(workspaceSnapshot(false));
      showDisconnected(windows.signalFor(window)).catch(fault);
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

function onboardingCommand(channel, pages, action) {
  ipcMain.handle(channel, (event, ...args) => {
    const window = [settings, uninstaller?.window, current?.server ? undefined : current?.window]
      .find(candidate => pages.some(page => trustedOnboarding(candidate, event, page)));
    if (!window) throw new Error('Unexpected onboarding sender');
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
      const { leaveWarning, stayButton, leaveButton } = labels[appLanguage()];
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
  if (result.state === 'notInstalled' && !connectionWindow() && !changingConnection) {
    await showDisconnected(signal);
    return 'notInstalled';
  }
  // While setup or a connection change runs, a silent server is not a failed start.
  if (!result.url) return changingConnection ? 'busy' : result.state ?? 'waiting';
  return changeConnection(async () => {
    const restore = workspaceRestore(restoration.read(), result.url, screen.getAllDisplays(), screen.getPrimaryDisplay());
    let loaded = await openWorkspace(restore.url, signal, restore.bounds).catch(() => null);
    if (!loaded && restore.url !== result.url) {
      loaded = await openWorkspace(result.url, signal, restore.bounds).catch(() => null);
    }
    if (!present(loaded, result.url)) return 'waiting';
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
    onboardingCommand(onboardingChannels[command], [waitingPage, settingsPage], (_window, ...args) => action(...args));
  }
}

function sendOnboardingUpdates(window, state) {
  if (window && !window.isDestroyed() &&
      [waitingPage, settingsPage].some(page => atOnboardingPage(window.webContents.getURL(), page))) {
    window.webContents.send(onboardingChannels.updatesChanged, state);
  }
}

function publishWindowUpdates(state) {
  if (connectedOrigin(current?.window.webContents)) current.window.webContents.send(channels.updatesChanged, state);
  if (!current?.server) sendOnboardingUpdates(current?.window, state);
  sendOnboardingUpdates(settings, state);
}

function workspaceSnapshot(backgroundRestore) {
  if (!current?.server) {
    const pending = restoration.read();
    return pending && { ...pending, backgroundRestore };
  }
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
  onboardingCommand(onboardingChannels.openSettings, [waitingPage], (_window, options) => showSettings(options));
  onboardingCommand(onboardingChannels.checkConnection, [waitingPage, settingsPage], checkConnection);
  onboardingCommand(onboardingChannels.closeSettings, [settingsPage], window => window.close());
  onboardingCommand(onboardingChannels.connect, [settingsPage], (window, address) => changeConnection(async () => {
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
  onboardingCommand(onboardingChannels.install, [settingsPage], (window, language) => changeConnection(() =>
    windows.install(window, signal => installLocal(window, language, signal))));
  onboardingCommand(onboardingChannels.cancelInstall, [settingsPage], windows.cancelInstall);
  onboardingCommand(onboardingChannels.saveAppearance, [settingsPage], (window, key, value) => {
    if (current?.server || new URL(window.webContents.getURL()).searchParams.get('firstRun') !== '1')
      throw new Error('Desktop appearance is chosen during onboarding');
    const appearance = desktopPreferences.saveAppearance(key, value);
    applyOnboardingAppearance(window, appearance);
    return appearance;
  });
  onboardingCommand(onboardingChannels.openServerGuide, [settingsPage], () =>
    shell.openExternal(serverGuide(appLanguage())));
  onboardingCommand(onboardingChannels.uninstall, [uninstallPage], (window, options) =>
    changeConnection(() => windows.install(window, () => uninstall(options))));
  onboardingCommand(onboardingChannels.closeUninstall, [uninstallPage], window => window.close());
  onboardingCommand(onboardingChannels.openUninstallGuide, [uninstallPage], () =>
    shell.openExternal(uninstallGuide(appLanguage())));
  onboardingCommand(onboardingChannels.openDataFolder, [uninstallPage], async () => {
    const error = await shell.openPath(uninstaller.target.folder);
    if (error) throw new Error(error);
  });
  onboardingCommand(onboardingChannels.openLog, [settingsPage, uninstallPage], async () => {
    const error = await shell.openPath(logPath());
    if (error) throw new Error(error);
  });
  // A loading workspace needs its bootstrap values before it becomes the current window.
  ipcMain.on(channels.bootstrap, event => {
    const workspace = workspaceBoot.get(event.sender);
    const frame = event.senderFrame;
    event.returnValue = workspace && frame && frame === event.sender.mainFrame && frame.origin === workspace.origin
      ? workspace : null;
  });
  ipcMain.handle(channels.openSettings, event => {
    if (!trustedWorkspace(event)) throw new Error('Unexpected workspace sender');
    return showSettings();
  });
  ipcMain.handle(channels.openUninstall, event => {
    if (!trustedWorkspace(event)) throw new Error('Unexpected workspace sender');
    return showUninstall();
  });
  ipcMain.on(channels.appearance, (event, value) => {
    if (!trustedWorkspace(event) || !value || typeof value !== 'object') return;
    const language = matchUiLocale([value.locale]) ?? systemLocale();
    const theme = themeSource(value.theme);
    const color = typeof value.color === 'string' && /^#[a-f0-9]{6}$/i.test(value.color) ? value.color : undefined;
    const changedLanguage = language !== appLanguage();
    serverAppearance = { color, language, theme };
    if (color) current.window.setBackgroundColor(color);
    nativeTheme.themeSource = theme;
    if (changedLanguage) setMenu();
  });
  ipcMain.handle(channels.showNotification, (event, value) => {
    if (!trustedWorkspace(event)) throw new Error('Unexpected workspace sender');
    const payload = pushPayloadSchema.parse(value);
    const { window, server } = current;
    const target = new URL(payload.url, server);
    if (target.origin !== server.origin || !Notification.isSupported()) return;
    const notification = new Notification({
      title: payload.title, body: payload.body, icon: appIcon,
    });
    const release = () => { activeNotifications.delete(notification); };
    notification.once('click', () => {
      release();
      if (current?.window !== window || connectedOrigin(window.webContents) !== target.origin) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      window.webContents.send(channels.openNotification, target.pathname + target.search);
    });
    notification.once('close', release);
    notification.once('failed', (_event, error) => { release(); fault(error); });
    activeNotifications.add(notification);
    try { notification.show(); }
    catch (error) { release(); throw error; }
  });
}

async function installLocal(window, language, signal) {
  try {
    // A failure shown behind the settings window is out of date once setup runs again.
    if (current && !current.server) requestWaitingCheck(current.window);
    let local = await discoverLocal();
    if (signal.aborted) return 'cancelled';
    if (local.state !== 'serving') {
      const installers = join(app.isPackaged ? process.resourcesPath : assetsPath(), 'installers');
      const outcome = await runInstaller(installers, matchUiLocale([language]) ?? desktopPreferences.appearance.language, logPath(),
        installationPath(process.env), productFolders(process.env).desktopNode, signal, step => {
          if (!signal.aborted) window.webContents.send(onboardingChannels.installProgress, step);
        });
      if (outcome !== 'done') return outcome;
      rememberAppLocation();
      local = await discoverLocal();
    }
    if (signal.aborted) return 'cancelled';
    if (local.state === 'serving') {
      return await switchWorkspace(local.url, null, signal)
        ? 'done' : 'cancelled';
    }
    if (!await leaveWorkspace(current?.window, 'switch', () => rememberConnection(null), signal)) return 'cancelled';
    if (signal.aborted) return 'cancelled';
    if (current?.server) {
      if (!await showDisconnected(signal)) return 'cancelled';
    } else {
      requestWaitingCheck(current.window);
    }
    // The installer leaves alone an installation it did not make, so only its owner can start it.
    return 'stopped';
  } catch (error) {
    if (signal.aborted) return 'cancelled';
    fault(error);
    return 'other';
  }
}

/** The connected server's language wins over the first-screen choice. */
function appLanguage() {
  return serverAppearance?.language ?? desktopPreferences.appearance.language;
}

/** Like Chrome's console shortcut: open the tools on the Console panel, or close them. */
function toggleConsole() {
  const contents = BrowserWindow.getFocusedWindow()?.webContents;
  if (!contents) return;
  if (contents.isDevToolsOpened()) {
    contents.closeDevTools();
    return;
  }
  contents.once('devtools-opened', () => {
    contents.devToolsWebContents.executeJavaScript("DevToolsAPI.showPanel('console')").catch(fault);
  });
  contents.openDevTools();
}

function setMenu() {
  const text = labels[appLanguage()];
  const item = (role, key = role) => ({ role, label: text[key] });
  const separator = { type: 'separator' };
  const openSettings = { label: text.settings, accelerator: 'CmdOrCtrl+Shift+,', click: () => showSettings().catch(fault) };
  const uninstallApp = { label: text.uninstall, click: () => showUninstall().catch(fault) };
  const reload = {
    label: text.reload, accelerator: 'CmdOrCtrl+R',
    click: () => { if (current?.window.isFocused()) retry().catch(fault); },
  };
  const update = desktopUpdateMenuItem(text);
  const appMenu = mac ? {
    role: 'appMenu', submenu: [
      item('about'), update, separator, openSettings, uninstallApp, separator, item('services'),
      separator, item('hide'), item('hideOthers'), item('unhide'), separator, item('quit'),
    ],
  } : { label: 'alpacawork', submenu: [item('about'), separator, openSettings, update, uninstallApp, separator, item('quit')] };
  const findItem = (label, accelerator, act) => ({
    label, accelerator, enabled: !!current?.findBar,
    click: () => { if (current?.window.isFocused()) act(current.findBar); },
  });
  const editMenu = {
    role: 'editMenu', label: text.edit, submenu: [
      item('undo'), item('redo'), separator, item('cut'), item('copy'), item('paste'),
      ...(mac ? [item('pasteAndMatchStyle')] : []),
      item('delete'), ...(mac ? [] : [separator]), item('selectAll'),
      separator,
      findItem(text.find, 'CmdOrCtrl+F', findBar => findBar.show()),
      findItem(text.findNext, 'CmdOrCtrl+G', findBar => findBar.step(true)),
      findItem(text.findPrevious, 'CmdOrCtrl+Shift+G', findBar => findBar.step(false)),
    ],
  };
  const viewMenu = {
    label: text.view, submenu: [
      reload,
      ...(mac ? [separator, item('resetZoom'), item('zoomIn'), item('zoomOut'),
        separator, item('togglefullscreen', 'fullScreen')] : []),
      separator, item('toggleDevTools', 'developerTools'),
      {
        label: text.javascriptConsole, accelerator: 'CmdOrCtrl+Alt+J',
        click: toggleConsole,
      },
      { ...item('toggleDevTools', 'developerTools'), accelerator: 'F12', visible: false },
    ],
  };
  const menu = [appMenu, editMenu, viewMenu];
  if (mac) {
    menu.push({
      role: 'windowMenu', label: text.window,
      submenu: [item('minimize'), item('zoom'), separator, item('front')],
    });
  }
  const aboutIconPath = mac ? undefined : (
    app.isPackaged ? join(process.resourcesPath, 'icon.png') : assetsPath('..', 'web', 'public', 'icons', 'icon-512-x3.png')
  );
  app.setAboutPanelOptions(aboutPanelOptions(app.getVersion(), text, aboutIconPath));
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
  const text = labels[appLanguage()];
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
  if (uninstallOnly && process.argv.includes(quietArgument)) return uninstallQuietly();
  // Packaged builds use the icon in the app bundle. Override the stock Electron Dock icon in development.
  if (!app.isPackaged) app.dock?.setIcon(dockIcon);
  desktopPreferences = openDesktopPreferences(join(app.getPath('userData'), 'desktop-preferences.json'), systemLocale(), preferencesFault);
  nativeTheme.themeSource = desktopPreferences.appearance.theme;
  nativeTheme.on('updated', () => {
    settings?.setBackgroundColor(onboardingColor());
    if (!current?.server) current?.window.setBackgroundColor(onboardingColor());
  });
  initializeOnboarding();
  restrictPermissions(session.fromPartition(workspacePartition), connectedOrigin);
  windowStateStore = createWindowStateStore(userData);
  try {
    restoration.remember(windowStateStore.consume());
  } catch (error) {
    fault(error);
  }
  updates = createDesktopUpdates({
    app,
    platform: process.platform,
    updater: app.isPackaged ? electronUpdater.autoUpdater : null,
    nativeUpdater,
    powerMonitor,
    store: createUpdaterStore(userData, fault),
    restartContext: () => ({
      isInstalling: windows.isInstalling(),
      changingConnection,
      settingsOpen: !!(uninstaller ?? connectionWindow()),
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
  if (!uninstallOnly) app.once('will-quit', updates.start());
  wireCommands();
  setMenu();
  try {
    preference = await readPreference(preferenceFile());
  } catch (error) {
    fault(error);
  }
  if (uninstallOnly) return showUninstall();
  rememberAppLocation();
  await showDisconnected();
}

// Electron's default folder differs on each OS; the app keeps its files beside the server's.
const userData = productFolders(process.env).desktop;
mkdirSync(userData, { recursive: true, mode: 0o700 });
app.setPath('userData', userData);
app.setPath('sessionData', userData);
if (process.platform === 'win32') app.setAppUserModelId('com.alpacakit.alpacawork');

if (!app.requestSingleInstanceLock()) {
  app.exit(uninstallOnly ? 1 : 0);
} else {
  app.on('second-instance', () => (uninstaller?.window ?? settings ?? current?.window)?.focus());
  app.on('window-all-closed', () => {
    if (!updates?.quitCommitted()) app.quit();
  });
  app.on('before-quit', event => {
    if (uninstaller?.removed) return finishUninstall();
    if (uninstaller && windows.isInstalling()) {
      event.preventDefault();
      return;
    }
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
