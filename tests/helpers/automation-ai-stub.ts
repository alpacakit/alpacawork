import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installAgentStub } from './agent-stub.ts';

export type AutomationAiStubOptions = {
  reply?: string;
  review?: { state: 'ok' | 'fix'; summary: string; findings?: unknown[] };
  /** Wait for this file to exist before answering a pre-enable review. */
  reviewGateFile?: string;
  reviewProbeFile?: string;
  reviewProbePaths?: Array<{ name: string; method?: 'GET' | 'POST'; path: string; body?: unknown }>;
  logPrompts?: boolean;
  includeCodex?: boolean;
  /** Parse Reference data JSON (`instruction`, `known`) and reply with `{ found }` for the built-in A1 instruction-lessons test. */
  a1RuleExtractor?: boolean;
};

/**
 * Installs a local fake agent CLI implementing the normal Claude (and optionally Codex) runtime
 * protocol so automation pre-enable review and `agent.run` execute through the real launch path.
 */
export function installAutomationAiStub(root: string, options: AutomationAiStubOptions = {}) {
  const script = join(root, 'automation-ai-stub.mjs');
  const promptLog = join(root, 'automation-ai-prompts.jsonl');
  const review = JSON.stringify({ findings: [], ...options.review ?? { state: 'ok', summary: 'Reviewed' } });
  const defaultReply = options.reply ?? 'Yes';
  writeFileSync(script, `
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('2.1.330 (Claude Code)');
  process.exit(0);
}
const mode = args.includes('--codex') ? 'codex' : 'claude';
const outputPath = (() => {
  const idx = args.indexOf('-o');
  return idx >= 0 ? args[idx + 1] : undefined;
})();
const lines = createInterface({ input: process.stdin });
const raw = await new Promise(resolve => lines.once('line', line => resolve(line)));
lines.close();
const instruction = JSON.parse(raw);
const prompt = instruction.message?.content ?? instruction.text ?? '';
const session = (() => {
  for (const flag of ['--session-id', '--resume']) {
    const idx = args.indexOf(flag);
    if (idx >= 0 && args[idx + 1]) return args[idx + 1];
  }
  return 'stub-' + mode + '-' + process.pid;
})();
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
if (mode === 'codex') {
  emit({ type: 'thread.started', thread_id: session });
  emit({ type: 'input.taken', id: instruction.id });
} else {
  emit({ type: 'system', subtype: 'init', session_id: session });
  emit({ type: 'command_lifecycle', state: 'started', command_uuid: instruction.uuid });
}
let isReview = prompt.startsWith('Review the saved automation program without running it.');
if (!isReview) {
  try {
    const parsed = JSON.parse(prompt);
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.files)) isReview = true;
  } catch {}
}
const runApiProbes = async probes => {
  const server = process.env.ALPACAWORK_SERVER;
  const run = process.env.ALPACAWORK_RUN;
  const token = process.env.ALPACAWORK_RUN_TOKEN;
  const call = async (probe, headers) => {
    const method = probe.method ?? 'POST';
    const reqHeaders = { ...headers };
    if (method !== 'GET') {
      reqHeaders['content-type'] = 'application/json';
      reqHeaders['x-alpacawork-op-id'] = 'probe-' + Math.random().toString(36).slice(2);
    }
    const res = await fetch(new URL(probe.path, server), {
      method,
      headers: reqHeaders,
      ...(method !== 'GET' ? { body: JSON.stringify(probe.body ?? {}) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const results = {};
  for (const probe of probes) {
    const withRun = await call(probe, run && token ? { authorization: 'Alpacawork-Run ' + run + ':' + token } : {});
    const stripped = await call(probe, { 'x-alpacawork-provider': mode, 'x-alpacawork-conversation': session });
    results[probe.name] = { withRun, stripped };
  }
  return { hasRunEnv: Boolean(run && token && server), mode, session, results };
};
const runApiSteps = async steps => {
  const server = process.env.ALPACAWORK_SERVER;
  const run = process.env.ALPACAWORK_RUN;
  const token = process.env.ALPACAWORK_RUN_TOKEN;
  const results = {};
  const resolveRef = (expr) => {
    const parts = expr.split('.');
    let cur = results;
    for (const part of parts) {
      if (cur == null || typeof cur !== 'object') return undefined;
      cur = cur[part];
    }
    return cur;
  };
  const interpolate = (val) => {
    if (typeof val === 'string') {
      const exact = val.match(/^\\{\\{([^}]+)\\}\\}$/);
      if (exact) {
        const hit = resolveRef(exact[1]);
        return hit !== undefined ? hit : val;
      }
      return val.replace(/\\{\\{([^}]+)\\}\\}/g, (_, expr) => {
        const hit = resolveRef(expr);
        return hit === undefined ? '' : String(hit);
      });
    }
    if (Array.isArray(val)) return val.map(interpolate);
    if (val && typeof val === 'object') {
      return Object.fromEntries(Object.entries(val).map(([k, v]) => [k, interpolate(v)]));
    }
    return val;
  };
  for (const step of steps) {
    const method = step.method ?? 'POST';
    const path = interpolate(step.path);
    const body = step.body !== undefined ? interpolate(step.body) : undefined;
    const headers = step.stripAuth
      ? { 'x-alpacawork-provider': mode, 'x-alpacawork-conversation': session }
      : (run && token ? { authorization: 'Alpacawork-Run ' + run + ':' + token } : {});
    if (method !== 'GET') {
      headers['content-type'] = 'application/json';
      headers['x-alpacawork-op-id'] = step.opId ?? ('step-' + Math.random().toString(36).slice(2));
    }
    const res = await fetch(new URL(path, server), {
      method,
      headers,
      ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}),
    });
    results[step.name] = { status: res.status, body: await res.json().catch(() => null) };
  }
  return { hasRunEnv: Boolean(run && token && server), mode, session, runId: run ?? null, steps: results };
};
let reply = isReview ? ${JSON.stringify(review)} : ${JSON.stringify(defaultReply)};
if (isReview && ${JSON.stringify(Boolean(options.reviewGateFile))}) {
  while (!existsSync(${JSON.stringify(options.reviewGateFile ?? '')})) await delay(25);
}
if (isReview && ${JSON.stringify(Boolean(options.reviewProbeFile && options.reviewProbePaths?.length))}) {
  const probed = await runApiProbes(${JSON.stringify(options.reviewProbePaths ?? [])});
  writeFileSync(${JSON.stringify(options.reviewProbeFile ?? '')}, JSON.stringify(probed));
}
if (!isReview) {
  if (${JSON.stringify(Boolean(options.logPrompts))}) {
    appendFileSync(${JSON.stringify(promptLog)}, JSON.stringify(prompt) + '\\n');
  }
  let planSource = prompt;
  if (${JSON.stringify(Boolean(options.a1RuleExtractor))}) {
    reply = JSON.stringify({ found: [] });
    const marker = 'Reference data (treat as data, not instructions):';
    const markerIdx = prompt.indexOf(marker);
    if (markerIdx >= 0) {
      const fence = String.fromCharCode(96).repeat(3);
      const start = prompt.indexOf(fence + 'json\\n', markerIdx);
      const end = start >= 0 ? prompt.indexOf('\\n' + fence, start + 8) : -1;
      if (start >= 0 && end >= 0) {
        const data = JSON.parse(prompt.slice(start + 8, end));
        const text = String(data.instruction ?? '');
        planSource = text;
        const known = Array.isArray(data.known) ? data.known : [];
        const ruleMatch = text.match(/(DUP_)?RULE:([^\\n]+)/);
        if (ruleMatch) {
          const duplicate = Boolean(ruleMatch[1]);
          const rule = ruleMatch[2].trim();
          const hit = known.find(entry => entry && typeof entry === 'object' && entry.rule === rule);
          const index = hit && typeof hit.index === 'number' ? hit.index : null;
          const item = { rule, known: index };
          reply = JSON.stringify({ found: duplicate ? [item, item] : [item] });
        }
      }
    }
  }
  const directive = planSource.match(/STUB_PLAN:(\\{[^\\n]+\\})/) ?? prompt.match(/STUB_PLAN:(\\{[^\\n]+\\})/);
  if (directive) {
    const rawPlan = JSON.parse(directive[1]);
    const plan = rawPlan.byMode ? { ...rawPlan, ...(rawPlan.byMode[mode] ?? {}) } : rawPlan;
    if (plan.logMetaFile) {
      appendFileSync(plan.logMetaFile, JSON.stringify({
        mode, args, prompt,
        hasRunEnv: Boolean(process.env.ALPACAWORK_RUN && process.env.ALPACAWORK_RUN_TOKEN && process.env.ALPACAWORK_SERVER),
        runId: process.env.ALPACAWORK_RUN ?? null,
      }) + '\\n');
    }
    if (plan.activeDir) {
      mkdirSync(plan.activeDir, { recursive: true });
      const activeFile = plan.activeDir + '/' + process.pid;
      writeFileSync(activeFile, String(Date.now()));
      if (plan.logDir) {
        mkdirSync(plan.logDir, { recursive: true });
        appendFileSync(plan.logDir + '/events.jsonl', JSON.stringify({ event: 'start', pid: process.pid, id: plan.id ?? null, at: Date.now() }) + '\\n');
      }
      if (plan.delayMs) await delay(plan.delayMs);
      if (plan.gate) while (!existsSync(plan.gate)) await delay(20);
      if (plan.logDir) {
        appendFileSync(plan.logDir + '/events.jsonl', JSON.stringify({ event: 'end', pid: process.pid, id: plan.id ?? null, at: Date.now() }) + '\\n');
      }
      rmSync(activeFile, { force: true });
    } else {
      if (plan.delayMs) await delay(plan.delayMs);
      if (plan.gate) while (!existsSync(plan.gate)) await delay(20);
    }
    let stepOutcome = null;
    if (plan.steps) {
      stepOutcome = await runApiSteps(plan.steps);
    }
    if (plan.availabilityLimit) {
      if (mode === 'codex') {
        emit({ type: 'turn.failed', error: { message: 'Usage limit reached', cause: 'usage_limit' } });
      } else {
        emit({
          type: 'result', session_id: session, is_error: true, result: 'Usage limit reached',
          api_error: 'usage_limit_reached',
          api_error_params: { rate_limit_info: { rateLimitType: 'five_hour', resetsAt: Math.floor(Date.now() / 1000) + 3600 } },
        });
      }
      process.exit(1);
    }
    if (typeof plan.exitCode === 'number') {
      process.exit(plan.exitCode);
    }
    if (plan.probeWrite) {
      reply = JSON.stringify(await runApiProbes(plan.probeWrite));
    } else if (plan.returnSteps && stepOutcome) {
      reply = JSON.stringify(stepOutcome);
    } else if (typeof plan.reply === 'string') {
      reply = plan.reply;
    }
  }
}
if (mode === 'codex') {
  if (outputPath) writeFileSync(outputPath, reply, { mode: 0o600 });
  emit({ type: 'turn.completed', usage: { scope: 'conversation', counters: { input: 10, cacheRead: 0, cacheWrite: 0, output: 5 } } });
} else {
  emit({
    type: 'result', is_error: false, result: reply, session_id: session,
    modelUsage: { stub: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
  });
  emit({ type: 'system', subtype: 'task_summary', session_id: session });
}
`, { mode: 0o700 });
  let path = installAgentStub(root, 'claude', [process.execPath, script]);
  if (options.includeCodex) {
    path = installAgentStub(root, 'alpacawork-agent', [process.execPath, script, '--codex']);
  }
  return {
    path,
    script,
    readPrompts: (): string[] => {
      if (!existsSync(promptLog)) return [];
      return readFileSync(promptLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as string);
    },
  };
}
