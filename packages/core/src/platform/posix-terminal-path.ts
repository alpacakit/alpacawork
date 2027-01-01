import { spawn } from 'node:child_process';
import { userInfo } from 'node:os';
import type { Readable } from 'node:stream';
import type { Environment } from './types.js';

/**
 * The PATH is made by the startup files of the user's shell, so only that shell can tell it. It starts as a terminal
 * starts it (interactive and login: a program may be added in the files of either), without a terminal of its own.
 * The answer comes on a descriptor of its own, because those files may print anything to the usual ones. It ends at
 * the first line: a program they leave running may keep that descriptor open.
 */
export function posixTerminalPath(env: Environment, timeoutMs: number, shell = userInfo().shell || '/bin/sh'): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(shell, ['-ilc', '/usr/bin/printenv PATH >&3'], { env, cwd: env.HOME || undefined, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
    const answer = child.stdio[3] as Readable;
    const refuse = (why: string) => reject(new Error(`${shell} did not tell its PATH: ${why}`));
    const timer = setTimeout(() => {
      refuse(`no answer in ${timeoutMs} ms`);
      answer.destroy();
      try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* The shell ended as the time ran out. */ }
    }, timeoutMs);
    // A shell that answered keeps the same limit, so none outlives it.
    child.once('exit', () => clearTimeout(timer));
    child.once('error', error => { clearTimeout(timer); refuse(error.message); });
    let text = '';
    answer.setEncoding('utf8').on('data', (part: string) => {
      text += part;
      const end = text.indexOf('\n');
      if (end < 0) return;
      resolve(text.slice(0, end));
      answer.destroy();
    });
    answer.once('close', () => refuse('it ended without one'));
  });
}
