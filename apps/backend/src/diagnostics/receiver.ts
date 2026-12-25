import type { IncomingMessage, ServerResponse } from 'node:http';
import { screenSamplesDirectory } from '../host/screen-samples.ts';
import { ENDPOINT, MAX_REQUEST_BYTES, SERVER_TIMING, readSample } from './protocol.ts';
import { performanceWriter } from './writer.ts';

export function createWorkspacePerformanceReceiver(root: string, buildId: string) {
  return createPerformanceReceiver(screenSamplesDirectory(root), buildId, console.warn);
}

/** The time an API answer took here, for the page's own measurement of it; what is left of its wait is outside this handler. */
function timeAnswer(req: IncomingMessage, res: ServerResponse) {
  if (!req.url?.startsWith('/api/')) return;
  const began = performance.now(), writeHead = res.writeHead;
  res.writeHead = function (this: ServerResponse, ...head: unknown[]) {
    res.setHeader('Server-Timing', `${SERVER_TIMING};dur=${(performance.now() - began).toFixed(1)}`);
    return Reflect.apply(writeHead, res, head) as ServerResponse;
  } as typeof writeHead;
}

/** Shared by the built server and Vite. The adapter supplies its validated exact origin. */
export function createPerformanceReceiver(directory: string, buildId: string, warn: (message: string) => void) {
  const writer = performanceWriter(directory, warn);
  let active = 0, closed = false;
  const bodies = new Set<() => void>();
  return {
    /** Takes a sample (true), or starts timing any other answer for the caller to give (false). */
    handle(req: IncomingMessage, res: ServerResponse, origin: string): boolean {
      if (req.url?.split('?')[0] !== ENDPOINT) { timeAnswer(req, res); return false; }
      const reject = (status: number) => { res.writeHead(status, { Connection: 'close' }); res.end(); req.resume(); };
      if (req.method !== 'POST') { reject(405); return true; }
      if (!req.headers.origin || req.headers.origin !== origin) { reject(403); return true; }
      if (closed) { reject(503); return true; }
      if (active >= 8) { reject(429); return true; }
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') { reject(415); return true; }
      active++;
      let chunks: Buffer[] = [], bytes = 0, finished = false;
      const release = () => {
        if (finished) return false;
        finished = true; clearTimeout(deadline); bodies.delete(cancel); active--;
        req.off('data', data); req.off('end', end); req.off('error', cancel); res.off('close', cancel);
        chunks = []; return true;
      };
      const cancel = () => { if (release() && !res.writableEnded) reject(408); };
      const deadline = setTimeout(cancel, 2000);
      const data = (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_REQUEST_BYTES) { if (release()) reject(413); }
        else chunks.push(chunk);
      };
      const end = () => {
        let input: { buildId?: unknown } | null = null;
        try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* rejected below */ }
        if (!release()) return;
        // Before its shape: a page of another build may send another one, and only 409 tells it to stop.
        if (typeof input?.buildId === 'string' && input.buildId !== buildId) { reject(409); return; }
        const sample = readSample(input);
        if (!sample) { reject(400); return; }
        const saved = writer.write({ at: new Date().toISOString(), ...sample });
        if (!saved) { reject(429); return; }
        void saved.then(ok => { if (!res.destroyed) { res.writeHead(ok ? 204 : 503); res.end(); } });
      };
      bodies.add(cancel);
      req.on('data', data); req.once('end', end); req.once('error', cancel); res.once('close', cancel);
      return true;
    },
    async close() { closed = true; for (const cancel of bodies) cancel(); await writer.close(); },
  };
}
