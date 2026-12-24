import { closeSync, constants, fstatSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { RUN_FILES } from '@alpacawork/contract/run';
import { hasCode, platform } from '@alpacawork/core';
import type { AgentAdapter } from '../agents/adapters/types.js';
import { RunFileRejected } from './files.js';
import { JsonlReader, STEP_LINE_LIMIT } from './readers/jsonl.js';
import { RunStepIndex } from './run-steps.js';
import { noOutputs, noProduced, stepTotals, type ObservedStep } from './step-evidence.js';
import { runGitObservations, type RunGitObservation } from './git-evidence.js';

export const RUN_STEP_EVIDENCE_BYTES = 128 * 1024 * 1024;

/** Read a regular Run file without following links, as the Run's bounded output reads do. */
function ordinaryRunFile<T>(path: string, readFile: (fd: number, size: number, stat: Stats) => T): T {
  const fd = platform.files.openNoFollow(path, constants.O_RDONLY);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new RunFileRejected('Expected a regular Run file');
    return readFile(fd, stat.size, stat);
  } finally { closeSync(fd); }
}

export type RunStepEvidenceReading = {
  state: 'complete' | 'partial' | 'unsupported';
  observations: ObservedStep[];
  totals: ReturnType<typeof stepTotals>;
  /** Step journal end times by the step index's number (n). */
  stepTimes: Map<number, string>;
  journalFailure?: { cause: unknown };
};

/**
 * Read one Run's bounded step evidence through the same stdout rows, step index, totals and journal times that
 * analysis uses. `onRow` may observe the same rows for another reader (for example a tally parser).
 */
export function readRunStepEvidence(folder: string, adapter: AgentAdapter | undefined, cwd: string,
  options: { onRow?: (value: unknown, line: number) => void; maxBytes?: number } = {}): RunStepEvidenceReading {
  const maxBytes = options.maxBytes ?? RUN_STEP_EVIDENCE_BYTES;
  const steps = adapter ? new RunStepIndex(folder, adapter, cwd, false) : undefined;
  let state: RunStepEvidenceReading['state'] = 'unsupported';
  try {
    state = ordinaryRunFile(join(folder, RUN_FILES.stdout), (fd, size) => {
      if (!size) return 'unsupported';
      const lines = new JsonlReader(() => steps?.unreadable(), STEP_LINE_LIMIT, adapter?.skipOutputLine);
      const observe = (value: unknown, line: number) => { options.onRow?.(value, line); steps?.observeRow(value, line); };
      lines.readFd(fd, observe, Math.min(size, maxBytes));
      if (size <= maxBytes) lines.finish(observe);
      return size > maxBytes || lines.rejection ? 'partial' : 'complete';
    });
  } catch (error) {
    if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ELOOP')) throw error;
  }
  let journalFailure: RunStepEvidenceReading['journalFailure'];
  try { steps?.readJournalTimes(); } catch (cause) { journalFailure = { cause }; }
  const observations = steps ? [...steps.observations()] : [];
  const totals = steps ? stepTotals(observations) : { outputs: noOutputs(), produced: noProduced(), truncated: false };
  const stepTimes = new Map<number, string>();
  for (const { entry } of observations) if (entry.endedAt) stepTimes.set(entry.n, entry.endedAt);
  return { state, observations, totals, stepTimes, journalFailure };
}

/** Successful Git occurrences in one Run's completed steps, with journal times when kept. */
export function observedRunGit(folder: string, adapter: AgentAdapter, cwd: string): {
  state: RunStepEvidenceReading['state']; observations: RunGitObservation[];
} {
  // The analysis byte budget is not a boundary on what Git history observes.
  const read = readRunStepEvidence(folder, adapter, cwd, { maxBytes: Infinity });
  if (read.journalFailure) throw new Error('Reading Git observation times failed', read.journalFailure);
  return { state: read.state, observations: runGitObservations(read.totals.produced, step => read.stepTimes.get(step) ?? null) };
}
