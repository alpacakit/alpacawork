/** Bounded, owned child groups: shutdown and timeout reap npm's git descendants as well. No shell input. */
import { hasCode, platform } from '@alpacawork/core';
import { backendEntry } from '../app-paths.js';

export class FirstRunCommandFailure extends Error {
  constructor(readonly kind: 'missing' | 'timeout' | 'exit') { super(`Command ${kind}`); }
}
export type FirstRunCommand = (command: string, args: readonly string[], options: {
  env: NodeJS.ProcessEnv; signal?: AbortSignal; timeout?: number;
}) => Promise<string>;
export const runFirstRunCommand: FirstRunCommand = (command, args, options) => new Promise((resolve, reject) => {
  let launched: ReturnType<typeof platform.run.spawnGroup>;
  try {
    launched = platform.run.spawnGroup(command, args, { env: options.env, cwd: platform.user.home(options.env),
      stdio: ['ignore', 'pipe', 'ignore'], shell: false }, { externalEntry: backendEntry('windows-run') });
  } catch (error) {
    reject(new FirstRunCommandFailure(hasCode(error, 'ENOENT') ? 'missing' : 'exit'));
    return;
  }
  const { child, group } = launched;
  let output = '', size = 0, expired = false, closed = false, code: number | null = null;
  let failure: FirstRunCommandFailure | undefined, escalation: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    // A parent can exit on TERM while its child ignores it with stdout redirected. Always complete group escalation.
    if (!closed || escalation) return;
    clearTimeout(timer); options.signal?.removeEventListener('abort', stop);
    if (expired) reject(new FirstRunCommandFailure('timeout'));
    else if (failure) reject(failure);
    else if (code !== 0) reject(new FirstRunCommandFailure('exit'));
    else resolve(output);
  };
  const stop = () => {
    if (expired) return;
    expired = true;
    if (!group) return;
    const outcome = platform.run.requestStop(group);
    if (outcome === 'requested') {
      escalation = setTimeout(() => { platform.run.forceStop(group); escalation = undefined; finish(); }, 500);
    } else if (outcome === 'unavailable') platform.run.forceStop(group);
  };
  const timer = setTimeout(stop, options.timeout ?? 30_000);
  options.signal?.addEventListener('abort', stop, { once: true });
  if (options.signal?.aborted) stop();
  child.stdout!.on('data', chunk => { size += chunk.length; if (size > 1024 * 1024) stop(); else output += chunk; });
  child.once('error', error => { failure = new FirstRunCommandFailure((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'exit'); });
  child.once('close', result => { code = result; closed = true; finish(); });
});
