import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BUNDLED_AGENT_MODELS, resolveModelPricing } from '@alpacawork/contract';
import { META_DIRECTORY } from '@alpacawork/raw';
import {
  initializeVercelPricing, normalizeVercelPricing, pricingForAgents, refreshVercelPricing, releaseVercelPricing,
} from '@alpacawork/backend/test-dist/agents/vercel-pricing.js';

const fetchedAt = '2026-12-21T00:00:00.000Z';
const sol = 'openai/gpt-6.2-sol';
const astra = 'openai/gpt-6.3-astra';
const raw = { data: [
  { id: sol, pricing: {
    input_tiers: [{ cost: '0.000002', max: 272001 }, { cost: '0.000004', min: 272001 }],
    output_tiers: [{ cost: '0.00001', min: 0, max: 272001 }, { cost: '0.000015', min: 272001 }],
    input_cache_read: '0',
    fast: { input: '0.000004', output: '0.00002', input_cache_write: '0.000005' },
    service_tiers: { ultrafast: {
      input: '0.000006', output: '0.00003', long_context: { threshold: 272001, input: '0.000012', output: '0.000045' },
    } },
  } },
  { id: astra, pricing: { input_tiers: [{ cost: '0.000008', max: 272000 }, { cost: '0.000016', min: 272000 }] } },
  { id: 'spacexai/grok-4.7', pricing: { input: '0.000002', service_tiers: { priority: { input: '0.000004' } } } },
  { id: 'anthropic/claude-opus-5.5', pricing: { input: '0.000005' } },
] };

test('normalizes gateway prices per speed and input band without borrowing rates', () => {
  const { models } = normalizeVercelPricing(raw, fetchedAt);
  assert.deepEqual(models[sol], {
    standard: [
      { minInputTokensInclusive: 0, input: '2', output: '10', cacheRead: '0' },
      { minInputTokensInclusive: 272001, input: '4', output: '15' },
    ],
    fast: [{ minInputTokensInclusive: 0, input: '4', output: '20', cacheWrite: '5' }],
    ultrafast: [
      { minInputTokensInclusive: 0, input: '6', output: '30' },
      { minInputTokensInclusive: 272001, input: '12', output: '45' },
    ],
  });
  assert.deepEqual(models[astra]?.standard?.[1], { minInputTokensInclusive: 272000, input: '16' });
  assert.deepEqual(models['spacexai/grok-4.7'], { standard: [{ minInputTokensInclusive: 0, input: '2' }] });
});

test('a registered schedule replaces all Vercel bands for its speed', () => {
  const snapshot = normalizeVercelPricing(raw, fetchedAt);
  const registered = { standard: [{ minInputTokensInclusive: 0, input: '2.10' }] };
  const resolved = resolveModelPricing(registered, snapshot, sol);
  assert.deepEqual(resolved.standard, { source: 'user', fetchedAt: null, bands: registered.standard });
  assert.deepEqual(resolved.fast, { source: 'vercel', fetchedAt, bands: snapshot.models[sol]?.fast });
  const unlisted = 'spacexai/grok-4.7-build-fast';
  assert.deepEqual(resolveModelPricing(registered, snapshot, unlisted), { standard: resolved.standard });
  assert.deepEqual(resolveModelPricing(undefined, snapshot, unlisted), {});
});

test('shares a refresh and keeps the last stored prices after a failed refresh and restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'model-pricing-'));
  t.after(async () => { await releaseVercelPricing(root); await rm(root, { recursive: true, force: true }); });
  await mkdir(join(root, META_DIRECTORY));
  const transport = t.mock.method(globalThis, 'fetch', async () => Response.json(raw));
  await Promise.all([refreshVercelPricing(root), refreshVercelPricing(root)]);
  assert.equal(transport.mock.callCount(), 1);
  const path = join(root, META_DIRECTORY, 'vercel-model-prices.json');
  const saved = await readFile(path, 'utf8');
  transport.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  t.mock.method(console, 'error', () => {});
  await refreshVercelPricing(root);
  assert.equal(await readFile(path, 'utf8'), saved);
  await releaseVercelPricing(root);
  await initializeVercelPricing(root);
  const agents = { codex: { params: { model: ['gpt-6.2-sol', 'gpt-6.2-sol-preview'] } }, claude: {} };
  const pricing = pricingForAgents(root, agents, { claude: BUNDLED_AGENT_MODELS.claude! });
  assert.deepEqual(Object.keys(pricing.codex!), ['gpt-6.2-sol']);
  assert.equal(pricing.codex?.['gpt-6.2-sol']?.standard?.bands[0]?.input, '2');
  assert.equal(pricing.claude?.opus?.standard?.bands[0]?.input, '5');
  // An AI that reaches several providers names a model with the provider's prefix, and OpenCode its variant too.
  const routed = pricingForAgents(root, { pi: { params: { model: ['openrouter/openai/gpt-6.2-sol', 'local/unpublished'] } },
    opencode: { params: { model: ['openai/gpt-6.2-sol#high'] } } }, {});
  assert.deepEqual(Object.entries(routed).map(([agent, models]) => [agent, Object.keys(models)]),
    [['pi', ['openrouter/openai/gpt-6.2-sol']], ['opencode', ['openai/gpt-6.2-sol#high']]]);
});
