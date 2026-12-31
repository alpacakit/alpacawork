/** The process that starts the agents' checks for another one; see probe.ts. */
import { platform } from '@alpacawork/core';
import { StringDecoder } from 'node:string_decoder';
import { externalGroupEntry } from '../app-paths.js';
import type { Probe } from './probe.js';

export type ProbeRequest = { argv: readonly string[]; cwd: string; env: Record<string, string>; input: string | null; limit: number; captureStderr: boolean };
export type ProbeMessage = { type: 'start'; id: number; request: ProbeRequest } | { type: 'abort'; id: number };
export type ProbeAnswer = { id: number; probe: Probe };

function run({ argv, cwd, env, input, limit, captureStderr }: ProbeRequest, signal: AbortSignal): Promise<Probe> {
  return new Promise(resolve => {
    let launched: ReturnType<typeof platform.run.spawnGroup>;
    try {
      launched = platform.run.spawnGroup(argv[0]!, argv.slice(1), { cwd, env,
        stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] }, externalGroupEntry(import.meta.url));
    } catch {
      resolve({ status: null, stdout: '', failed: true });
      return;
    }
    const { child, group } = launched;
    let stdout = '', stderr = '', size = 0, failed = false;
    const decoder = new StringDecoder('utf8'), stderrDecoder = captureStderr ? new StringDecoder('utf8') : undefined;
    const stop = () => { if (group) platform.run.forceStop(group); };
    const abort = () => { failed = true; stop(); };
    signal.addEventListener('abort', abort, { once: true });
    for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (data: Buffer) => {
      size += data.length;
      if (size > limit) abort();
      else if (stream === child.stdout) stdout += decoder.write(data);
      else if (stderrDecoder) stderr += stderrDecoder.write(data);
    });
    if (input !== null) { child.stdin!.on('error', () => { failed = true; }); child.stdin!.end(input); }
    child.once('error', () => { failed = true; });
    child.once('close', (status, exitSignal) => {
      signal.removeEventListener('abort', abort);
      stop();
      resolve({ status, stdout: stdout + decoder.end(), ...(stderrDecoder && { stderr: stderr + stderrDecoder.end() }), failed: failed || exitSignal !== null });
    });
  });
}

const running = new Map<number, AbortController>();
process.on('message', async (message: ProbeMessage) => {
  if (message.type === 'abort') { running.get(message.id)?.abort(); return; }
  const controller = new AbortController();
  running.set(message.id, controller);
  const probe = await run(message.request, controller.signal);
  running.delete(message.id);
  if (process.connected) process.send!({ id: message.id, probe } satisfies ProbeAnswer, undefined, undefined, () => {});
});
// The process that asked has ended: so do the programs started for it.
process.on('disconnect', () => {
  for (const controller of running.values()) controller.abort();
  process.exit();
});
