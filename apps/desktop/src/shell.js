// The onboarding pages use the same actions and notifications in both shells.
function invoke(command, args) {
  return window.__TAURI__.core.invoke(command, args);
}

const tauri = {
  tryServerConnection: () => invoke('try_server_connection'),
  localServerStatus: () => invoke('local_server_status'),
  openConnectionSettings: options => invoke('open_waiting_connection_settings', options),
  async installLocal(lang, onStep) {
    const progress = new window.__TAURI__.core.Channel();
    progress.onmessage = onStep;
    return invoke('install_local_server', { lang, progress });
  },
  cancelInstall: () => invoke('cancel_local_install'),
  openInstallLog: () => invoke('open_install_log'),
  connectServerUrl: url => invoke('connect_server_url', { url }),
  readServerUrl: () => invoke('read_server_url'),
  closeSettings: () => invoke('close_connection_settings'),
  onLocalServerConnected: listener => window.addEventListener('alpacawork:local-server-connected', listener),
  onRetryConnection: listener => window.addEventListener('alpacawork:retry-connection', listener),
};

const electron = window.alpacaworkOnboarding;
const host = electron ? {
  ...electron,
  async connectServerUrl(url) {
    const result = await electron.connectServerUrl(url);
    if (result.issue) throw result.issue;
    return result.connected;
  },
} : tauri;

export const {
  tryServerConnection, localServerStatus, openConnectionSettings, installLocal, cancelInstall,
  openInstallLog, connectServerUrl, readServerUrl, closeSettings, onLocalServerConnected, onRetryConnection,
} = host;
