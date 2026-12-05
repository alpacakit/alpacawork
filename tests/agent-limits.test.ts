import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentLimitsMonitor, limitsStack } from '@alpacawork/backend/test-dist/agents/limits.js';
import { claudeLimits } from '@alpacawork/backend/test-dist/agents/adapters/claude.js';
import { codexLimitWindows } from '../apps/agent-cli/test-dist/codex.js';
import { copilotLimitWindows, copilotUsage } from '../apps/agent-cli/test-dist/copilot.js';
import { agyLimitsReport } from '../apps/agent-cli/test-dist/agy.js';
import { openCodeLimitsReport } from '../apps/agent-cli/test-dist/opencode.js';

const reset = '2026-11-29T15:00:00.000Z';

test('Claude: the week, the 5-hour session, each model\'s own week and the signed-in account, from the control responses alone', () => {
  const window = (utilization: number) => ({ utilization, resets_at: reset });
  const answer = { type: 'control_response', response: { subtype: 'success', request_id: 'limits', response: { rate_limits_available: true,
    rate_limits: { five_hour: window(20), seven_day: window(63), seven_day_opus: window(100), seven_day_sonnet: null,
      seven_day_overage_included: window(100),
      model_scoped: [{ display_name: 'Fable', utilization: 77, resets_at: reset }] } } } };
  const account = { type: 'control_response', response: { subtype: 'success', request_id: 'account', response: { account: { email: 'someone@example.com' } } } };
  const stdout = [JSON.stringify({ type: 'system', subtype: 'init' }), JSON.stringify(account), JSON.stringify(answer)].join('\n');
  assert.deepEqual(claudeLimits.read(stdout), { account: 'someone@example.com', windows: [
    { kind: 'session', minutes: 300, model: null, usedPercent: 20, resetsAt: reset },
    { kind: 'weekly', minutes: 10_080, model: null, usedPercent: 63, resetsAt: reset },
    { kind: 'weekly', minutes: 10_080, model: 'Opus', usedPercent: 100, resetsAt: reset },
    { kind: 'weekly', minutes: 10_080, model: 'Fable', usedPercent: 77, resetsAt: reset }] });
  // An API key has no plan limits to read, and an answer without the account names no one.
  assert.deepEqual(claudeLimits.read(JSON.stringify({ ...answer, response: { ...answer.response, response: { rate_limits_available: false } } })),
    { windows: [], account: null });
});

test('Codex: each window says its own length; a missing secondary is no window', () => {
  assert.deepEqual(codexLimitWindows({ rateLimits: { primary: { usedPercent: 8, windowDurationMins: 10_080, resetsAt: 1795704765 }, secondary: null } }),
    [{ kind: 'weekly', minutes: 10_080, model: null, usedPercent: 8, resetsAt: '2026-11-26T14:52:45.000Z' }]);
  assert.deepEqual(codexLimitWindows({ rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: null } } })[0]?.kind, 'session');
});

test('Copilot: the plan\'s limited monthly allowance; a reset that is not ahead is none; tokens exclude the cache', () => {
  const now = Date.parse('2026-11-24T00:00:00Z');
  const quota = (premium: number, chatReset: string) => ({ quotaSnapshots: {
    premium_interactions: { isUnlimitedEntitlement: false, entitlementRequests: premium, remainingPercentage: 70, resetDate: '2026-12-01T00:00:00Z' },
    chat: { isUnlimitedEntitlement: false, entitlementRequests: 200, remainingPercentage: 88.75, resetDate: chatReset },
    completions: { isUnlimitedEntitlement: false, entitlementRequests: 2000, remainingPercentage: 1, resetDate: chatReset } } });
  assert.deepEqual(copilotLimitWindows(quota(300, '2026-12-01T00:00:00Z'), now),
    [{ kind: 'monthly', minutes: null, model: null, usedPercent: 30, resetsAt: '2026-12-01T00:00:00.000Z' }]);
  assert.deepEqual(copilotLimitWindows(quota(0, '2026-11-23T00:00:00Z'), now),
    [{ kind: 'monthly', minutes: null, model: null, usedPercent: 11.25, resetsAt: null }]);
  assert.deepEqual(copilotUsage([{ inputTokens: 8682, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 },
    { inputTokens: 8725, cacheReadTokens: 7680, cacheWriteTokens: 0, outputTokens: 6 }]),
  { scope: 'run', counters: { input: 9727, cacheRead: 7680, cacheWrite: 0, output: 11 } });
});

