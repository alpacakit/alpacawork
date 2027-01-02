import { partialTokenCounters, usageTimestamp } from '@alpacawork/contract/usage-observations';
/** GitHub Copilot SDK protocol and options. Admission is distinct from user.message delivery. */
import { readFileSync } from 'node:fs';
import { platform } from '@alpacawork/core';
import { managedSkillsRoot } from '@alpacawork/core/installed-skills';
import { CopilotClient, RuntimeConnection, approveAll, type CopilotSession, type SessionEvent } from '@github/copilot-sdk';
import { saveReply } from './reply.js';
import type { Admission, CompactionResult, Instruction, Runtime, RuntimeIO } from './run.js';
import type { ResumeIdentity } from '@alpacawork/contract';
import { parseFlags, withUsage } from './options.js';
import { CallUsageReports, measuredUsage, ModelOutput, outputSpan, usageRecord } from './usage.js';
import type { AgentUsage } from '@alpacawork/contract/agent-bridge';
import { limitWindow, type LimitWindow, type LimitsReport } from '@alpacawork/contract/agent-limits';
import { callTokens, type ContextUpdate } from '@alpacawork/contract/agent-context';
import { emitToolEnd, emitToolStart } from './tool-activity.js';
import { signedOutAvailability } from '@alpacawork/contract/agent-adapters';
import { usageLimitAvailability, type RunFailure } from '@alpacawork/contract/run-failure';

type Options = { model: string | null; output: string | null; resume: string | null; serverUrl: string | null; autoCompactRatio: number | null;
  instructions: string | null; subagents: boolean };
const USAGE = 'Usage: alpacawork-agent copilot [-m MODEL] [-o FILE] [--server-url URL] [--auto-compact-ratio NUMBER] [--instructions FILE] [--no-subagents] [resume SESSION]';
/** Copilot's own tools for its subagents. */
const SUBAGENT_TOOLS = ['task', 'read_agent', 'list_agents', 'write_agent'];

function parseOptions(args: string[]): Options {
  const options: Options = { model: null, output: null, resume: null, serverUrl: null, autoCompactRatio: null, instructions: null, subagents: true };
  const model = (value: string) => { options.model = value; }, output = (value: string) => { options.output = value; };
  parseFlags(args, new Map([
    ['-m', model], ['--model', model],
    ['-o', output], ['--output-last-message', output],
    ['--server-url', value => { options.serverUrl = value; }],
    ['--instructions', value => { options.instructions = value; }],
    ['--auto-compact-ratio', value => {
      const ratio = Number(value);
      if (!(ratio > 0 && ratio <= 1)) throw new Error('--auto-compact-ratio must be greater than 0 and at most 1');
      options.autoCompactRatio = ratio;
    }],
    ['resume', value => {
      if (options.resume !== null) throw new Error('resume takes one SESSION');
      options.resume = value;
    }],
  ]), new Map([['--no-subagents', () => { options.subagents = false; }]]));
  return options;
}

export class CopilotRuntime implements Runtime {
  private readonly options: Options;
  private client: CopilotClient | null = null;
  private session: CopilotSession | null = null;
  private busy = false;
  private closing = false;
  private sending = false;
  private buffered: SessionEvent[] = [];
  private waiting = new Map<string, { input: Instruction; observed: boolean; interactionId?: string }>();
  private lastMessage = '';
  /** Every model call of this process (one Run), so each turn's completion carries the Run's whole usage so far. */
  private readonly calls = new Map<string, { outputTokens?: number }>();
  private readonly output = new ModelOutput();
  private readonly observations = new CallUsageReports();
  private turnCount = 0;
  private lastFailed = false;
  private health: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(args: string[], private readonly io: RuntimeIO) {
    this.options = withUsage(USAGE, () => parseOptions(args));
  }
  idle(): boolean { return !this.busy; }
  turns(): number { return this.turnCount; }
  failed(): boolean { return this.lastFailed; }
  close(): void {
    this.closing = true;
    this.stopHealth();
    void this.stopClient();
  }
  private async stopClient(): Promise<void> { await this.client?.stop().catch(() => {}); }
  /**
   * One step of start. The SDK spawns its runtime only after a wait of its own, so a close during a step may have found
   * nothing to stop yet: a step that finishes after close stops what it opened and goes no further.
   */
  private async opening<T>(step: Promise<T>): Promise<T> {
    const opened = await step;
    if (this.closing) {
      await this.stopClient();
      throw new Error('Copilot closed during start');
    }
    return opened;
  }

