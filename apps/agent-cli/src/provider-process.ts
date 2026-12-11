import { platform, type ProcessGroup } from '@alpacawork/core';
import type { ChildProcess, ChildProcessByStdio, SpawnOptions } from 'node:child_process';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { appRoot } from '../../../scripts/app-root.mjs';

const groups = new WeakMap<ChildProcess, ProcessGroup>();

/** Provider processes belong to their bridge, including when it replaces a provider between turns. */
export function startProvider<Stdin extends 'pipe' | 'ignore'>(command: string, args: readonly string[],
  options: Omit<SpawnOptions, 'stdio'> & { stdio: [Stdin, 'pipe', 'ignore' | 'inherit'] },
): ChildProcessByStdio<Stdin extends 'pipe' ? Writable : null, Readable, null> {
  const { child, group } = platform.run.spawnGroup(command, args, options, { withinParent: true,
    externalEntry: join(appRoot(import.meta.url), 'apps/backend/dist/windows-run.js') });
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
