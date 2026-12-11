// The onboarding pages use this interface for native actions and notifications.
function invoke(command, args) {
  return window.__TAURI__.core.invoke(command, args);
}

export function tryServerConnection() {
  return invoke('try_server_connection');
}

export function localServerStatus() {
  return invoke('local_server_status');
}

export function openConnectionSettings({ locale, dark, firstRun }) {
  return invoke('open_waiting_connection_settings', { locale, dark, firstRun });
}

export async function installLocal(lang, onStep) {
  const progress = new window.__TAURI__.core.Channel();
  progress.onmessage = onStep;
  return invoke('install_local_server', { lang, progress });
}

export function cancelInstall() {
  return invoke('cancel_local_install');
}

export function openInstallLog() {
  return invoke('open_install_log');
}

export function connectServerUrl(url) {
  return invoke('connect_server_url', { url });
}

export function readServerUrl() {
  return invoke('read_server_url');
}

export function closeSettings() {
  return invoke('close_connection_settings');
}

export function onLocalServerConnected(listener) {
  window.addEventListener('alpacawork:local-server-connected', listener);
}

export function onRetryConnection(listener) {
  window.addEventListener('alpacawork:retry-connection', listener);
}
