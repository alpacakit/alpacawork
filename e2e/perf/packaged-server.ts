/** Start the packaged CLI boundary; published images contain no test-dist modules. */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { commandHeaders } from '../../tests/helpers/command-fetch.ts';
export async function startPackagedServer(release: string, root: string, port = 0, inspect = false) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ALPACAWORK_')));
  // HOME never holds the workspace itself, so it is a folder of its own.
  const home = mkdtempSync(join(tmpdir(), 'packaged-server-home-'));
  Object.assign(env, { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache') });
  const child = spawn(process.execPath, [...inspect ? ['--inspect=127.0.0.1:0'] : [], join(release, 'apps/backend/dist/backend.js'), '--workspace', root,
    'workspace', 'serve', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', errors = '', url: string | undefined;
  child.stdout.on('data', bytes => {
    output += bytes;
    for (const line of output.split('\n')) {
      try { const value = JSON.parse(line); if (typeof value.url === 'string') url = value.url; } catch {}
    }
  });
  child.stderr.on('data', bytes => { errors += bytes; });
  const exited = new Promise<void>((done, fail) => { child.once('exit', () => done()); child.once('error', fail); });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    child.kill('SIGTERM');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([exited, new Promise<void>(done => { timer = setTimeout(() => { child.kill('SIGKILL'); done(); }, 5000); })]); await exited; }
    finally { clearTimeout(timer); rmSync(home, { recursive: true, force: true }); }
  };
  for (let n = 0; n < 300; n++) {
    if (url) return { url, close, pid: child.pid!, inspectorUrl: /ws:\/\/127\.0\.0\.1:[^\s]+/.exec(errors)?.[0] };
    if (child.exitCode !== null || child.signalCode !== null) break;
    await delay(100);
  }
  await close();
  throw new Error('Packaged server did not become ready: ' + errors);
}

/** A fresh serve works at full CPU for tens of seconds after it starts on the perf workspace (17-50s here), and pages and
 * reloads wait on it meanwhile: that is the server's, and it would fall into whichever window came first. Waits until the
 * serve process (`pid`, Linux) has used under 10% of a core for 3s in a row; answering requests alone is not enough. */
export async function untilServeIdle(pid: number, limitMs = 180_000) {
  const cpuMs = () => { const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' '); return (Number(fields[11]) + Number(fields[12])) * 10; };
  const began = Date.now();
  let last = cpuMs(), quiet = 0;
  while (quiet < 3 && Date.now() - began < limitMs) {
    await delay(1000);
    const now = cpuMs();
    quiet = now - last < 100 ? quiet + 1 : 0;
    last = now;
  }
  return Date.now() - began;
}

/** Writes your comment on `task` through serve's command, as the screen writes it (serve sees no write it did not make). */
export async function commentThroughServe(url: string, task: string, title: string, description: string) {
  const { task: current } = await (await fetch(new URL(`/api/task/view?task=${task}`, url))).json() as { task: { hash: string } };
  const body = { task, title, description, expectedTaskHash: current.hash };
  const sent = await fetch(new URL('/api/commands/task/comment', url), { method: 'POST', body: JSON.stringify(body),
    headers: Object.fromEntries(commandHeaders(body, { 'content-type': 'application/json' })) });
  if (!sent.ok) throw new Error(`comment: ${sent.status} ${await sent.text()}`);
}