  async start(): Promise<void> {
    const connection = this.options.serverUrl ? RuntimeConnection.forUri(this.options.serverUrl) : undefined;
    const client = new CopilotClient({ connection, workingDirectory: process.cwd() });
    this.client = client;
    await this.opening(client.start());
    // The SDK finds no personal skills by itself: it is given the folder alpacawork installs them in for every kind that
    // reads it (and nothing else of the person's configuration). Without it a coordinator told to load its skill searches the disk for it.
    const config = { ...(this.options.model ? { model: this.options.model } : {}), onPermissionRequest: approveAll, streaming: true,
      skillDirectories: [managedSkillsRoot(platform.user.home())],
      ...(this.options.instructions
        ? { systemMessage: { mode: 'append' as const, content: readFileSync(this.options.instructions, 'utf8') } } : {}),
      ...(this.options.subagents ? {} : { excludedTools: SUBAGENT_TOOLS }),
      ...(this.options.autoCompactRatio === null ? {} : {
        infiniteSessions: { backgroundCompactionThreshold: this.options.autoCompactRatio },
      }) };
    const session = await this.opening(this.options.resume
      ? client.resumeSession(this.options.resume, config)
      : client.createSession(config));
    this.session = session;
    session.on(event => {
      if (this.sending) this.buffered.push(event);
      else {
        try { this.receive(event); }
        catch (error) { this.io.fatal(error instanceof Error ? error : new Error(String(error))); }
      }
    });
    const model = this.options.model && this.options.model !== 'auto'
      ? (await this.opening(session.rpc.model.getCurrent().catch(() => null)))?.modelId : undefined;
    this.io.emit({ type: 'thread.started', thread_id: session.sessionId, ...(model && model !== 'auto' && { model }) });
  }

  /** Copilot compacts with the session's model. A session on Auto has none until a prompt of this process lets Auto pick
   * one, and the model Auto picked earlier is refused when chosen by name, so such a conversation needs a chosen model. */
  async compact(instructions: string | null): Promise<CompactionResult> {
    const session = this.session;
    if (!session) throw new Error('Copilot session is not ready');
    let message: string;
    try {
      const result = await session.rpc.history.compact(instructions === null ? {} : { customInstructions: instructions });
      if (result.success) return { compacted: true };
      message = 'Copilot did not compact the conversation';
    } catch (error) { message = error instanceof Error ? error.message : String(error); }
    const model = (await session.rpc.model.getCurrent().catch(() => null))?.modelId;
    // Copilot's own words come first: on Auto they may have another cause, such as nothing to compact yet.
    if (!model || model === 'auto') message = `${message.replace(/\.$/, '')}. On Auto model selection Copilot cannot compact ` +
      'before a turn has picked a model: choose a model for Copilot in the agent settings to compact its conversations.';
    return { compacted: false, message };
  }

  async deliver(input: Instruction): Promise<Admission> {
    if (!this.session) throw new Error('Copilot session is not ready');
    const first = !this.busy;
    if (first) {
      this.busy = true;
      this.lastMessage = '';
      this.io.emit({ type: 'turn.started' });
      this.startHealth();
    }
    this.sending = true;
    try {
      const messageId = await this.session.send({ prompt: input.text, mode: first ? 'enqueue' : 'immediate' });
      this.waiting.set(messageId, { input, observed: false });
      return { state: 'transferred' };
    } catch (error) {
      if (first) {
        this.busy = false;
        this.stopHealth();
        this.io.idle();
      }
      return { state: 'uncertain', message: error instanceof Error ? error.message : String(error) };
    } finally {
      this.sending = false;
      for (const event of this.buffered.splice(0)) this.receive(event);
    }
  }

