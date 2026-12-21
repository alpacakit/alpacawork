import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';
import { BUNDLED_AGENT_MODELS, compileAgentSetting, duplicateListedAgent, type AgentModelLists } from '@alpacawork/contract';
import { META_DIRECTORY } from "@alpacawork/raw";
import { copyWorkspace } from './fixture.ts';
import { startServer } from '../../apps/backend/test-dist/receiver/server.js';

const [original, root, ...extra] = process.argv.slice(2);
if (!original || !root || !isAbsolute(original) || !isAbsolute(root) || extra.length || existsSync(root))
  throw new Error('Usage: node scripts/dev-fixtures/agent-model-scene.ts /absolute/original /absolute/new-destination');
copyWorkspace(original, root);

const catalog: AgentModelLists = structuredClone(BUNDLED_AGENT_MODELS);
for (const [agent, list] of Object.entries(catalog)) {
  list.fetchedAt = '2026-12-21T05:02:00.000Z';
  list.sources = agent === 'claude' ? { 'models.dev': 'ok' } : { cli: 'ok', 'models.dev': 'ok' };
}
const codex = catalog.codex!;
const sample = structuredClone(codex.models.find(model => model.id === 'gpt-6.2-sol')!);
codex.models.splice(4, 0, { ...sample, id: 'gpt-6.4-sol', name: 'GPT-6.4-Sol' });
const used = new Set(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna']);
const models = Object.fromEntries(codex.models.filter(model => model.id !== 'gpt-6.4-sol')
  .map(model => [model.id, used.has(model.id) ? {} : { use: false }]));
Object.assign(models, {
  'gpt-6.3-astra': { off: ['persistent'] },
  'gpt-6.2-sol': { effort: 'high', fast: 'ultrafast', off: ['max', 'ultra'] },
  'gpt-6.1-terra': { off: ['fast', 'xhigh', 'max', 'ultra'] },
  'gpt-6-luna': { effort: 'xhigh', fast: 'fast' },
});
catalog.grok!.sources = { cli: 'signed_out', 'models.dev': 'unavailable' };
const agents = {
  codex: { initialModel: 'gpt-6.3-astra', models },
  claude: { models: { opus: { effort: 'high' }, fable: {}, sonnet: {}, haiku: { use: false } } },
  agy: { initialModel: 'gemini-model-retired' },
  grok: {},
  'claude-chrome': { adapter: 'claude' },
  'codex-custom': duplicateListedAgent(compileAgentSetting('codex', { initialModel: 'gpt-6.3-astra', models }, codex)),
  opencode: { params: { model: ['example/model-lite', 'example/model-pro'] } },
  qwen4: { adapter: 'pi', params: { model: ['example/qwen4'], effort: ['medium', 'low', 'high'] } },
};
const cachePath = join(root, META_DIRECTORY, 'agent-model-lists.json');
writeFileSync(join(root, 'config.yaml'), stringify({ agents, limits: { automatic_per_placement: 0 } }), { mode: 0o600 });
writeFileSync(cachePath, JSON.stringify(catalog), { mode: 0o600 });
const before = statSync(cachePath, { bigint: true }).ino;
const sandbox = join(root, 'fixture-home');
mkdirSync(sandbox, { mode: 0o700 });
process.env.XDG_CONFIG_HOME = sandbox;
process.env.XDG_STATE_HOME = sandbox;
const transport = globalThis.fetch;
globalThis.fetch = (url, init) => String(url) === 'https://models.dev/api.json'
  ? Promise.resolve(new Response(null, { status: 503 })) : transport(url, init);
const server = await startServer(root, 0, {
  installBuiltinAutomations: false,
  agentInspection: { cwd: root, env: { PATH: sandbox, HOME: sandbox, XDG_CONFIG_HOME: sandbox } },
});
try {
  // The startup attempt uses only the isolated inspection environment. Restore the fixture's exact recorded states.
  for (let poll = 0; poll < 200 && statSync(cachePath, { bigint: true }).ino === before; poll++) await delay(25);
  if (statSync(cachePath, { bigint: true }).ino === before) throw new Error('Startup refresh did not finish');
  const incoming = `${cachePath}.scene`;
  writeFileSync(incoming, JSON.stringify(catalog), { mode: 0o600 });
  renameSync(incoming, cachePath);
  const address = new URL(server.url);
  if (address.hostname !== '127.0.0.1' || address.port === '5499') throw new Error('Fixture must use a free loopback port');
  console.log(JSON.stringify({ root, url: server.url, pid: process.pid }));
  await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, 30 * 60_000);
    const stop = () => { clearTimeout(timer); resolve(); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
} finally {
  globalThis.fetch = transport;
  await server.close();
}
