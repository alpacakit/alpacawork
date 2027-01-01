// Start a built app that has no server and check what a new user meets: one window, whose choices are saved, and
// which opens the server once it runs on this PC.
// Usage: node first-run.mjs <executable> [screenshot.png]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { connectionPath } from '@alpacawork/contract/connection';
import { installationPath } from '@alpacawork/core/installation-path';
import { platform, productFolders } from '@alpacawork/core/platform';
import { startApp, until } from './app.mjs';

const [executable, screenshot] = process.argv.slice(2);

const home = mkdtempSync(join(tmpdir(), 'alpacawork-first-run-'));
// The app keeps its files in this temporary home, not in the one of the alpacawork on this PC.
const env = { ...process.env, ...platform.user.homeEnvironment(home) };
const userData = productFolders(env).desktop;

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

const app = await startApp(executable, [], env);
try {
  const { pages } = app;
  const page = await app.page(/^alpacawork:/);
  // A second window used to open once the first one had looked for a server.
  await sleep(5000);
  const urls = (await pages()).map(({ url }) => url);
  assert.equal(urls.length, 1, `Expected one window: ${urls}`);
  assert.match(urls[0], /\/index\.html\?.*firstRun=1/);

  await page.click('#theme input[value=dark]');
  await until('the dark theme', () => page.evaluate('document.documentElement.dataset.theme === "dark"'));
  if (screenshot) writeFileSync(screenshot, await page.screenshot());
  page.close();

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
  assert.doesNotMatch(app.stderr(), /Error occurred in handler/);
  console.log('One window opened, saved the chosen theme, and opened the server.');
} finally {
  await app.stop();
  server.closeAllConnections();
  server.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
