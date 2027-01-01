// Start a built app that has no server and check what a new user meets: one window, whose choices are saved, and
// which opens the server once it runs on this PC.
// Usage: node first-run.mjs <executable> [screenshot.png]
// Only Linux can give the app a temporary data folder, so Windows and Mac run this on CI machines only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { connectionPath } from '@alpacawork/contract/connection';
import { installationPath } from '@alpacawork/core/installation-path';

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

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

const workspace = join(home, 'workspace');
const generation = randomUUID();
const server = createServer((request, response) => {
  if (request.url === '/api/identity') response.end(JSON.stringify({ generation, root: workspace }));
  else response.setHeader('content-type', 'text/html').end('<title>Workspace</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const serverUrl = `http://127.0.0.1:${server.address().port}/`;

const env = { ...process.env, XDG_CONFIG_HOME: home };
const app = spawn(executable, ['--remote-debugging-port=0', ...(linux ? ['--no-sandbox'] : [])],
  { env, stdio: ['ignore', 'inherit', 'pipe'] });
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

  writeJson(connectionPath(workspace), { url: serverUrl, publicUrl: null, generation, runManager: join(workspace, 'run-manager.js') });
  // Windows names the same folder in any letter case.
  writeJson(installationPath(env), { workspace: process.platform === 'win32' ? workspace.toUpperCase() : workspace });
  await until('the server of this PC to open', async () => {
    const open = (await pages()).map(({ url }) => url);
    return open.length === 1 && open[0] === serverUrl;
  });
  assert.doesNotMatch(stderr, /Error occurred in handler/);
  console.log('One window opened, saved the chosen theme, and opened the server.');
} finally {
  const exited = new Promise(resolve => app.once('exit', resolve));
  if (app.exitCode === null && app.kill()) await exited;
  server.closeAllConnections();
  server.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
