import { POLL_INTERVAL_MS } from '@alpacawork/backend/test-dist/poll-interval.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';

/** Start the receiver server with its 1s scheduler polling interval deferred for deterministic fixture tests. */
export async function startServerWithoutPolling(
  ...args: Parameters<typeof startServer>
): Promise<Awaited<ReturnType<typeof startServer>>> {
  const interval = globalThis.setInterval;
  globalThis.setInterval = ((callback: Parameters<typeof setInterval>[0], ms?: number, ...rest: unknown[]) =>
    interval(callback, ms === POLL_INTERVAL_MS ? 3_600_000 : ms, ...rest)) as typeof setInterval;
  try {
    return await startServer(...args);
  } finally {
    globalThis.setInterval = interval;
  }
}
