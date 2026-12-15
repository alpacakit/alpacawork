export async function mayLeave(readRisk, confirm, signal, timeout = 1000) {
  if (signal.aborted) return false;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  let expired;
  const unavailable = new Promise(resolve => {
    expired = () => resolve(false);
    deadline.addEventListener('abort', expired, { once: true });
  });
  let atRisk;
  try {
    // The race ends the wait even if readRisk ignores the deadline it uses for cleanup.
    atRisk = await Promise.race([readRisk(deadline), unavailable]);
  } catch {
    atRisk = false;
  } finally {
    deadline.removeEventListener('abort', expired);
  }
  return !signal.aborted && (atRisk !== true || await confirm()) && !signal.aborted;
}