test('Antigravity: the quota of the group of Gemini models, and the account its log names', () => {
  const bucket = (window: string, remaining: number, reset: string) => ({ window, remaining_fraction: remaining, reset_time: reset });
  const usage = (groups: unknown[]) => JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups } } });
  const gemini = { name: 'Gemini Models', description: 'Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen',
    buckets: [bucket('weekly', 0.75, '2026-12-12T04:00:00Z'), bucket('5h', 0.5, '2026-12-05T09:00:00Z')] };
  const others = { name: 'Claude and GPT models', description: 'Models within this group: Claude Opus 5.5',
    buckets: [bucket('weekly', 0, '1970-01-01T00:00:00Z'), bucket('5h', 0, '1970-01-01T00:00:00Z')] };
  const windows = [
    { kind: 'weekly', minutes: null, model: null, usedPercent: 25, resetsAt: '2026-12-12T04:00:00.000Z' },
    { kind: 'session', minutes: null, model: null, usedPercent: 50, resetsAt: '2026-12-05T09:00:00.000Z' },
  ];
  const log = 'I1205 13:20:04.792822 1 server_oauth.go:221] applyAuthResult: email=someone@example.com, authMethod=consumer, quotaProject=\n';
  assert.deepEqual(agyLimitsReport(usage([others, gemini]), log), { windows, account: 'someone@example.com' });
  assert.deepEqual(agyLimitsReport(usage([gemini]), ''), { windows, account: null });
  assert.throws(() => agyLimitsReport(usage([others]), log));
});

test('OpenCode: the account is the email of the sign-in to the workspace whose Go allowance was read', () => {
  const meter = { percent: 10, limited: false, resetsAt: Date.parse(reset) };
  const usage = { workspace: { id: 'org_a', name: 'Personal' }, go: { rolling: meter, weekly: meter, monthly: meter } };
  const signIn = (orgID: string, email: string, integrationID = 'opencode') => ({ integrationID, value: { type: 'oauth', metadata: { orgID, email } } });
  assert.equal(openCodeLimitsReport(usage, [signIn('org_b', 'other@example.com'), signIn('org_a', 'someone@example.com')]).account, 'someone@example.com');
  assert.equal(openCodeLimitsReport(usage, [signIn('org_a', 'someone@example.com', 'github')]).account, null);
  assert.deepEqual(openCodeLimitsReport(usage, null).windows.map(window => window.kind), ['session', 'weekly', 'monthly']);
});

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'agent-limits-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin'), calls = join(root, 'calls');
  mkdirSync(bin); writeFileSync(calls, '');
  // Claude answers its control request; the bridge prints its windows, or fails once `fail` exists.
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}
require('fs').appendFileSync(${JSON.stringify(calls)}, 'claude\\n');
process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'limits',
  response: { rate_limits_available: true, rate_limits: { seven_day: { utilization: 50, resets_at: ${JSON.stringify(reset)} } } } } })));\n`, { mode: 0o700 });
  writeFileSync(join(bin, 'codex'), `#!${process.execPath}\n`, { mode: 0o700 });
  const bridge = join(root, 'bridge.mjs');
  writeFileSync(bridge, `import { appendFileSync, existsSync } from 'node:fs';
appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(' ') + '\\n');
if (existsSync(${JSON.stringify(join(root, 'fail'))})) process.exit(2);
const used = existsSync(${JSON.stringify(join(root, 'used'))}) ? 20 : 9;
const account = existsSync(${JSON.stringify(join(root, 'long'))}) ? 'x'.repeat(300) : 'someone';
console.log(JSON.stringify({ windows: [{ kind: 'weekly', minutes: 10080, model: null, usedPercent: used, resetsAt: null }], account }));\n`);
  let now = 0;
  const config = { agents: { grok: { enabled: true }, codex: { enabled: true }, claude: { enabled: true }, 'claude-chrome': { adapter: 'claude', enabled: true },
    off: { adapter: 'copilot', enabled: false } }, aiStack: [{ agent: 'claude', values: {} }] };
  const monitor = new AgentLimitsMonitor({ config: async () => config as never, now: () => now, freshMs: 1000,
    environment: { cwd: root, env: { PATH: bin, HOME: root }, bridge: [process.execPath, bridge] } });
  return { root, monitor, calls: () => readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean), advance: (ms: number) => { now += ms; } };
}

