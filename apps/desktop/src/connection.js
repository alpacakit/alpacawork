// The choices of the connection settings form, kept apart from the page so they can be tested without a webview.

/** The method the saved setting stands for, or null when it couldn't be read. */
export function savedMethod({ current, readFailed }) {
  if (readFailed) return null;
  return typeof current === 'string' ? 'manual' : 'auto';
}

/**
 * The method the form starts on: setup when no server was found and this computer can
 * prepare one, otherwise the saved one, otherwise automatic connection where the app can
 * find a server on this computer. Everywhere else it starts on the URL the person enters.
 */
export function initialMethod({ current, readFailed, localSetup, localDiscovery = true, issue }) {
  if (typeof current === 'string') return 'manual';
  if (!localDiscovery) return 'manual';
  if (readFailed) return 'auto';
  if (localSetup && issue === 'localUnavailable') return 'setup';
  return 'auto';
}

/** The notice shown when this computer has no server set up yet. */
export function firstRunNotice({ localSetup, localDiscovery }) {
  if (localSetup) return 'firstRun';
  return localDiscovery ? 'localUnavailable' : 'firstRunWsl';
}

/** The desktop command for the chosen method, or the issue that keeps it from being sent. */
export function connectionRequest(method, url, language) {
  if (method === 'setup') return { command: 'use_local_server', args: { language } };
  if (method === 'auto') return { command: 'save_server_url', args: { url: null } };
  const address = url.trim();
  return address ? { command: 'save_server_url', args: { url: address } } : { issue: 'required' };
}