  async verifyResume(identity: ResumeIdentity): Promise<boolean> {
    const session = this.session;
    if (!session || this.options.resume !== identity.session || session.sessionId !== identity.session || this.busy || this.turnCount !== 0)
      return false;
    return (await session.rpc.model.getCurrent().catch(() => null))?.modelId === identity.model;
  }

  /** The call's own interval: the SDK says when it ended and how long it took; a missing, invalid or zero duration cannot place it. */
  private static span(timestamp: unknown, duration: unknown) {
    const endedAt = usageTimestamp(timestamp);
    return endedAt !== null && typeof duration === 'number' && Number.isFinite(duration) && duration >= 0
      ? outputSpan(Date.parse(endedAt) - duration, endedAt) : null;
  }

  private observeUsage(key: string, usage: { outputTokens?: number; duration?: number }, reportOutput: boolean, event: SessionEvent): void {
    const previous = this.calls.get(key);
    // A count of 0 leaves the call open, as ModelOutput does: a later count for it replaces it.
    if (previous && (callTokens(previous.outputTokens) || callTokens(usage.outputTokens) === null)) return;
    this.calls.set(key, usage);
    this.observations.report(row => this.io.emit(row), copilotCallCounters(usage), { id: key, parentId: event.agentId, at: event.timestamp });
    // A call without a positive duration cannot be told apart from a parallel one, so it stays out of the speed: counting
    // it at the read second would squeeze it. Its usage and the conversation's fill still count.
    const span = CopilotRuntime.span(event.timestamp, usage.duration);
    if (reportOutput && span !== null)
      this.output.report(event => this.io.emit(event), callTokens(usage.outputTokens), key, span);
  }

  private receive(event: SessionEvent): void {
    if (this.closing) return;
    // Sub-agents' model calls are this Run's cost too; their other events are not this conversation's. A compaction's model
    // call has no assistant.usage: its counters, in the same fields, come with its end.
    if (event.type === 'assistant.usage') {
      const key = event.data.apiCallId ? `call:${event.data.apiCallId}` : `event:${event.id}`;
      this.observeUsage(key, event.data, true, event);
      return;
    }
    // Its end also says the conversation's fill after it (copilotContext).
    if (event.type === 'session.compaction_complete' && event.data.compactionTokensUsed) {
      const key = event.data.requestId ? `compaction:${event.data.requestId}` : `event:${event.id}`;
      this.observeUsage(key, event.data.compactionTokensUsed, this.busy && event.data.trigger !== 'manual', event);
    }
    if (event.agentId) return;
    const context = copilotContext(event.type, event.data);
    if (context) { this.io.emit({ type: 'context.updated', context }); return; }
    if (event.type === 'user.message' && event.data.messageId) {
      const pending = this.waiting.get(event.data.messageId);
      if (!pending) return;
      pending.observed = true;
      pending.interactionId = event.data.interactionId;
      // Queued is admission to a later SDK turn, not evidence that it has begun.
      if (event.data.delivery === 'idle' || event.data.delivery === 'steering' || event.data.turnId)
        this.take(event.data.messageId);
    } else if (event.type === 'assistant.turn_start') {
      for (const [messageId, pending] of this.waiting)
        if (pending.interactionId && pending.interactionId === event.data.interactionId) this.take(messageId);
    } else if (event.type === 'session.model_change') {
      this.io.emit({ type: 'model.changed' });
    } else if (event.type === 'assistant.message_delta' && this.busy && event.data.deltaContent) {
      if (!this.lastMessage) this.io.emit({ type: 'response.started' });
      this.lastMessage += event.data.deltaContent;
    } else if (event.type === 'assistant.message') {
      if (event.data.originatingMessageId) this.take(event.data.originatingMessageId);
      if (this.busy && typeof event.data.content === 'string') {
        this.lastMessage = event.data.content;
        this.io.emit({ type: 'item.completed', item: { type: 'agent_message', text: event.data.content } });
      }
    } else if (event.type === 'tool.execution_start') {
      const { toolCallId, toolName, mcpServerName, mcpToolName, arguments: args } = event.data;
      emitToolStart(this.io, toolCallId, mcpServerName && mcpToolName ? `mcp__${mcpServerName}__${mcpToolName}` : toolName, args);
    } else if (event.type === 'tool.execution_complete') {
      const { toolCallId, success, result, error } = event.data;
      emitToolEnd(this.io, toolCallId, result?.content ?? error?.message, success === false);
    } else if (event.type === 'session.error') {
      if (event.data.eligibleForAutoSwitch !== true) this.finish(copilotFailure(event.data));
    } else if (event.type === 'session.idle') {
      this.finish(event.data.aborted ? { message: 'Copilot turn aborted' } : null);
    }
  }

