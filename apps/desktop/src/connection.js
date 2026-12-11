// The choices of the connection settings form, kept apart from the page so they can be tested without a webview.

/** The method the saved setting stands for, or null when it couldn't be read. */
export function savedMethod({ current, readFailed }) {
  if (readFailed) return null;
  return typeof current === 'string' ? 'manual' : 'auto';
}

/** Prefer automatic discovery unless the person needs to choose an address. */
export function initialMethod({ current }, issue) {
  return typeof current === 'string' || issue === 'notInstalled' ? 'manual' : 'auto';
}

/** The command for the chosen connection method. */
export function connectionRequest(method, url) {
  if (method === 'auto') return { command: 'use_automatic_connection' };
  const address = url.trim();
  return address ? { command: 'connect_server_url', args: { url: address } } : { issue: 'required' };
}
