import type { RunUsageEvidence } from '@alpacawork/contract/usage-observations';
import type { AgentUsage } from '@alpacawork/contract/agent-bridge';
import type { LimitsReport } from '@alpacawork/contract/agent-limits';
import type { ContextUpdate } from '@alpacawork/contract/agent-context';
import type { AgentExit, ReaderResult } from '../../runs/readers/result.js';
import type { RunFailure } from '@alpacawork/contract/run-failure';
import type { ActivityEvent } from '../../runs/activity-events.js';
import type { CatalogInput } from '../../coordinator/skill-catalog/context.js';
import type { CompactionLaunch, CompactionOutcome } from '@alpacawork/contract/run-protocol';
import type { ResumeIdentity, TimedLimit } from '@alpacawork/contract';

/** `compaction`: the ID of the compaction the launch asked for before its initial input (runs/compactions). */
export type AdapterInvocation = { mode: 'start' | 'resume'; session: string | null; compaction: string | null; argv?: readonly string[] };
/** Translation only. Input identity, attempt uniqueness and retry policy stay in runs/input. */
export type InputProtocol = {
  /** The lines that give the agent one instruction; with `compaction`, the agent compacts its conversation first. */
  encode(id: string, text: string, compaction: CompactionLaunch | null, resumeIdentity?: ResumeIdentity): unknown[];
  receipt(value: unknown, session: string | null): { id: string; outcome: 'taken' | 'not_sent' | 'uncertain' } | null;
  turnEnded(value: unknown, session: string | null): boolean;
};
/**
 * `compaction`: what the agent said of the compaction its invocation asked for; null when it said nothing.
 * `toolsSettled`: every tool call the agent started also ended; absent when its tool calls are not followed.
 * `toolsUsed`: whether the agent invoked any tool call during this Run; absent when its tool calls are not followed.
 * `turnCompleted`: some turn of this Run finished its work, so its request must not go to another AI.
 */
export type AdapterObservation = { outcome: ReaderResult; session: string | null; usage: AgentUsage | null; failure?: RunFailure;
  /** A failure the Run itself reported, whatever its conversation: read when no conversation owns a failure. */
  runFailure?: RunFailure;
  toolsSettled?: boolean; toolsUsed?: boolean; turnCompleted?: boolean; usageEvidence?: RunUsageEvidence; compaction: CompactionOutcome | null;
  timedLimit?: TimedLimit; identity?: ResumeIdentity; answered?: boolean };
export type SkillCatalogContext = Pick<CatalogInput, 'env' | 'session'> & { kind: 'claude' | 'codex' };
/**
 * How an agent reports its account's plan limits and who it is signed in as, without a conversation or a model call: the
 * arguments after the agent's launch prefix, what to write to its stdin, and the translation of what it prints (null when
 * it gave no answer; the limits monitor checks every answer against the contract). An adapter without one reports none.
 */
export type LimitsProbe = { args: readonly string[]; input: string | null; read(stdout: string): LimitsReport | null };
/**
 * A cumulative model update can revise a previous count for the same call. Bridges send new calls.
 * `followsTools`: this agent says a call's count only after the tools that call asked for have run.
 * `startedSecond`/`endedSecond`: the call's own span when the agent said it; without a span the ledger infers the start
 * and takes the read second as the end.
 */
export type ModelOutputEvent =
  | { kind: 'turn_started' }
  | { kind: 'turn_ended' }
  | { kind: 'call'; tokens: number; id?: string; startedSecond?: number; endedSecond?: number; followsTools?: boolean };
export type AgentAdapter = {
  input: InputProtocol;
  /** Whether the provider can receive another instruction while its current turn is working. */
  acceptsLiveInput: boolean;
  read(invocation: AdapterInvocation, folder: string, exit: AgentExit, usage?: { cwd: string; startedAt: string }): AdapterObservation;
  earlySession(invocation: Pick<AdapterInvocation, 'mode' | 'session'>, folder: string): string | null;
  /** Verify what the provider opened, before its initial instruction has been sent. */
  readyToResume?(folder: string, session: string, probeId: string): ResumeIdentity | null;
  /** Read-only protocol messages, or null when these arguments do not select an exact conversation. */
  resumeProbe?(argv: readonly string[], session: string, probeId: string): string | null;
  activity(value: unknown, received: string): ActivityEvent[];
  modelOutputReader(): (value: unknown, observedSecond: number) => ModelOutputEvent | null;
  /** Optional fast skips for ordinary readers and for the live reader that also needs model events. */
  skipOutputLine?(line: Buffer): boolean;
  skipActivityLine?(line: Buffer): boolean;
  /** Reads a Run's main conversation fill from its output rows. */
  contextReader(): (value: unknown) => ContextUpdate | null;
  skillCatalogContext(input: Pick<CatalogInput, 'argv' | 'env' | 'session'>): SkillCatalogContext;
  limits: LimitsProbe | null;
};
