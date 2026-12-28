import { platform, type ProcessGroup } from '@alpacawork/core';
import type { ChildProcess, ChildProcessByStdio, SpawnOptions } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { externalGroupEntry } from '../../../scripts/app-root.mjs';

const groups = new WeakMap<ChildProcess, ProcessGroup>();
const entry = { ...externalGroupEntry(import.meta.url), withinParent: true };

/** Provider processes belong to their bridge, including when it replaces a provider between turns. */
export function startProvider<Stdin extends 'pipe' | 'ignore'>(command: string, args: readonly string[],
  options: Omit<SpawnOptions, 'stdio'> & { stdio: [Stdin, 'pipe', 'ignore' | 'inherit'] },
): ChildProcessByStdio<Stdin extends 'pipe' ? Writable : null, Readable, null> {
  const { child, group } = platform.run.spawnGroup(command, args, options, entry);
  if (group) groups.set(child, group);
  return child as ChildProcessByStdio<Stdin extends 'pipe' ? Writable : null, Readable, null>;
}

export function stopProvider(child: ChildProcess): void {
  const group = groups.get(child);
  if (!group) return;
  const result = platform.run.requestStop(group);
  if (result === 'gone') return;
  if (result === 'unavailable') {
    platform.run.forceStop(group);
    return;
  }
  const limit = setTimeout(() => platform.run.forceStop(group), 5000);
  limit.unref();
}

/** A bounded query owns the provider's process tree until its output has closed. */
export async function readProvider(command: string, args: readonly string[], options: {
  timeout: number; signal?: AbortSignal;
  /** What the provider writes to stderr when it goes on to wait for a person, who is not here: the query fails at once. */
  waitsForPerson?: RegExp;
}): Promise<string> {
  const { timeout, signal, waitsForPerson } = options;
  signal?.throwIfAborted();
  const { child, group } = platform.run.spawnGroup(command, args, { stdio: ['ignore', 'pipe', 'pipe'] }, entry);
  return new Promise((resolve, reject) => {
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let settled = false;
    const limit = 256 * 1024;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      signal?.removeEventListener('abort', abort);
      if (!error) {
        resolve(Buffer.concat(stdout).toString('utf8'));
        return;
      }
      try { if (group) platform.run.forceStop(group); }
      catch (cause) { error = new Error('Cannot stop provider query', { cause }); }
      child.stdout!.destroy();
      child.stderr!.destroy();
      reject(error);
    };
    const abort = () => finish(new Error('Provider query cancelled'));
    const deadline = setTimeout(() => finish(new Error('Provider query timed out')), timeout);
    signal?.addEventListener('abort', abort, { once: true });
    for (const [stream, output] of [[child.stdout!, stdout], [child.stderr!, stderr]] as const) {
      let size = 0;
      stream.on('data', (buffer: Buffer) => {
        size += buffer.length;
        if (size > limit) finish(new Error('Provider query exceeded its output limit'));
        else output.push(buffer);
        if (output === stderr && waitsForPerson?.test(Buffer.concat(stderr).toString('utf8')))
          finish(new Error('Provider query waits for a person'));
      });
      stream.on('error', finish);
    }
    child.once('error', finish);
    child.once('close', code => finish(code === 0 ? undefined :
      Object.assign(new Error('Provider query failed'), { stderr: Buffer.concat(stderr).toString('utf8') })));
  });
}
