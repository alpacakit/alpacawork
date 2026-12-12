import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contextPercent, conversationBoundary, resolveContextLimits } from '@alpacawork/contract/agent-context';
import { AGENT_ADAPTERS } from '@alpacawork/contract/agent-adapters';
import { agentSettingSchemaFor } from '@alpacawork/contract/agent-settings';
import { readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { contextLimitsFor } from '@alpacawork/backend/test-dist/agents/context-limits.js';
import { recordReportedContext } from '@alpacawork/backend/test-dist/agents/context-reported.js';
import { OutputActivityReader, readRunActivity } from '@alpacawork/backend/test-dist/runs/activity.js';
import { AGENT_RUNTIME_ADAPTERS as adapters } from '@alpacawork/backend/test-dist/agents/registry.js';
import { codexContext } from '../apps/agent-cli/test-dist/codex.js';
import { copilotContext } from '../apps/agent-cli/test-dist/copilot.js';
import { piContext, piStatsContext } from '../apps/agent-cli/test-dist/pi.js';
import { grokContext } from '../apps/agent-cli/test-dist/grok.js';

function reader(t: TestContext, adapter: keyof typeof adapters) {
  const folder = mkdtempSync(join(tmpdir(), 'agent-context-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const activity = new OutputActivityReader(adapters[adapter]);
  const emit = (...rows: unknown[]) => {
    for (const row of rows) appendFileSync(join(folder, 'stdout.log'), JSON.stringify(row) + '\n');
    activity.poll(folder);
    const context = readRunActivity(folder)?.context ?? null;
    return context && { ...context, windowTokens: context.reportedWindowTokens ?? null };
  };
  const shown = () => {
    const now = readRunActivity(folder);
    return now && { at: now.at, kind: now.kind, toolName: now.toolName, doing: now.doing, note: now.note, steps: now.steps };
  };
  return Object.assign(emit, { shown });
}

test('Claude: the main conversation\'s last call against the window its turn names; sub-agents and compactions apart', t => {
  const emit = reader(t, 'claude');
  const call = (input: number, parent: string | null = null) => ({ type: 'assistant', parent_tool_use_id: parent,
    message: { model: parent ? 'large-model' : 'main-model', content: [],
      usage: { input_tokens: input, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 10 } } });
  const first = emit(call(2))!;
  assert.deepEqual([first.usedTokens, first.windowTokens, first.compacted], [1112, null, false]);
  // A sub-agent's call is its own conversation's.
  assert.equal(emit(call(900_000, 'tool-1'))!.usedTokens, 1112);
  const turn = emit({ type: 'result', modelUsage: { 'main-model': { contextWindow: 200_000 }, 'large-model': { contextWindow: 1_000_000 } } })!;
  assert.deepEqual([turn.usedTokens, turn.windowTokens], [1112, 200_000]);
  assert.ok(Math.abs(contextPercent(turn)! - 0.556) < 1e-9);
  // A compaction says its own figure; the window stays.
  const compacted = emit({ type: 'system', subtype: 'compact_boundary', parent_tool_use_id: null, compact_metadata: { post_tokens: 30_000 } })!;
  assert.deepEqual([compacted.usedTokens, compacted.windowTokens, compacted.compacted], [30_000, 200_000, true]);
});

test('a bridge\'s context updates merge: a field one leaves out keeps its last value, and an unknown fill is unknown', t => {
  const emit = reader(t, 'codex');
  emit({ type: 'thread.started', thread_id: 'thread' },
    { type: 'item.completed', item: { type: 'agent_message', text: 'Checking the catalog.' } });
  emit({ type: 'item.started', item: { type: 'command_execution', id: 'c1', command: 'pnpm test' } });
  const step = emit.shown();
  assert.deepEqual([step?.kind, step?.toolName], ['tool_start', 'command_execution']);
  assert.ok(step?.doing);
  assert.equal(step.note?.text, 'Checking the catalog.');
  assert.equal(step.steps[0]?.text, 'pnpm test');
  const first = emit({ type: 'context.updated', context: codexContext({ last: { totalTokens: 17_311 }, total: { totalTokens: 34_550 }, modelContextWindow: 475_000 }) })!;
  assert.deepEqual([first.usedTokens, first.windowTokens], [17_311, 475_000]);
  assert.deepEqual(emit.shown(), step, 'the step shown stays while only the fill changes');
  const after = emit({ type: 'context.updated', context: { usedTokens: null, compacted: true } })!;
  assert.deepEqual([after.usedTokens, after.windowTokens, after.compacted], [null, 475_000, true]);
  assert.equal(contextPercent(after as never), null);
  // A malformed update says nothing.
  assert.deepEqual(emit({ type: 'context.updated', context: { usedTokens: -1 } }), after);
});

test('each bridge reads its agent\'s own report of the fill', () => {
  assert.deepEqual(copilotContext('session.usage_info', { currentTokens: 9644, tokenLimit: 922_000 }),
    { usedTokens: 9644, compacted: false, windowTokens: 922_000, windowPending: false });
  assert.deepEqual(copilotContext('session.compaction_complete', { success: true, postCompactionTokens: 4000 }),
    { usedTokens: 4000, compacted: true, windowPending: true, compactionDetails: {} });
  // A failed compaction compacted nothing, so History does not count it.
  assert.equal(copilotContext('session.compaction_complete', { success: false, error: 'no model endpoints available' }), null);
  assert.equal(copilotContext('assistant.message', {}), null);
  assert.deepEqual(piContext({ type: 'message_end', message: { role: 'assistant', usage: { totalTokens: 3434 } } }), { usedTokens: 3434, compacted: false });
  assert.deepEqual(piContext({ type: 'compaction_end', result: { summary: 'Kept' }, aborted: false }),
    { usedTokens: null, compacted: true, windowPending: true });
  assert.equal(piContext({ type: 'compaction_end', aborted: true }), null);
  assert.equal(piContext({ type: 'compaction_end', errorMessage: 'Nothing to compact', aborted: false }), null);
  assert.deepEqual(piStatsContext({ contextUsage: { tokens: 3434, contextWindow: 272_000, percent: 1.26 } }),
    { windowTokens: 272_000, usedTokens: 3434, windowPending: false });
  // Just after a compaction pi knows its window but not the fill.
  assert.deepEqual(piStatsContext({ contextUsage: { tokens: null, contextWindow: 272_000, percent: null } }),
    { windowTokens: 272_000, windowPending: false });
  assert.deepEqual(grokContext({ input_tokens: 10, cache_read_input_tokens: 200, cache_creation_input_tokens: 0, output_tokens: 5 }), { usedTokens: 215, compacted: false });
});

test('the shared conversation boundary applies the floor, its window cap, and token/percent limits in one formula', () => {
  const policy = { tokens: 300_000, percent: 50, floorTokens: 200_000, floorPercent: 80 };
  assert.deepEqual(conversationBoundary(policy, 258_400, 199_999), { tokens: 200_000, source: 'tokens', reached: false });
  assert.deepEqual(conversationBoundary(policy, 258_400, 200_000), { tokens: 200_000, source: 'tokens', reached: true });
  assert.deepEqual(conversationBoundary(policy, 200_000), { tokens: 160_000, source: 'percent', reached: null });
  assert.deepEqual(conversationBoundary(policy, 475_000, 237_499), { tokens: 237_500, source: 'percent', reached: false });
  assert.deepEqual(conversationBoundary(policy, 475_000, 237_500), { tokens: 237_500, source: 'percent', reached: true });
  assert.deepEqual(conversationBoundary(policy, 512_000), { tokens: 256_000, source: 'percent', reached: null });
  assert.deepEqual(conversationBoundary(policy, 1_000_000), { tokens: 300_000, source: 'tokens', reached: null });
  assert.deepEqual(conversationBoundary(policy, null, 300_000), { tokens: 300_000, source: 'tokens', reached: true });
  assert.deepEqual(conversationBoundary({ ...policy, floorTokens: 0 }, 258_400), { tokens: 129_200, source: 'percent', reached: null });
  assert.deepEqual(conversationBoundary({ ...policy, percent: 0 }, 258_400), { tokens: 200_000, source: 'tokens', reached: null });
  assert.deepEqual(conversationBoundary({ ...policy, percent: 0, floorTokens: 0 }, 258_400), { tokens: 300_000, source: 'tokens', reached: null });
  assert.equal(conversationBoundary({ tokens: 0, percent: 50, floorTokens: 0, floorPercent: 80 }, 201)?.tokens, 101);
  assert.equal(conversationBoundary({ tokens: 0, percent: 50, floorTokens: 200_000, floorPercent: 80 }, null), null);
  assert.equal(conversationBoundary({ tokens: 0, percent: 0, floorTokens: 0, floorPercent: 80 }, 475_000), null);
});

test('a model\'s window: what a person wrote, else what its agent reported, else what ships', () => {
  assert.deepEqual(resolveContextLimits({ setting: { window: 300_000 }, reported: { window: 475_000 }, default: { window: 1 } }),
    { windowTokens: 300_000, windowFrom: 'setting' });
  assert.deepEqual(resolveContextLimits({ setting: {}, reported: { window: 475_000 }, default: { window: 256_000 } }),
    { windowTokens: 475_000, windowFrom: 'reported' });
  assert.deepEqual(resolveContextLimits({ default: { window: 256_000 } }), { windowTokens: 256_000, windowFrom: 'default' });
  assert.deepEqual(resolveContextLimits({}), { windowTokens: null, windowFrom: null });
});

test('what an agent reported is kept per kind of agent and model, read for every profile of that kind, and a person\'s value wins', t => {
  const root = mkdtempSync(join(tmpdir(), 'context-limits-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.alpacawork'));
  writeFileSync(join(root, 'config.yaml'), 'agents:\n  codex:\n    params:\n      model: [gpt-6.1-sol]\n  mine:\n    adapter: codex\n    params:\n      model: [gpt-6.1-sol]\n    context:\n      gpt-6.1-sol:\n        window: 300000\n');
  const run = (agent: string) => ({ agent, launch: { adapter: 'codex', values: { model: 'gpt-6.1-sol' } } }) as never;
  recordReportedContext(root, 'codex', 'gpt-6.1-sol', { windowTokens: 475_000 });
  const record = join(root, '.alpacawork', 'context-reported.json'), written = statSync(record).mtimeMs;
  recordReportedContext(root, 'codex', 'gpt-6.1-sol', { windowTokens: 475_000, usedTokens: 10 });
  assert.equal(statSync(record).mtimeMs, written, 'a repeated figure writes nothing');
  assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')), { codex: { 'gpt-6.1-sol': { window: 475_000 } } });
  assert.equal(contextLimitsFor(root, run('codex')).windowTokens, 475_000);
  assert.deepEqual([contextLimitsFor(root, run('mine')).windowTokens, contextLimitsFor(root, run('mine')).windowFrom], [300_000, 'setting']);
});

test('a window is written only for a model the agent lists, and what ships is for listed models', () => {
  const parse = (context: unknown) => agentSettingSchemaFor('codex').safeParse({ params: { model: ['gpt-6.2-sol'] }, context });
  assert.ok(parse({ 'gpt-6.2-sol': { window: 300_000 }, '-': { window: 200_000 } }).success);
  const stale = parse({ 'gpt-5': { window: 300_000 } });
  assert.ok(!stale.success && stale.error.issues.some(issue => issue.path.join('.') === 'context.gpt-5' && issue.message === 'Unknown model candidate'));
  for (const adapter of Object.values(AGENT_ADAPTERS))
    for (const model of Object.keys(adapter.contextDefaults)) assert.ok(adapter.defaultParams.model?.includes(model), `${adapter.id} ${model}`);
});

test('a compaction whose agent does not say the fill after it is kept with the next fill read, or without one at the end', t => {
  const folder = mkdtempSync(join(tmpdir(), 'agent-compaction-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const told: { beforeTokens: number | null; afterTokens: number | null }[] = [];
  const activity = new OutputActivityReader(adapters.codex, undefined, () => {}, fill => told.push(fill));
  const emit = (...contexts: object[]) => {
    for (const context of contexts) appendFileSync(join(folder, 'stdout.log'), JSON.stringify({ type: 'context.updated', context }) + '\n');
    activity.poll(folder);
  };
  // Codex compacts on its own and says only that it did; its next model call says the compacted conversation's fill.
  emit({ usedTokens: 90_087, compacted: false }, { usedTokens: null, compacted: true });
  assert.deepEqual(told, []);
  emit({ usedTokens: 31_000, compacted: false });
  assert.deepEqual(told, [{ beforeTokens: 90_087, afterTokens: 31_000 }]);
  emit({ usedTokens: 60_000, compacted: false }, { usedTokens: null, compacted: true });
  activity.finish(folder, 'done');
  assert.deepEqual(told.at(-1), { beforeTokens: 60_000, afterTokens: null }, 'a Run that ends first keeps it without the fill after');
});

test('each agent that says how full its conversation was before a compaction is taken at its word', () => {
  // Claude and Copilot say both figures; pi says the one before, and the next fill read gives the one after.
  assert.deepEqual(adapters.claude.contextReader()({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 610_000, post_tokens: 140_000 } }),
    { usedTokens: 140_000, compacted: true, compactedFrom: 610_000, compactionDetails: { automatic: true } });
  assert.deepEqual(copilotContext('session.compaction_complete', { success: true, preCompactionTokens: 500_000, postCompactionTokens: 90_000 }),
    { usedTokens: 90_000, compacted: true, compactedFrom: 500_000, windowPending: true, compactionDetails: {} });
  assert.deepEqual(piContext({ type: 'compaction_end', result: { summary: 'Kept', tokensBefore: 120_000 }, aborted: false }),
    { usedTokens: null, compacted: true, compactedFrom: 120_000, windowPending: true });
});

test('a compaction keeps its turn’s late window and ignores an aborted Pi response', t => {
  const folder = mkdtempSync(join(tmpdir(), 'agent-compaction-window-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const told: unknown[] = [];
  const activity = new OutputActivityReader(adapters.pi, undefined, undefined, fill => told.push(fill));
  const emit = (...rows: unknown[]) => {
    for (const row of rows) appendFileSync(join(folder, 'stdout.log'), JSON.stringify(row) + '\n');
    activity.poll(folder);
  };
  const context = (update: unknown) => ({ type: 'context.updated', context: update });
  const piCompaction = piContext({ type: 'compaction_end', result: { tokensBefore: 120_000 }, aborted: false });
  emit(context(piCompaction));
  const aborted = piContext({ type: 'message_end', message: { role: 'assistant', stopReason: 'aborted', usage: { totalTokens: 0 } } });
  assert.equal(aborted, null);
  emit(context(aborted), { type: 'turn.failed' });
  assert.deepEqual(told, [{ beforeTokens: 120_000, afterTokens: null }]);

  emit(context(piCompaction), context(piContext({ type: 'message_end', message: { role: 'assistant', usage: { totalTokens: 9_000 } } })));
  assert.equal(told.length, 1, 'the fill is known, but the current window has yet to arrive');
  emit(context(piStatsContext({ contextUsage: { tokens: 9_000, contextWindow: 272_000 } })), { type: 'turn.completed' });
  assert.deepEqual(told.at(-1), { beforeTokens: 120_000, afterTokens: 9_000, reportedWindowTokens: 272_000 });

  emit(context(copilotContext('session.compaction_complete', { success: true, preCompactionTokens: 180_000, postCompactionTokens: 13_000 })));
  assert.equal(told.length, 2);
  emit(context(copilotContext('session.usage_info', { currentTokens: 14_000, tokenLimit: 224_000 })));
  assert.deepEqual(told.at(-1), { beforeTokens: 180_000, afterTokens: 13_000, reportedWindowTokens: 224_000 });

  emit(context(copilotContext('session.compaction_complete', { success: true, preCompactionTokens: 180_000, postCompactionTokens: 13_000,
    tokenLimit: 200_000, trigger: 'model_switch' })));
  assert.deepEqual(told.at(-1), { beforeTokens: 180_000, afterTokens: 13_000, reportedWindowTokens: 200_000, automatic: true });
  assert.equal(readRunActivity(folder)?.context?.reportedWindowTokens, 224_000, 'the compaction target is not the live model’s limit');
  emit(context(copilotContext('session.usage_info', { currentTokens: 14_000, tokenLimit: 400_000 })));
  assert.equal(told.length, 4, 'later usage does not add another compaction or change its target');
});

test('the fill an agent says it had before a compaction stands over the last fill read', t => {
  const folder = mkdtempSync(join(tmpdir(), 'agent-compaction-before-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const told: { beforeTokens: number | null; afterTokens: number | null }[] = [];
  const activity = new OutputActivityReader(adapters.claude, undefined, () => {}, fill => told.push(fill));
  const rows = [{ type: 'assistant', parent_tool_use_id: null, message: { content: [], usage: { input_tokens: 100_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } },
    { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 610_000, post_tokens: 140_000 } }];
  for (const row of rows) appendFileSync(join(folder, 'stdout.log'), JSON.stringify(row) + '\n');
  activity.poll(folder);
  assert.deepEqual(told, [{ beforeTokens: 610_000, afterTokens: 140_000, automatic: true }]);
});
