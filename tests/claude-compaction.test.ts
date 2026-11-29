/** Claude compacts with its own `/compact` command before the instruction; the rows are as Claude 2.1.330 prints them. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OutputActivityReader } from '@alpacawork/backend/test-dist/runs/activity.js';
import { AGENT_RUNTIME_ADAPTERS } from '@alpacawork/backend/test-dist/agents/registry.js';

const session = 's1', compaction = '22222222-2222-4222-8222-222222222222', instruction = '33333333-3333-4333-8333-333333333333';
const claude = AGENT_RUNTIME_ADAPTERS.claude;
const lifecycle = (id: string, state: string) => ({ type: 'command_lifecycle', state, command_uuid: id, session_id: session });
const said = (text: string) => ({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } });
const result = (text: string) => ({ type: 'result', subtype: 'success', session_id: session, result: text, is_error: false });
function read(rows: object[]) {
  const folder = mkdtempSync(join(tmpdir(), 'claude-compaction-'));
  try {
    writeFileSync(join(folder, 'stdout.log'), rows.map(row => `${JSON.stringify(row)}\n`).join(''));
    return claude.read({ mode: 'resume', session, compaction }, folder, { code: 0, signal: null });
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

test('Claude is asked to compact before the instruction, with the words to keep in focus', () => {
  const lines = claude.input.encode(instruction, 'Next step', { id: compaction, instructions: 'Keep the open decisions' }) as
    { uuid: string; message: { content: string } }[];
  assert.deepEqual(lines.map(line => [line.uuid, line.message.content]),
    [[compaction, '/compact Keep the open decisions'], [instruction, 'Next step']]);
  assert.equal(claude.input.encode(instruction, 'Next step', null).length, 1, 'no compaction, one instruction');
});

test('a compact boundary proves the compaction, and the Run still replies to its instruction', () => {
  const observed = read([lifecycle(compaction, 'started'),
    { type: 'system', subtype: 'status', status: 'compacting', session_id: session },
    { type: 'system', subtype: 'status', status: null, compact_result: 'success', session_id: session },
    { type: 'system', subtype: 'compact_boundary', session_id: session, compact_metadata: { trigger: 'manual', pre_tokens: 26141, post_tokens: 8336 } },
    result(''), lifecycle(compaction, 'completed'),
    lifecycle(instruction, 'started'), said('OTTER'), result('OTTER'), lifecycle(instruction, 'completed')]);
  assert.deepEqual(observed.compaction, { state: 'compacted', message: null });
  assert.deepEqual(observed.outcome, { state: 'succeeded', session, result: 'OTTER' });
  const folder = mkdtempSync(join(tmpdir(), 'claude-compaction-live-'));
  try {
    const rows = [{ type: 'system', subtype: 'compact_boundary', session_id: session, compact_metadata: {
      trigger: 'auto', pre_tokens: 28_000, post_tokens: 8700, duration_ms: 1234, cumulative_dropped_tokens: 19_300, messages_summarized: 12,
    } }];
    writeFileSync(join(folder, 'stdout.log'), rows.map(row => JSON.stringify(row) + '\n').join(''));
    const compactions: unknown[] = [];
    new OutputActivityReader(claude, undefined, undefined, item => compactions.push(item)).poll(folder);
    assert.deepEqual(compactions, [{ automatic: true, beforeTokens: 28_000, afterTokens: 8700,
      durationMs: 1234, cumulativeDroppedTokens: 19_300, messagesSummarized: 12 }]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('a compaction Claude declines fails with its own words, and the instruction still runs', () => {
  const observed = read([lifecycle(compaction, 'started'), said('Error: No messages to compact'), result(''),
    lifecycle(compaction, 'completed'), lifecycle(instruction, 'started'), said('Done'), result('Done')]);
  assert.deepEqual(observed.compaction, { state: 'failed', message: 'Error: No messages to compact' });
  assert.deepEqual(observed.outcome, { state: 'succeeded', session, result: 'Done' });
});

test('Claude names the window for a resumed manual compaction after the boundary and before any reply', t => {
  const folder = mkdtempSync(join(tmpdir(), 'claude-compaction-window-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const compactions: unknown[] = [];
  const activity = new OutputActivityReader(claude, undefined, undefined, fill => compactions.push(fill));
  const emit = (...rows: unknown[]) => {
    for (const row of rows) appendFileSync(join(folder, 'stdout.log'), JSON.stringify(row) + '\n');
    activity.poll(folder);
  };
  emit(lifecycle(compaction, 'started'), { type: 'system', subtype: 'init', session_id: session, model: 'main-model' },
    { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 88_000, post_tokens: 7_000 } });
  assert.deepEqual(compactions, []);
  emit({ ...result(''), modelUsage: { 'main-model': { contextWindow: 200_000 }, 'other-model': { contextWindow: 1_000_000 } } });
  assert.deepEqual(compactions, [{ automatic: false, beforeTokens: 88_000, afterTokens: 7_000, reportedWindowTokens: 200_000 }]);
});
