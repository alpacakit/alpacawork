import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { connectionPath } from '@alpacawork/contract/connection';
import { createConnectionChanges, discoverLocal, installationPath, readPreference, savePreference, verifyAddress } from '../dist/connection.js';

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

test('local discovery accepts only the currently published, matching server', async context => {
  const root = await scratch(context);
  const env = { HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: join(root, 'config') };
  const installation = installationPath(env);
  const workspace = join(root, 'workspace');
  const file = connectionPath(workspace);
  const generation = randomUUID();
  const runManager = join(root, 'run-manager.js');
  let identity = { root: workspace, generation };
  let duringProbe;
  const url = await listen(context, async (_req, res) => {
    await duringProbe?.();
    res.end(JSON.stringify(identity));
  });
  const publish = (urlText, generation) =>
    writeFile(file, JSON.stringify({ url: urlText, generation, runManager, publicUrl: null }));

  assert.deepEqual(await discoverLocal(env), { state: 'notInstalled' });
  await mkdir(dirname(installation), { recursive: true });
  await writeFile(installation, JSON.stringify({ version: 5, workspace }));
  assert.deepEqual(await discoverLocal(env), { state: 'stopped' });
  await mkdir(dirname(file), { recursive: true });
  await publish(new URL('https://example.test', url).href, generation);
  assert.deepEqual(await discoverLocal(env), { state: 'stopped' });
  await publish(url.href, generation);
  assert.equal((await discoverLocal(env)).url?.href, url.href);
  identity = { ...identity, root: join(root, 'different-workspace') };
  assert.deepEqual(await discoverLocal(env), { state: 'stopped' });
  identity = { root: workspace, generation: randomUUID() };
  assert.deepEqual(await discoverLocal(env), { state: 'stopped' });
  identity = { root: workspace, generation };
  duringProbe = () => publish(url.href, randomUUID());
  assert.deepEqual(await discoverLocal(env), { state: 'stopped' });
});

test('clearing a saved remote address restores automatic discovery on the next launch', async context => {
  const file = join(await scratch(context), 'server-url');
  const url = new URL('https://example.test/?task=T1');
  await savePreference(file, url);
  assert.equal((await readPreference(file))?.href, url.href);
  await savePreference(file, null);
  assert.equal(await readPreference(file), null);
});

test('a slow background probe leaves the immediate choice usable', async () => {
  const changes = createConnectionChanges();
  const slow = Promise.withResolvers();
  let address = 'old';
  const discovery = changes.probe('waiting', () => address === 'old', () => slow.promise, found => {
    address = found;
    return 'connected';
  });
  assert.equal(await changes.apply('busy', () => {
    address = 'new';
    return 'connected';
  }), 'connected');
  slow.resolve('old');
  assert.equal(await discovery, 'waiting');
  assert.equal(address, 'new');
});
