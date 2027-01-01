import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import type { Environment } from './types.js';

/**
 * The PATH is made by the startup files of the user's shell, so only that shell can tell it. It starts as a terminal
 * starts it (interactive and login: a program may be added in the files of either), without a terminal of its own.
 * Those files may print anything first, so the answer is the line after a mark made for this question. (It cannot come
 * on a descriptor of its own: bash closes those of an interactive login shell.) Nothing after that line is waited for:
 * a program the files leave running may keep the output open.
 */
export function posixTerminalPath(env: Environment, timeoutMs: number, shell = userInfo().shell || '/bin/sh',
  running: (shell: number | null) => void = () => {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const mark = randomUUID();
    const child = spawn(shell, ['-ilc', `echo; echo ${mark}; /usr/bin/printenv PATH`],
      { env, cwd: env.HOME || undefined, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    if (child.pid !== undefined) running(child.pid);
    child.once('exit', () => running(null));
    const refuse = (why: string) => reject(new Error(`${shell} did not tell its PATH: ${why}`));
    const timer = setTimeout(() => {
      refuse(`no answer in ${timeoutMs} ms`);
      child.stdout.destroy();
      if (child.exitCode !== null || child.signalCode !== null) return;
      try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* The shell ended as the time ran out. */ }
    }, timeoutMs);
    // The limit holds until both have ended: the shell, also one that answered, and the output, which a program the
    // shell left running may keep open.
    child.once('close', () => clearTimeout(timer));
    child.once('error', error => { clearTimeout(timer); refuse(error.message); });
    const answer = new RegExp(`^${mark}\\n(.*)\\n`, 'm');
    let text = '';
    child.stdout.setEncoding('utf8').on('data', (part: string) => {
      text += part;
      const path = answer.exec(text)?.[1];
      if (path === undefined) return;
      resolve(path);
      child.stdout.destroy();
    });
    child.stdout.once('close', () => refuse('it ended without one'));
  });
}
