import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../skills/alpacawork-modelpickoptimizer/scripts/models.ts', import.meta.url));
const config = {
  agents: {
    reader: { adapter: 'claude', params: {
      model: ['swift', 'unpriced', 'deep', 'claude-steady-2'], effort: ['medium', 'high', 'low', 'max'],
    }, without: { swift: ['effort'] } },
    single: { adapter: 'claude', params: { model: ['deep'], effort: ['high', 'low'] } },
    other: { adapter: 'codex', params: { model: ['closer', 'budget'] } },
  },
};
const catalog = {
  anthropic: { models: {
    'claude-deep-1': { family: 'claude-deep', release_date: '2025-01-01', cost: { input: 9, output: 11 } },
    'claude-deep-2': {
      family: 'claude-deep', release_date: '2025-02-01',
      experimental: { modes: { fast: {} } },
      reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
      cost: { input: 4, output: 6, tiers: [{ tier: { type: 'context', size: 200_000 }, input: 8, output: 12 }] },
    },
    'claude-steady-2': {
      reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
      cost: { input: 2, output: 3.556, tiers: [{ tier: { type: 'context', size: 100_000 }, input: 3, output: 5.777 }] },
    },
    'claude-swift-1': { family: 'claude-swift', cost: { input: 1, output: 1 } },
    'claude-unpriced-1': { family: 'claude-unpriced', cost: { input: 3 } },
  } },
  openai: { models: {
    closer: { cost: { input: 3, output: 5 } },
    budget: { cost: { input: 1, output: 1 } },
  } },
};

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'modelpickoptimizer-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cache = join(home, '.cache', 'alpacawork', 'models.json');
  return {
    cache,
    run(pick: string, status = 200, body: unknown = catalog) {
      const preload = `
        import assert from 'node:assert/strict';
        import childProcess from 'node:child_process';
        import { syncBuiltinESMExports } from 'node:module';
        childProcess.execFileSync = (file, args) => {
          assert.equal(file, 'alpacawork');
          assert.deepEqual(args, ['config', 'get']);
          return ${JSON.stringify(JSON.stringify(config))};
        };
        syncBuiltinESMExports();
        globalThis.fetch = async url => {
          assert.equal(url, 'https://models.dev/api.json');
          return Response.json(${JSON.stringify(body)}, { status: ${status} });
        };
      `;
      const child = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, script, pick], {
        env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8', timeout: 5_000,
      });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stderr);
      return JSON.parse(child.stdout);
    },
  };
}

test('offers only the adjacent effort and cheaper model from the same agent', t => {
  const { run } = fixture(t);
  const result = run('reader:deep:high');
  assert.deepEqual(result.baseline, { modelsDevId: 'anthropic/claude-deep-2', match: 'estimated' });
  assert.deepEqual(result.candidates, [
    {
      change: 'effort', pick: 'reader:deep:medium', modelsDevId: 'anthropic/claude-deep-2', match: 'estimated',
      priceRatio: { base: 1, longContext: [{ aboveInputTokens: 200_000, ratio: 1 }] },
    },
    {
      change: 'model', pick: 'reader:claude-steady-2:high', modelsDevId: 'anthropic/claude-steady-2', match: 'exact',
      priceRatio: { base: 0.556, longContext: [{ aboveInputTokens: 100_000, ratio: 0.878 }, { aboveInputTokens: 200_000, ratio: 0.439 }] },
    },
  ]);
  assert.deepEqual(run('reader:claude-steady-2:high').candidates.map(({ pick }: { pick: string }) => pick),
    ['reader:claude-steady-2:low', 'reader:swift:']);
  assert.deepEqual(run('reader:deep:').candidates.map(({ change }: { change: string }) => change), ['model']);
  assert.deepEqual(run('reader:unpriced:high').candidates, []);
  assert.deepEqual(run('single:deep:high').candidates, []);
});

test('uses the last good catalog with its age after a failed fetch, or offers no candidates without it', t => {
  const { run, cache } = fixture(t);
  const unavailable = run('reader:deep:high', 503);
  assert.equal(unavailable.data.source, 'unavailable');
  assert.match(unavailable.data.fetchError, /503/);
  assert.deepEqual(unavailable.candidates, []);

  const fresh = run('reader:deep:high');
  assert.equal(fresh.data.source, 'live');
  const copy = JSON.parse(readFileSync(cache, 'utf8'));
  const olderCopy = JSON.stringify({ ...copy, savedAt: Date.now() - 60_000 });
  writeFileSync(cache, olderCopy);
  for (const failed of [run('reader:deep:high', 503), run('reader:deep:high', 200, {})]) {
    assert.equal(failed.data.source, 'cache');
    assert.ok(failed.data.ageSeconds >= 60);
    assert.deepEqual(failed.candidates, fresh.candidates);
  }
  assert.equal(readFileSync(cache, 'utf8'), olderCopy);
});
