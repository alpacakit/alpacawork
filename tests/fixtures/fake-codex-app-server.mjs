/**
 * Stand-in for `codex app-server` over stdio for alpacawork-agent tests. It logs its argv and every request
 * to FAKE_CODEX_LOG. A turn's first input text is a JSON plan: it ends when the file `gate` exists (at
 * once without one) and fails when `fail` is set. With `child`, a sub-agent thread runs a whole turn of its own
 * first, as Codex's spawn_agent does, and the fake logs `{ child: 'done' }` after it. A steer whose text contains
 * "refuse", or one without an active turn, is an error. Turn notifications name their thread, as app-server does.
 * thread/compact/start runs a compaction-only turn, which fails with FAKE_CODEX_COMPACT_FAIL as its message when set.
 */
import { appendFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const log = value => appendFileSync(process.env.FAKE_CODEX_LOG, `${JSON.stringify(value)}\n`);
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
log({ argv: process.argv.slice(2), codexHome: process.env.CODEX_HOME, sqliteHome: process.env.CODEX_SQLITE_HOME });
let thread = null, turn = null, turns = 0;
if (process.env.FAKE_CODEX_TERM_DELAY_MS) process.on('SIGTERM', () => {
  log({ term: true }); setTimeout(() => process.exit(0), Number(process.env.FAKE_CODEX_TERM_DELAY_MS));
});
const notify = (method, params, threadId = thread) => send({ method, params: { threadId, ...params } });
const user = (id, text) => notify('item/started', { item: { type: 'userMessage', id: `u-${id}`, clientId: id, content: [{ type: 'text', text }] } });
async function run(id, plan) {
  if (plan.child) {
    const child = 'thread-child', childTurn = `child-${id}`;
    notify('turn/started', { turn: { id: childTurn } }, child);
    notify('item/completed', { item: { type: 'agentMessage', id: `m-${childTurn}`, text: 'child reply', phase: 'final_answer' } }, child);
    notify('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 999, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 9, reasoningOutputTokens: 0 } } }, child);
    notify('turn/completed', { turn: { id: childTurn, status: 'completed' } }, child);
    log({ child: 'done' });
  }
  while (plan.gate && !existsSync(plan.gate)) await delay(20);
  notify('item/started', { item: { type: 'commandExecution', id: `c-${id}`, command: 'true', aggregatedOutput: 'provider output' } });
  // `bigResult`: a tool's structured result whose line, whole, would pass the outcome reader's 2 MiB.
  if (plan.bigResult) notify('item/completed', { item: { type: 'mcpToolCall', id: `t-${id}`, server: 'db', tool: 'rows', status: 'completed',
    arguments: { table: 'invoices' }, error: null, result: { content: [], structuredContent: Array.from({ length: 2300 }, (_, n) => ({ id: n, text: 'x'.repeat(1024) })) } } });
  // `manyReceivers`: a collaboration call sent to sixty thousand threads, with a diagnostic of about 2.15 MB.
  if (plan.manyReceivers) notify('item/completed', { item: { type: 'collabAgentToolCall', id: `r-${id}`, tool: 'sendMessage', status: 'completed',
    senderThreadId: 'thread-new', prompt: 'check in', model: null, receiverThreadIds: Array.from({ length: 60_000 }, (_, n) => `thread-${n}-0123456789`),
    error: { message: 'retry diagnostic '.repeat(130_000) } } });
  // `hugeEdit`: an edit of so many files that their paths and kinds alone pass the line limit.
  if (plan.hugeEdit) notify('item/completed', { item: { type: 'fileChange', id: `e-${id}`, status: 'completed',
    changes: Array.from({ length: 60_000 }, (_, n) => ({ path: `/src/packages/module-${n}/file-${n}.ts`, kind: { type: 'add' }, diff: `+export const v${n} = ${n};` })) } });
  // `deepResult`: a valid result about 1.1 MB long, nested 2,800 arrays deep.
  if (plan.deepResult) {
    let deep = 'x'.repeat(1_100_000);
    for (let level = 0; level < 2800; level++) deep = [deep];
    notify('item/completed', { item: { type: 'mcpToolCall', id: `d-${id}`, server: 'db', tool: 'tree', status: 'completed', arguments: {}, error: null,
      result: { content: [], structuredContent: deep } } });
  }
  // `autoCompact`: [fill, compacted fill]. Codex's own compaction inside the turn tells the compacted fill before it ends.
  if (plan.autoCompact) {
    const fill = totalTokens => notify('thread/tokenUsage/updated', { tokenUsage: { modelContextWindow: 475_000,
      total: { outputTokens: totalTokens === plan.autoCompact[0] ? 0 : 1 }, last: { totalTokens } } });
    fill(plan.autoCompact[0]);
    notify('item/started', { item: { type: 'contextCompaction', id: `k-${id}` } });
    fill(plan.autoCompact[1]);
    notify('item/completed', { item: { type: 'contextCompaction', id: `k-${id}` } });
  }
  notify('item/completed', { item: { type: 'agentMessage', id: `m-${id}`, text: `reply ${id}`, phase: 'final_answer' } });
  if (!plan.noUsage) for (const outputTokens of plan.outputTotals ?? [2])
    notify('thread/tokenUsage/updated', { turnId: id, tokenUsage: { total: { inputTokens: 10 * turns, cachedInputTokens: 4, cacheWriteInputTokens: 1, outputTokens, reasoningOutputTokens: 0 } } });
  // `fail`: true, or Codex's own error kind (codexErrorInfo) to report with the failure.
  for (const rateLimits of plan.rateLimits ?? []) send({ method: 'account/rateLimits/updated', params: { rateLimits } });
  const notifyError = (turnId, codexErrorInfo) => notify('error', { turnId, willRetry: false,
    error: { message: 'fake failure notification', codexErrorInfo } });
  if (plan.notifyError) notifyError(plan.errorTurnId ?? id, plan.notifyError);
  notify('turn/completed', { turn: plan.fail ? { id, status: 'failed', error: { message: 'fake failure', ...typeof plan.fail === 'string' ? { codexErrorInfo: plan.fail } : {} } } : { id, status: 'completed' } });
  if (plan.errorAfterEnd) notifyError(id, plan.errorAfterEnd);
  turn = null;
}
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  log(message);
  const { id, method, params } = message;
  const reply = result => send({ id, result });
  if (method === 'initialize') {
    // Holds this start at a point the test chooses.
    const gate = process.env.FAKE_CODEX_INITIALIZE_GATE;
    if (gate) void (async () => {
      while (!existsSync(gate)) await delay(10);
      if (process.env.FAKE_CODEX_INITIALIZE_EXIT) process.exit(20);
      reply({});
    })();
    else reply({});
  }
  else if (method === 'config/read') reply({ config: JSON.parse(process.env.FAKE_CODEX_CONFIG ?? '{}') });
  else if (method === 'account/read') reply({ account: process.env.FAKE_CODEX_NO_ACCOUNT ? null : { type: 'chatgpt' } });
  else if (method === 'thread/start') { thread = 'thread-new'; reply({ thread: { id: thread } }); }
  else if (method === 'thread/resume') {
    thread = params.threadId;
    reply({ thread: { id: thread }, ...process.env.FAKE_CODEX_MODEL ? { model: process.env.FAKE_CODEX_MODEL } : {} });
    if (process.env.FAKE_CODEX_RESTORED_OUTPUT)
      notify('thread/tokenUsage/updated', { tokenUsage: { total: { outputTokens: Number(process.env.FAKE_CODEX_RESTORED_OUTPUT) } } });
  }
  else if (method === 'thread/compact/start') {
    reply({});
    const id = 'turn-compact', failure = process.env.FAKE_CODEX_COMPACT_FAIL;
    notify('turn/started', { turn: { id } });
    notify('item/started', { item: { type: 'contextCompaction', id: 'compaction' } });
    if (failure) {
      notify('error', { error: { message: failure }, willRetry: false, turnId: id });
      notify('turn/completed', { turn: { id, status: 'failed', error: { message: failure } } });
    } else {
      notify('item/completed', { item: { type: 'contextCompaction', id: 'compaction' } });
      notify('turn/completed', { turn: { id, status: 'completed' } });
    }
  }
  else if (method === 'turn/start') {
    let fault = {}; try { fault = JSON.parse(params.input[0].text); } catch {}
    log({ processedInput: params.clientUserMessageId });
    if (fault.disconnect_before_reply) { process.exit(17); return; }
    if (fault.error_then_exit) { send({ id, error: { message: 'provider rejected after transfer' } }); setTimeout(() => process.exit(18), 10); return; }
    turns++;
    turn = `turn-${turns}`;
    if (fault.delayed_taken) send({ id, error: { message: 'response was uncertain' } });
    else reply({ turn: { id: turn } });
    notify('turn/started', { turn: { id: turn } });
    if (fault.delayed_taken) setTimeout(() => user(params.clientUserMessageId, params.input[0].text), 75);
    else if (!fault.no_receipt) user(params.clientUserMessageId, params.input[0].text);
    let plan = {};
    try { plan = JSON.parse(params.input[0].text); } catch { /* plain text */ }
    void run(turn, plan);
  } else if (method === 'turn/steer') {
    let fault = {}; try { fault = JSON.parse(params.input[0].text); } catch {}
    log({ processedInput: params.clientUserMessageId });
    if (fault.disconnect_before_reply) { process.exit(17); return; }
    if (fault.error_then_exit) { send({ id, error: { message: 'provider rejected after transfer' } }); setTimeout(() => process.exit(18), 10); return; }
    if (fault.delayed_taken) { send({ id, error: { message: 'response was uncertain' } }); setTimeout(() => user(params.clientUserMessageId, params.input[0].text), 75); return; }
    if (!turn || params.expectedTurnId !== turn || params.input[0].text.includes('refuse'))
      send({ id, error: { code: -32600, message: turn ? 'steer refused' : 'no active turn to steer' } });
    else { reply({ turnId: turn }); user(params.clientUserMessageId, params.input[0].text); }
  }
});