test('one entry per kind of agent, the task stack\'s first, then the other enabled ones; each asked once while fresh', async t => {
  const f = fixture(t);
  const first = await f.monitor.read();
  assert.deepEqual(first.agents.map(agent => [agent.adapter, agent.state]), [['claude', 'ok'], ['codex', 'ok'], ['grok', 'unsupported']]);
  assert.deepEqual(first.stack, [
    { adapter: 'claude', model: null }, { adapter: 'codex', model: 'gpt-6.2-sol' },
    { adapter: 'grok', model: 'grok-4.7' }, { adapter: 'claude', model: 'opus' },
  ]);
  assert.equal(first.agents[0]!.windows[0]!.usedPercent, 50);
  assert.equal(first.agents.find(agent => agent.adapter === 'codex')!.account, 'someone');
  assert.match(f.calls().find(call => call.startsWith('codex')) ?? '', /^codex --command .*\/codex --limits$/);
  await f.monitor.read();
  assert.equal(f.calls().length, 2);
  // The screen's refresh asks every agent again while the last answers are still fresh, and answers with their new
  // answers; two refreshes at once ask each agent once.
  writeFileSync(join(f.root, 'used'), '');
  const [refreshed] = await Promise.all([f.monitor.read({ fresh: true }), f.monitor.read({ fresh: true })]);
  assert.equal(refreshed.agents.find(agent => agent.adapter === 'codex')!.windows[0]!.usedPercent, 20);
  assert.equal(f.calls().length, 4);
  // An account name the contract refuses is left out; the limits stay.
  writeFileSync(join(f.root, 'long'), '');
  const codex = (await f.monitor.read({ fresh: true })).agents.find(agent => agent.adapter === 'codex')!;
  assert.deepEqual([codex.state, codex.account, codex.windows.length], ['ok', null, 1]);
});

test('a failed read keeps the last windows and their time and says when it failed; an agent never read says it could not be', async t => {
  const f = fixture(t);
  const before = (await f.monitor.read()).agents.find(agent => agent.adapter === 'codex')!;
  assert.equal(before.failedAt, null);
  writeFileSync(join(f.root, 'fail'), '');
  f.advance(2000);
  // The screen's refresh waits for the failed answer: the old windows come back marked as not read again.
  assert.deepEqual((await f.monitor.read({ fresh: true })).agents.find(agent => agent.adapter === 'codex'),
    { ...before, failedAt: new Date(2000).toISOString() });
  rmSync(join(f.root, 'fail'));
  assert.deepEqual((await f.monitor.read({ fresh: true })).agents.find(agent => agent.adapter === 'codex')!.failedAt, null);
  const fresh = fixture(t);
  appendFileSync(join(fresh.root, 'fail'), '');
  assert.deepEqual((await fresh.monitor.read()).agents.find(agent => agent.adapter === 'codex'),
    { adapter: 'codex', state: 'unavailable', windows: [], account: null, observedAt: null, failedAt: null });
});

test('the stack the screen gets is the rows tasks run on: enabled agents in order with their models', () => {
  const agents = { codex: { enabled: true }, claude: { enabled: true }, 'claude-chrome': { adapter: 'claude', enabled: true }, off: { adapter: 'copilot', enabled: false } };
  assert.deepEqual(limitsStack({ agents: agents as never, aiStack: [{ agent: 'claude', values: { model: 'opus' } }, { agent: 'off', values: {} },
    { agent: 'claude-chrome', values: { model: 'fable' } }, { agent: 'codex', values: {} }] }),
  [{ adapter: 'claude', model: 'opus' }, { adapter: 'claude', model: 'fable' }, { adapter: 'codex', model: null }]);
  // Without saved rows, both enabled agents use their starting values.
  assert.deepEqual(limitsStack({ agents: { claude: { enabled: true }, codex: { enabled: true } } as never }), [
    { adapter: 'claude', model: 'opus' }, { adapter: 'codex', model: 'gpt-6.2-sol' },
  ]);
});
