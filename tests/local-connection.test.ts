import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { connectionPath, probeLocalConnection } from '@alpacawork/contract/connection';

test('local discovery accepts the same workspace and rechecks the published address', async context => {
  const root = await mkdtemp(join(tmpdir(), 'alpacawork-local-connection-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace');
  const alias = join(root, 'alias');
  const file = connectionPath(workspace);
  await mkdir(dirname(file), { recursive: true });
  await symlink(workspace, alias, 'junction');
  const generation = randomUUID();
  const localUrl = 'http://127.0.0.1:1234/';
  const publicUrl = 'https://workspace.example.test/';
  const publish = (overrides = {}) => writeFile(file, JSON.stringify({
    url: localUrl, publicUrl, generation, runManager: join(root, 'run-manager.js'), ...overrides,
  }));

  const live = { root: await realpath(workspace), generation };
  await publish();
  assert.deepEqual(await probeLocalConnection(alias, async () => live), { status: 'serving', localUrl, publicUrl });
  assert.equal((await probeLocalConnection(alias, async () => ({ ...live, root }))).status, 'unavailable');
  assert.equal((await probeLocalConnection(alias, async () => {
    await publish({ publicUrl: 'https://new.example.test/' });
    return live;
  })).status, 'unverified');
});
