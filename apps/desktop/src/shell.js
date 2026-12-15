const onboarding = window.alpacaworkOnboarding;
const host = {
  ...onboarding,
  async connectServerUrl(url) {
    const result = await onboarding.connectServerUrl(url);
    if (result.issue) throw result.issue;
    return result.connected;
  },
};

export const {
  tryServerConnection, localServerStatus, openConnectionSettings, installLocal, cancelInstall,
  openInstallLog, connectServerUrl, readServerUrl, closeSettings, onLocalServerConnected, onRetryConnection,
} = host;
