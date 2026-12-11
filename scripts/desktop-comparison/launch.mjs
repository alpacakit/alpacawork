import { promisify } from 'node:util';
import { once } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';

const runtime = import.meta.dirname;
const [engine, flag] = process.argv.slice(2);
const smoke = flag === '--smoke';
const programs = {
  electron: [join(runtime, 'Electron.app/Contents/MacOS/Electron'), join(runtime, 'electron-source')],
  tauri: [join(runtime, 'Tauri Comparison.app/Contents/MacOS/alpacawork-desktop')],
};
const [binary, ...args] = programs[engine];
const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'alpacawork-desktop-comparison-'));
const workspace = join(scratch, 'workspace');
const privateEnv = {
  PATH: '/usr/bin:/bin',
  HOME: join(scratch, 'home'),
  XDG_CONFIG_HOME: join(scratch, 'config'),
  XDG_DATA_HOME: join(scratch, 'data'),
  XDG_STATE_HOME: join(scratch, 'state'),
  XDG_CACHE_HOME: join(scratch, 'cache'),
  TMPDIR: join(scratch, 'tmp'),
};
const profile = join(scratch, 'electron');
const session = new AbortController();
process.once('SIGTERM', () => session.abort());
process.once('SIGINT', () => session.abort());
process.once('SIGHUP', () => session.abort());
const timeout = setTimeout(() => session.abort(), 30 * 60_000);
const children = [];

function run(executable, argv, options) {
  const child = spawn(executable, argv, options);
  const exit = new Promise(resolve => {
    child.once('error', error => resolve({ error }));
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  children.push({ child, exit });
  return { child, exit };
}

async function ready(child) {
  const lines = createInterface({ input: child.stdout });
  try {
    for await (const line of lines) {
      let url;
      try { url = new URL(JSON.parse(line).url); } catch { continue; }
      if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port) return url.href;
    }
    throw new Error('Synthetic server stopped before reporting its loopback address.');
  } finally {
    lines.close();
  }
}

async function smokeWindow(pid) {
  const { stdout } = await promisify(execFile)(process.env.COMPARISON_WINDOW_CHECK, [String(pid)], { timeout: 67_000 });
  console.log(stdout.trim());
  return null;
}

try {
  for (const [name, path] of Object.entries(privateEnv)) {
    if (name !== 'PATH') mkdirSync(path);
  }
  mkdirSync(profile);
  cpSync(join(runtime, 'fixture'), workspace, { recursive: true });
  const server = run(process.execPath, [
    join(runtime, 'server/apps/backend/dist/backend.js'), '--workspace', workspace, 'workspace', 'serve', '--port', '0',
  ], { cwd: workspace, env: privateEnv, stdio: ['ignore', 'pipe', 'inherit'] });
  const url = await Promise.race([
    ready(server.child),
    delay(30_000, undefined, { ref: false, signal: session.signal })
      .then(() => { throw new Error('Synthetic server did not start within 30 seconds.'); }),
  ]);
  const identity = await fetch(new URL('/api/identity', url), { signal: AbortSignal.timeout(5_000) });
  await identity.arrayBuffer();
  if (!identity.ok) throw new Error(`Synthetic server identity request returned ${identity.status}.`);

  if (smoke) {
    const page = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!page.ok || !(await page.text()).includes('<div id="root">')) {
      throw new Error('Synthetic server is not serving the workspace UI.');
    }
  }

  // The Tauri bundle has its own identifier; Electron gets an explicit per-launch userData path.
  const app = run(binary, [...args, url], {
    // The native windows use the login account's system services, while all app
    // storage follows the dedicated bundle identifier, userData and XDG paths.
    env: {
      ...privateEnv, HOME: homedir(), TMPDIR: tmpdir(),
      ALPACA_COMPARISON_PROFILE: profile, ALPACA_COMPARISON_SMOKE: smoke ? '1' : '0',
    }, stdio: 'inherit',
  });
  console.log(`Comparison: ${engine}, app PID ${app.child.pid}, synthetic server PID ${server.child.pid}.`);
  const outcome = await Promise.race([
    app.exit.then(status => ({ ...status, process: engine })),
    server.exit.then(status => ({ ...status, process: 'synthetic server' })),
    once(session.signal, 'abort').then(() => null),
    ...(smoke ? [smokeWindow(app.child.pid)] : []),
  ]);
  if (outcome && (smoke || outcome.process !== engine || outcome.code !== 0)) {
    throw new Error(`${outcome.process} stopped: ${outcome.error ?? outcome.signal ?? outcome.code}`);
  }
} finally {
  clearTimeout(timeout);
  for (const { child } of children.reverse()) child.kill('SIGTERM');
  const exited = Promise.all(children.map(({ exit }) => exit));
  if (!await Promise.race([exited.then(() => true), delay(3_000, false, { ref: false })])) {
    for (const { child } of children) child.kill('SIGKILL');
    await exited;
  }
  rmSync(scratch, { recursive: true, force: true });
}
