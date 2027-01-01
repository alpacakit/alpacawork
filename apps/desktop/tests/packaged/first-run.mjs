// Start a built app that has no server and check what a new user meets: one window, whose choices are saved.
// Usage: node first-run.mjs <executable> [screenshot.png]
// Only Linux can give the app a temporary data folder, so Windows and Mac run this on CI machines only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [executable, screenshot] = process.argv.slice(2);
const linux = process.platform === 'linux';
if (!linux && !process.env.CI) throw new Error('This would change the settings of the alpacawork app on this PC');

const home = mkdtempSync(join(tmpdir(), 'alpacawork-first-run-'));
const appData = {
  linux: home,
  darwin: join(homedir(), 'Library', 'Application Support'),
  win32: process.env.APPDATA,
}[process.platform];
const userData = join(appData, 'alpacawork-desktop');

async function until(what, read) {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(200)) {
    const value = await read();
    if (value) return value;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const app = spawn(executable, ['--remote-debugging-port=0', ...(linux ? ['--no-sandbox'] : [])],
  { env: { ...process.env, XDG_CONFIG_HOME: home }, stdio: ['ignore', 'inherit', 'pipe'] });
try {
  let stderr = '';
  app.stderr.on('data', data => { stderr += data; process.stderr.write(data); });
  const port = await until('the debugging port', () => /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(stderr)?.[1]);
  const pages = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json())
    .filter(({ type }) => type === 'page');
  const page = await until('the first window', async () => (await pages()).find(({ url }) => url.startsWith('alpacawork:')));
  // A second window used to open once the first one had looked for a server.
  await sleep(5000);
  const urls = (await pages()).map(({ url }) => url);
  assert.equal(urls.length, 1, `Expected one window: ${urls}`);
  assert.match(urls[0], /\/index\.html\?.*firstRun=1/);

  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const send = (method, params) => new Promise(resolve => {
    const call = ++id;
    socket.addEventListener('message', function receive({ data }) {
      const message = JSON.parse(data);
      if (message.id !== call) return;
      socket.removeEventListener('message', receive);
      resolve(message.result);
    });
    socket.send(JSON.stringify({ id: call, method, params }));
  });
  const evaluate = async expression => (await send('Runtime.evaluate', { expression })).result.value;
  await evaluate('document.querySelector("#theme input[value=dark]").click()');
  await until('the dark theme', () => evaluate('document.documentElement.dataset.theme === "dark"'));
  if (screenshot) writeFileSync(screenshot, Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  socket.close();

  const saved = JSON.parse(readFileSync(join(userData, 'desktop-preferences.json'), 'utf8'));
  assert.equal(saved.appearance.theme, 'dark');
  const log = join(userData, 'desktop.log');
  assert.equal(existsSync(log) ? readFileSync(log, 'utf8') : '', '');
  assert.doesNotMatch(stderr, /Error occurred in handler/);
  console.log('One window opened, and the chosen theme was saved.');
} finally {
  const exited = new Promise(resolve => app.once('exit', resolve));
  if (app.exitCode === null && app.kill()) await exited;
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
