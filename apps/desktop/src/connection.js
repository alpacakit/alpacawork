// The choices of the connection settings form, kept apart from the page so they can be tested without a webview.

/** The method the saved setting stands for, or null when it couldn't be read. */
export function savedMethod({ current, readFailed }) {
  if (readFailed) return null;
  return typeof current === 'string' ? 'manual' : 'auto';
}

/** Prefer automatic discovery where available until a server URL is saved. */
export function initialMethod({ current, localDiscoverySupported }) {
  return typeof current === 'string' || !localDiscoverySupported ? 'manual' : 'auto';
}

/** A null address selects automatic discovery. */
export function connectionRequest(method, url) {
  if (method === 'auto') return { url: null };
  const address = url.trim();
  return address ? { url: address } : { issue: 'required' };
}