  private take(messageId: string): void {
    const pending = this.waiting.get(messageId);
    if (!pending) return;
    this.waiting.delete(messageId);
    this.io.started(pending.input.id);
  }

  private finish(error: RunFailure | null): void {
    if (!this.busy) return;
    if (error === null) {
      // A prior turn's idle can race with an unacknowledged send. Only a seen user.message belongs to
      // the queue that this idle guarantees has drained; wait for a later idle for unseen messages.
      for (const [messageId, pending] of this.waiting)
        if (pending.observed) this.take(messageId);
      if (this.waiting.size) return;
    } else this.waiting.clear();
    this.busy = false;
    this.stopHealth();
    this.turnCount++;
    this.lastFailed = error !== null;
    saveReply(this.options.output, this.lastMessage, this.lastFailed);
    if (error) {
      this.io.emit({ type: 'turn.failed', error,
        ...(error.cause === 'weekly_limit' && { timedLimit: { window: 'weekly', resetsAt: null } }) });
    }
    else {
      this.io.emit({ type: 'turn.completed', usage: copilotUsage([...this.calls.values()]) });
    }
    this.io.idle();
  }

  private startHealth(): void {
    this.stopHealth();
    this.health = setInterval(() => {
      if (!this.busy || this.checking || !this.client) return;
      this.checking = true;
      void this.client.ping().catch(error => {
        if (!this.closing) {
          this.io.fatal(new Error(`Copilot SDK connection lost: ${error instanceof Error ? error.message : String(error)}`));
        }
      }).finally(() => { this.checking = false; });
    }, 500);
  }
  private stopHealth(): void {
    if (this.health) clearInterval(this.health);
    this.health = null;
  }
}

export function copilotFailure({ message, errorType, errorCode }: { message: string; errorType?: string; errorCode?: string }): RunFailure {
  if (errorCode === 'user_weekly_rate_limited') return { message, ...usageLimitAvailability({ kind: 'weekly', modelScoped: false, resetsAt: null }) };
  if (errorType === 'authentication' || message.includes('No GitHub OAuth token')) return { message, ...signedOutAvailability('copilot') };
  return errorType === 'quota' ? { message, ...usageLimitAvailability() } : { message };
}

/** The fill the SDK counts before each model call, against the prompt's limit; a compaction's own figure after it. */
export function copilotContext(type: string, value: unknown): ContextUpdate | null {
  const data = usageRecord(value);
  if (type === 'session.usage_info') {
    const used = callTokens(data.currentTokens), limit = callTokens(data.tokenLimit);
    if (used === null && !limit) return null;
    return { ...(used === null ? {} : { usedTokens: used, compacted: false }),
      ...(limit ? { windowTokens: limit, windowPending: false } : {}) };
  }
  // Its end also comes when a compaction failed: only a successful one compacted the conversation.
  if (type === 'session.compaction_complete' && data.success === true) {
    const from = callTokens(data.preCompactionTokens), window = callTokens(data.tokenLimit);
    const trigger = data.trigger;
    const automatic = trigger === 'manual' ? false
      : trigger === 'threshold' || trigger === 'context_limit_retry' || trigger === 'memory_pressure' || trigger === 'model_switch' ? true : undefined;
    return { usedTokens: callTokens(data.postCompactionTokens), compacted: true, ...(window ? {} : { windowPending: true }),
      ...(from === null ? {} : { compactedFrom: from }), compactionDetails: {
        // The target window can differ from the running model's window when switching models.
        ...(window ? { reportedWindowTokens: window } : {}), ...(automatic === undefined ? {} : { automatic }),
      } };
  }
  return null;
}

