export async function readLeaveStatus(readRisk, signal, timeout = 1000) {
  if (signal.aborted) return 'unknown';
  const expiresAt = performance.now() + timeout;
  const timer = new AbortController();
  const timeoutId = setTimeout(() => timer.abort(), timeout);
  const deadline = AbortSignal.any([signal, timer.signal]);
  let expired;
  const unavailable = new Promise(resolve => {
    expired = () => resolve(undefined);
    deadline.addEventListener('abort', expired, { once: true });
  });
  try {
    // The race ends the wait even if readRisk ignores the deadline it uses for cleanup.
    const atRisk = await Promise.race([readRisk(deadline), unavailable]);
    // A busy event loop can deliver the reply before running an expired timer.
    if (deadline.aborted || performance.now() >= expiresAt) return 'unknown';
    if (atRisk === false) return 'safe';
    if (atRisk === true) return 'at-risk';
    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    clearTimeout(timeoutId);
    deadline.removeEventListener('abort', expired);
  }
}

export async function mayLeave(readRisk, confirm, signal, timeout = 1000) {
  const status = await readLeaveStatus(readRisk, signal, timeout);
  return !signal.aborted && (status !== 'at-risk' || await confirm()) && !signal.aborted;
}
