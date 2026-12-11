import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentLimitsMonitor, limitsStack } from '@alpacawork/backend/test-dist/agents/limits.js';
import { claudeLimits } from '@alpacawork/backend/test-dist/agents/adapters/claude.js';
import { codexLimitWindows } from '../apps/agent-cli/test-dist/codex.js';
import { grokAccount, grokLimitWindows } from '../apps/agent-cli/test-dist/grok.js';
import { copilotLimitWindows, copilotQuotaReset, copilotUsage } from '../apps/agent-cli/test-dist/copilot.js';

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

test('Grok: the current period is one account window, its omitted percent is zero, and a missing period is a failed read', () => {
  const period = (type: string, end: string | null) => ({ config: { creditUsagePercent: 37, currentPeriod: { type, end } } });
  assert.deepEqual(grokLimitWindows(period('USAGE_PERIOD_TYPE_WEEKLY', '2027-02-03T09:15:00.000+00:00')),
    [{ kind: 'weekly', minutes: null, model: null, usedPercent: 37, resetsAt: '2027-02-03T09:15:00.000Z' }]);
  assert.deepEqual(grokLimitWindows({ config: { currentPeriod: { type: 'USAGE_PERIOD_TYPE_MONTHLY', end: reset } } }),
    [{ kind: 'monthly', minutes: null, model: null, usedPercent: 0, resetsAt: reset }]);
  assert.equal(grokLimitWindows(period('USAGE_PERIOD_TYPE_DAILY', null))[0]?.kind, 'other');
  // A period the provider omitted is not a zero: the read failed.
  assert.throws(() => grokLimitWindows({ config: { creditUsagePercent: 0 } }));
  assert.throws(() => grokLimitWindows({ subscription_tier: 'SuperGrok' }));
  assert.equal(grokAccount({ email: 'someone@example.com' }), 'someone@example.com');
  assert.equal(grokAccount({ error: 'Authentication required' }), null);
});

test('Copilot: the plan\'s limited monthly allowance; the reset is the account\'s, not the quota snapshot\'s; tokens exclude the cache', () => {
  const ahead = '2999-01-01T00:00:00Z';
  const quota = (premium: number) => ({ quotaSnapshots: {
    premium_interactions: { isUnlimitedEntitlement: false, entitlementRequests: premium, remainingPercentage: 70, resetDate: ahead },
    chat: { isUnlimitedEntitlement: false, entitlementRequests: 200, remainingPercentage: 88.75, resetDate: ahead },
    completions: { isUnlimitedEntitlement: false, entitlementRequests: 2000, remainingPercentage: 1, resetDate: ahead } } });
  const auth = { authInfo: { type: 'token', token: 'secret', copilotUser: { quota_reset_date_utc: '2027-01-01T00:00:00.000Z' } } };
  assert.deepEqual(copilotLimitWindows(quota(300), copilotQuotaReset(auth)),
    [{ kind: 'monthly', minutes: null, model: null, usedPercent: 30, resetsAt: '2027-01-01T00:00:00.000Z' }]);
  // A snapshot's resetDate is the moment of the answer, not a reset: it is ignored even when it is ahead of the read.
  assert.deepEqual(copilotLimitWindows(quota(0), null),
    [{ kind: 'monthly', minutes: null, model: null, usedPercent: 11.25, resetsAt: null }]);
  // The auth answer may carry no account at all; it also carries the token, so only the reset field is read.
  assert.equal(copilotQuotaReset({ authInfo: { type: 'token', token: 'secret' } }), undefined);
  assert.deepEqual(copilotUsage([{ inputTokens: 8682, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 },
    { inputTokens: 8725, cacheReadTokens: 7680, cacheWriteTokens: 0, outputTokens: 6 }]),
  { scope: 'run', counters: { input: 9727, cacheRead: 7680, cacheWrite: 0, output: 11 } });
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
  const config = { agents: { pi: { enabled: true }, codex: { enabled: true }, claude: { enabled: true }, 'claude-chrome': { adapter: 'claude', enabled: true },
    off: { adapter: 'copilot', enabled: false } }, aiStack: [{ agent: 'claude', values: {} }] };
  const monitor = new AgentLimitsMonitor({ config: async () => config as never, now: () => now, freshMs: 1000,
    environment: { cwd: root, env: { PATH: bin, HOME: root }, bridge: [process.execPath, bridge] } });
  return { root, monitor, calls: () => readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean), advance: (ms: number) => { now += ms; } };
}

test('one entry per kind of agent, the task stack\'s first, then the other enabled ones; each asked once while fresh', async t => {
  const f = fixture(t);
  const first = await f.monitor.read();
  assert.deepEqual(first.agents.map(agent => [agent.adapter, agent.state]), [['claude', 'ok'], ['codex', 'ok'], ['pi', 'unsupported']]);
  assert.deepEqual(first.stack, [
    { adapter: 'claude', model: null }, { adapter: 'codex', model: 'gpt-6.2-sol' },
    { adapter: 'pi', model: null }, { adapter: 'claude', model: 'opus' },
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
