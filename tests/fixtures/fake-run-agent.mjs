import { createInterface } from 'node:readline';
/** Controlled local CLI: file gates, output formats, and one three-generation group. */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const args = process.argv.slice(2);
function arg(name) {
  const embedded = args.find(a => a.startsWith(`${name}=`));
  if (embedded) return embedded.slice(name.length + 1);
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
const root = arg('--root'), branch = arg('--branch'), leader = Number(arg('--leader') ?? process.pid);
if (!root || !realpathSync(root).startsWith(realpathSync(tmpdir()) + sep) || !basename(root).startsWith('alpacawork-'))
  throw new Error('Fake agent requires an isolated temporary alpacawork root');
mkdirSync(join(root, 'processes'), { recursive: true });
const receipt = join(root, 'processes', `${process.pid}.json`);
const save = extra => writeFileSync(receipt, JSON.stringify({ pid: process.pid, pgid: leader, branch: branch ?? 'agent', ...extra }));
if (branch) {
  if (arg('--stubborn') === 'yes' && branch === 'grandchild') process.on('SIGTERM', () => {
    writeFileSync(join(root, 'term-grandchild'), String(Date.now()));
  });
  save({ ready: true });
  if (branch === 'child') spawn(process.execPath, [import.meta.filename, '--root', root, '--branch', 'grandchild', '--leader', String(leader), '--stubborn', arg('--stubborn')], { stdio: 'ignore' });
  setInterval(() => {}, 1000);
} else {
  let plan = {};
  const lines = createInterface({ input: process.stdin });
  const resumeCheck = existsSync(join(root, 'check-resume')) && arg('--resume');
  const model = 'claude-sonnet-4-6';
  if (resumeCheck) save({ ready: true, session: resumeCheck });
  const instruction = await new Promise(done => {
    lines.on('line', async line => {
      const input = JSON.parse(line);
      if (resumeCheck && input.type === 'control_request') {
        if (input.request.subtype === 'get_context_usage') {
          while (!existsSync(join(root, 'resume-model'))) await delay(20);
          process.stdout.write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success',
            request_id: input.request_id, response: { model: readFileSync(join(root, 'resume-model'), 'utf8') } } })}\n`);
        }
        return;
      }
      done(input);
    });
  });
  const prompt = instruction.message?.content ?? instruction.text;
  try { plan = JSON.parse(prompt); } catch {
    // Formal Task requests contain the synthetic plan as the request body's own JSON line.
    const request = prompt.split('\n## Request\n')[1]?.split('\n\n')[0] ??
      ('\n' + prompt).split('\nRequest ID of this input: ')[1] ?? prompt;
    const body = request.split('\n').find(line => line.startsWith('{'));
    if (body) { try { plan = JSON.parse(body); } catch {} }
  }
  // A resumed turn told to stop on the limit again, as a provider that lifted its limit later than it said.
  if (resumeCheck && existsSync(join(root, 'limit-again'))) plan = { ...plan, weeklyLimit: true };
  const format = arg('--format'), session = arg('--session') ?? arg('--session-id') ?? arg('--resume') ?? (args.includes('resume') ? args.at(-1) : undefined) ?? plan.session ?? `fake-${process.pid}`;
  const result = arg('--result') ?? arg('-o');
  // Primary-only controls keep a fallback on the original prompt from repeating this agent's process setup.
  const processGroup = plan.claudeGroup ? format === 'claude' : plan.group;
  const detached = Boolean(plan.claudeDetached && format === 'claude');
  if (processGroup) spawn(process.execPath, [import.meta.filename, '--root', root, '--branch', 'child', '--leader', String(leader), '--stubborn', plan.stubborn ? 'yes' : 'no'], { stdio: 'ignore' });
  if (detached) spawn(process.execPath, [import.meta.filename, '--root', root, '--branch', 'detached'], { detached: true, stdio: 'ignore' }).unref();
  save({ ready: true, env: process.env, prompt, cwd: process.cwd(), session });
  if (resumeCheck && existsSync(join(root, 'lose-resume-receipt'))) process.exit(1);
  const emit = value => {
    const bytes = Buffer.from(JSON.stringify(value) + '\n');
    if (plan.invalidUtf8 && value.type === 'result') bytes[bytes.indexOf('"result":"') + 10] = 0xff;
    process.stdout.write(bytes);
  };
  // A bridge whose service turns the request away: it never says that it took an input in.
  if (plan.refusal && format === 'codex') {
    const { error, uncertain, unfinishedTool, afterMessage } = plan.refusal, ids = [instruction.id];
    lines.on('line', line => ids.push(JSON.parse(line).id));
    emit({ type: 'thread.started', thread_id: session });
    if (unfinishedTool) emit({ type: 'item.started', item: { id: 'fake-tool', type: 'command_execution', command: 'private' } });
    if (afterMessage) { emit({ type: 'input.taken', id: instruction.id }); while (ids.length < 2 || !existsSync(afterMessage)) await delay(20); }
    emit({ type: 'turn.failed', error });
    if (uncertain) for (const id of ids) emit({ type: 'input.uncertain', id });
    await new Promise(done => process.stdout.write('', done));
    process.exit(1);
  }
  if (plan.receiveJoined && format === 'claude') {
    lines.on('line', line => {
      const input = JSON.parse(line);
      emit({ type: 'command_lifecycle', state: 'started', command_uuid: input.uuid });
    });
  } else lines.close();
  if (format === 'codex' && !plan.busy) {
    emit({ type: 'thread.started', thread_id: session });
    emit({ type: 'input.taken', id: instruction.id });
    if (plan.activity) emit({ type: 'item.started', item: { id: 'fake-tool', type: 'command_execution', command: plan.activityCommand ?? 'private' } });
    for (const context of plan.contexts ?? []) emit({ type: 'context.updated', context });
  }
  if (format === 'claude') {
    emit({ type: 'system', subtype: 'init', session_id: session, model });
    emit({ type: 'command_lifecycle', state: 'started', command_uuid: instruction.uuid });
    if (plan.activity) emit({ type: 'assistant', parent_tool_use_id: null, timestamp: new Date().toISOString(), message: { content: [
      { type: 'tool_use', id: 'fake-tool', name: 'Bash', input: { command: plan.activityCommand ?? 'private' } }] } });
  }
  // The agent compacts its own conversation as it nears its limit: its fill before, then the boundary with the fill after.
  if (plan.compact && format === 'claude') {
    emit({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Working' }],
      usage: { input_tokens: plan.compact.before, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } });
    emit({ type: 'system', subtype: 'compact_boundary', session_id: session, compact_metadata: { trigger: 'auto', post_tokens: plan.compact.after } });
  }
  for (const event of plan.beforeResult ?? []) emit({ session_id: session, ...event });
  if (format !== 'claude' && format !== 'codex') emit({ type: 'input.taken', id: instruction.id });
  const gate = plan.claudeGate ? format === 'claude' && plan.claudeGate : plan.gate;
  if (gate) while (!existsSync(gate)) await delay(20);
  if (plan.receiveJoined) lines.close();
  const limit = plan.weeklyLimit
    ? { text: "You've hit your weekly limit · resets Jan 1, 9am (Asia/Tokyo)", rateLimitType: 'seven_day' }
    : plan.sessionLimit
      ? { text: "You've hit your 5-hour limit · resets Jan 1, 9am (Asia/Tokyo)", rateLimitType: 'five_hour' }
      : null;
  if (limit && format === 'claude') {
    if (plan.activity && !plan.unfinishedTool) emit({ type: 'user', timestamp: new Date().toISOString(), message: { content: [
      { type: 'tool_result', tool_use_id: 'fake-tool', content: 'private' }] } });
    await new Promise(resolve => process.stdout.write(JSON.stringify({
      type: 'result', is_error: true, result: limit.text, session_id: session,
      api_error: 'usage_limit_reached', api_error_params: { rate_limit_info: { rateLimitType: limit.rateLimitType, resetsAt: 4_102_444_800 } },
    }) + '\n', resolve));
    process.exit(1);
  }
  if (plan.fallbackGate && format === 'codex') while (!existsSync(plan.fallbackGate)) await delay(20);
  if (processGroup) await new Promise(() => { setInterval(() => {}, 1000); });
  if (plan.busy) { process.stderr.write(`thread ${session} already has an active writer (code -32600)\n`); process.exit(1); }
  if (plan.exit) { process.stderr.write('fake failure\n'); process.exit(plan.exit); }
  // Images the agent read: one event per image, as long Runs record them before their final event.
  for (let written = 0; written < (plan.imageBytes ?? 0);) {
    const data = 'A'.repeat(1024 * 1024);
    const line = JSON.stringify(format === 'codex'
      ? { type: 'item.completed', item: { type: 'mcp_tool_call', result: { content: [{ type: 'image', data }] } } }
      : { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'fake-image',
        content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }] }] } }) + '\n';
    process.stdout.write(line);
    written += Buffer.byteLength(line);
  }
  if (plan.brokenLine) process.stdout.write('{broken json\n');
  if (plan.oversizedLine) process.stdout.write(`${JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', output: 'x'.repeat(2 * 1024 * 1024) } })}\n`);
  const cliResult = plan.cliTaskGet ? spawnSync(process.execPath,
    [plan.cliPath, 'task', 'get', '--task', plan.cliTaskGet], { encoding: 'utf8', timeout: 10_000 }) : null;
  const output = cliResult ? JSON.stringify({ code: cliResult.status, body: cliResult.stdout, error: cliResult.stderr,
    server: process.env.ALPACAWORK_SERVER })
    : plan.environment ? JSON.stringify(process.env) : plan.bytes ? 'x'.repeat(plan.bytes) : plan.output ?? 'fake result';
  if (format === 'claude') {
    if (plan.activity) emit({ type: 'user', timestamp: new Date().toISOString(), message: { content: [
      { type: 'tool_result', tool_use_id: 'fake-tool', content: 'private' }] } });
    emit({ type: 'result', is_error: plan.isError ?? false, result: output,
      session_id: plan.mismatch ? 'wrong-session' : session,
      ...(plan.usage ? { modelUsage: { fake: plan.usage } } : {}) });
    emit({ type: 'system', subtype: 'task_summary', session_id: session });
  }
  else if (format === 'codex' && plan.activity) emit({ type: 'item.completed', item: { id: 'fake-tool', type: 'command_execution', output: 'private' } });
  if (format === 'codex') emit({ type: 'turn.completed', ...(plan.usage ? { usage: plan.usage.scope ? plan.usage : { scope: 'conversation', counters: { input: plan.usage.input_tokens - (plan.usage.cached_input_tokens ?? 0) - (plan.usage.cache_write_input_tokens ?? 0), cacheRead: plan.usage.cached_input_tokens ?? 0, cacheWrite: plan.usage.cache_write_input_tokens ?? 0, output: plan.usage.output_tokens } } } : {}) });
  else if (format !== 'codex' && format !== 'claude' && !plan.resultOnly) process.stdout.write(output);
  if (result && !plan.noResult) writeFileSync(result, plan.invalidUtf8 ? Buffer.from([0xff]) : output, { mode: 0o600 });
  if (plan.afterResultGate) while (!existsSync(plan.afterResultGate)) await delay(20);
  if (plan.exitAfterResult) process.exit(plan.exitAfterResult);
}
