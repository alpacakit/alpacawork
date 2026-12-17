import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { connectionPath } from '@alpacawork/contract/connection';
import { installationPath } from '@alpacawork/core/installation-path';
import { discoverLocal, readPreference, savePreference, verifyAddress } from '../electron/connection.js';

async function listen(context, handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise(resolve => server.close(resolve)));
  return new URL(`http://127.0.0.1:${server.address().port}/`);
}

async function scratch(context) {
  const root = await mkdtemp(join(tmpdir(), 'alpacawork-desktop-test-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('an address without a scheme can connect to a verified HTTP server and keeps the page path', async context => {
  const url = await listen(context, (req, res) => {
    if (req.url === '/api/identity') res.end(JSON.stringify({ generation: randomUUID(), root: '/fixture' }));
    else res.writeHead(404).end();
  });
  const address = url.host + '/?task=T1#history';
  assert.equal((await verifyAddress(address)).url?.href, new URL('/?task=T1#history', url).href);
  assert.deepEqual(await verifyAddress('https://user:password@example.test'), { issue: 'invalid' });
});

test('an HTTP page without the identity of an alpacawork server cannot be saved as one', async context => {
  const url = await listen(context, (_req, res) => res.end('<p>Another site</p>'));
  assert.deepEqual(await verifyAddress(url.href), { issue: 'notAlpacawork' });
});

test('local discovery connects to the installed server over HTTP', async context => {
  const home = await scratch(context);
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data') };
  assert.deepEqual(await discoverLocal(env), { state: 'notInstalled' });

  const workspace = join(home, 'workspace');
  const generation = randomUUID();
  const url = await listen(context, (req, res) => {
    if (req.url === '/api/identity') res.end(JSON.stringify({ generation, root: workspace }));
    else res.writeHead(404).end();
  });
  const installation = installationPath(env);
  const connection = connectionPath(workspace);
  await mkdir(dirname(installation), { recursive: true });
  await mkdir(dirname(connection), { recursive: true });
  await writeFile(installation, JSON.stringify({ workspace }));
  await writeFile(connection, JSON.stringify({
    url: url.href, publicUrl: null, generation, runManager: join(workspace, 'run-manager.js'),
  }));

  assert.deepEqual(await discoverLocal(env), { state: 'serving', url });
});

test('clearing a saved remote address restores automatic discovery on the next launch', async context => {
  const file = join(await scratch(context), 'server-url');
  const url = new URL('https://example.test/?task=T1');
  await savePreference(file, url);
  assert.equal((await readPreference(file))?.href, url.href);
  await savePreference(file, null);
  assert.equal(await readPreference(file), null);
});
