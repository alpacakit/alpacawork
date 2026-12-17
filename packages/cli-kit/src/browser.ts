/** Opening a URL in the browser of the person at this terminal: one launcher per platform, shared by setup and `alpacawork open`. */
import { browserCommand, type CommandPlan } from '@alpacawork/core';
import { spawn } from 'node:child_process';

/** Why no browser was opened: `remote` over SSH (the browser is on another PC), `no-browser` when this host has none to start. */
export type BrowserOutcome = 'opened' | 'remote' | 'no-browser';
type Launch = (command: string, args: string[]) => Promise<void>;

const spawnLauncher = ({ command, args, ...options }: CommandPlan): Promise<void> => new Promise<void>((resolve, reject) => {
  const child = spawn(command, args, { ...options, stdio: 'ignore', detached: true, shell: false });
  const timeout = setTimeout(() => reject(new Error('Browser launcher did not finish')), 5_000);
  child.once('error', error => { clearTimeout(timeout); reject(error); });
  child.once('spawn', () => child.unref());
  child.once('exit', code => { clearTimeout(timeout); code === 0 ? resolve() : reject(new Error('Browser launcher failed')); });
});

export async function openBrowser(url: string, env: Readonly<NodeJS.ProcessEnv>, options: { platform?: string; launch?: Launch } = {}): Promise<BrowserOutcome> {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return 'remote';
  try {
    const launcher = browserCommand(url, env, options.platform);
    if (!launcher) return 'no-browser';
    if (options.launch) await options.launch(launcher.command, launcher.args);
    else await spawnLauncher(launcher);
    return 'opened';
  }
  catch { return 'no-browser'; }
}
