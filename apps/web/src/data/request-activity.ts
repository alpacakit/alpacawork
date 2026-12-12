/** Finite HTTP work across JSON, file, upload and voice adapters; streams such as SSE stay outside. */
let pending = 0;
export const requestsPending = () => pending > 0;
export async function withRequestActivity<T>(send: () => Promise<T>): Promise<T> {
  pending++;
  try { return await send(); }
  finally { pending--; }
}
/** Raw adapters share the same activity owner as createApi. */
export const trackedFetch: typeof fetch = (...args) => withRequestActivity(() => fetch(...args));
