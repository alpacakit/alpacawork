// The choices of the connection settings form, kept apart from the page so they can be tested without a webview.

/** The method the saved setting stands for, or null when it couldn't be read. */
export function savedMethod({ current, readFailed }) {
  if (readFailed) return null;
  return typeof current === 'string' ? 'manual' : 'auto';
}

/** The method the form starts on: the saved one, or setup when no server was found and this computer can prepare one. */
export function initialMethod({ current, readFailed, localSetup, issue }) {
  if (!readFailed && localSetup && current == null && issue === 'localUnavailable') return 'setup';
  return savedMethod({ current, readFailed }) ?? 'auto';
}

/** The desktop command for the chosen method, or the issue that keeps it from being sent. */
export function connectionRequest(method, url, language) {
  if (method === 'setup') return { command: 'use_local_server', args: { language } };
  if (method === 'auto') return { command: 'save_server_url', args: { url: null } };
  const address = url.trim();
  return address ? { command: 'save_server_url', args: { url: address } } : { issue: 'required' };
}
