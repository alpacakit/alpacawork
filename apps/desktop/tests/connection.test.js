import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readPreference, savePreference, verifyAddress } from '../electron/connection.js';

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

test('clearing a saved remote address restores automatic discovery on the next launch', async context => {
  const file = join(await scratch(context), 'server-url');
  const url = new URL('https://example.test/?task=T1');
  await savePreference(file, url);
  assert.equal((await readPreference(file))?.href, url.href);
  await savePreference(file, null);
  assert.equal(await readPreference(file), null);
});