/** Model calls summed. The SDK's input count includes the cache's reads and writes, as Codex's does. */
function copilotCallCounters(value: unknown) {
  const usage = usageRecord(value);
  const counts = partialTokenCounters({ input: usage.inputTokens, cacheRead: usage.cacheReadTokens,
    cacheWrite: usage.cacheWriteTokens, output: usage.outputTokens });
  const { input, cacheRead, cacheWrite } = counts;
  return partialTokenCounters({ ...counts, input: input !== null && cacheRead !== null && cacheWrite !== null
    ? input - cacheRead - cacheWrite : null });
}
export function copilotUsage(calls: readonly unknown[]): AgentUsage | null {
  if (!calls.length) return null;
  const counts = calls.map(copilotCallCounters);
  const sum = (key: keyof AgentUsage['counters']) =>
    counts.reduce<number | null>((total, call) => total === null || call[key] === null ? null : total + call[key], 0);
  return measuredUsage('run', { input: sum('input'), cacheRead: sum('cacheRead'),
    cacheWrite: sum('cacheWrite'), output: sum('output') });
}

/** The monthly allowance a limit applies to: premium requests when the plan has them, otherwise chat. Completions are the editor's. */
export function copilotLimitWindows(value: unknown, resetsAt: unknown): LimitWindow[] {
  const snapshots = usageRecord(usageRecord(value).quotaSnapshots);
  const limited = ['premium_interactions', 'chat'].map(key => usageRecord(snapshots[key]))
    .find(quota => quota.isUnlimitedEntitlement === false && typeof quota.entitlementRequests === 'number' && quota.entitlementRequests > 0);
  if (!limited || typeof limited.remainingPercentage !== 'number') return [];
  const read = limitWindow({ kind: 'monthly', usedPercent: 100 - limited.remainingPercentage, resetsAt });
  return read ? [read] : [];
}

/** The account's next quota reset from the auth answer, which also carries its token: only this field is read. */
export function copilotQuotaReset(value: unknown): unknown {
  return usageRecord(usageRecord(usageRecord(value).authInfo).copilotUser).quota_reset_date_utc;
}

/** No conversation/session is created by these model-free checks. Exit 2 means uncheckable. */
export async function inspectCopilot(version = false): Promise<void> {
  const client = new CopilotClient({ workingDirectory: process.cwd() });
  try {
    await client.start();
    if (version) process.stdout.write(`${(await client.getStatus()).version}\n`);
    else process.exitCode = (await client.getAuthStatus()).isAuthenticated ? 0 : 1;
  } catch (error) {
    process.stderr.write(`Copilot status unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  } finally {
    try { await client.stop(); }
    catch { process.exitCode = 2; }
  }
}

/** The account's quota and its GitHub login, read without a session. */
export async function copilotLimits(): Promise<LimitsReport> {
  const client = new CopilotClient({ workingDirectory: process.cwd() });
  try {
    await client.start();
    // Who is signed in is beside the limits: its failure leaves the account unnamed, not the limits unread. The quota
    // snapshots' resetDate is the moment GitHub made the answer; the account's own next reset comes from the auth
    // answer, and its failure leaves only the reset unread.
    const [quota, auth, resetsAt] = await Promise.all([
      client.rpc.account.getQuota({}),
      client.getAuthStatus().catch(() => null),
      client.rpc.account.getCurrentAuth().then(copilotQuotaReset).catch(() => null),
    ]);
    return { windows: copilotLimitWindows(quota, resetsAt), account: auth?.login || null };
  } finally { await client.stop().catch(() => {}); }
}

/** Optional module inspection: the entry point dispatches without knowing agent-specific flags. */
export async function inspectCopilotArgs(args: string[]): Promise<boolean> {
  if (args.length !== 1 || !['--auth-status', '--version'].includes(args[0]!)) return false;
  await inspectCopilot(args[0] === '--version');
  return true;
}
