import { platform } from '@alpacawork/core';
import { startServer, type ServerOptions } from './server.js';

export async function serveUntilSignal(
  root: string,
  port: number,
  publish: (value: unknown) => void,
  options: ServerOptions = {},
): Promise<void> {
  let stop!: () => void;
  const stopped = new Promise<void>(resolve => { stop = resolve; });
  const unsubscribe = platform.service.onStop(stop);
  let drained = false;
  try {
    const app = await startServer(root, port, { ...options, installBuiltinAutomations: true, changeWatch: { home: platform.user.home() } });
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      publish({ url: app.url, publicUrl: app.publicUrl, connection: app.connection, root });
      await stopped;
    } finally { await app.close(); drained = true; }
  } finally {
    unsubscribe(drained);
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}
