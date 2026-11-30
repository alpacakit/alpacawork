import { isRequestLog, type TaskLog } from '@alpacawork/raw';
import type { TakenReason } from '@alpacawork/raw/reasons';
import { adoptedReview, reviewAdoptions } from './action-reasons.js';

type Decision = { taken: TakenReason; entry: TaskLog; task: string };
type Request = { authorTask?: string | null; resultRun?: string | null };

type DecisionEntry = { entry: TaskLog; taken: TakenReason; approvedRun?: string; instruction?: true };
const byLog = new WeakMap<readonly TaskLog[], readonly DecisionEntry[]>();
function entriesOf(log: readonly TaskLog[]): readonly DecisionEntry[] {
  let held = byLog.get(log);
  if (!held) {
    const approvals = reviewAdoptions(log), entries: DecisionEntry[] = [];
    for (const entry of log) {
      const taken = entry.reason?.taken, approvedRun = approvals.get(entry.id)?.run;
      if (taken) entries.push({ entry, taken, ...(isRequestLog(entry.kind) ? { instruction: true } : {}) });
      if (approvedRun) entries.push({ entry, approvedRun, taken: adoptedReview(null) });
    }
    held = entries;
    byLog.set(log, held);
  }
  return held;
}

/** A decision can name either the returned Run or the request that brought back its result. */
export function recordedVerdicts(tasks: Iterable<{ id: string; log: readonly TaskLog[] }>, requestOf: (id: string) => Request | undefined) {
  const decisions = new Map<string, Decision>();
  const approvals = new Map<string, Decision>();
  const latest = new Map<string | null, number>();
  const mark = (seat: string | null, at: string) => latest.set(seat, Math.max(latest.get(seat) ?? 0, Date.parse(at)));
  for (const { id: task, log } of tasks) for (const { entry, taken, approvedRun, instruction } of entriesOf(log)) {
    if (approvedRun) {
      approvals.set(approvedRun, { taken, entry, task });
      mark(null, entry.at);
    } else {
      const judged = taken.of !== null ? requestOf(taken.of) : undefined;
      if (taken.of !== null) decisions.set(judged?.resultRun ?? taken.of, { taken, entry, task });
      mark(((instruction ? requestOf(entry.id) : undefined) ?? judged)?.authorTask ?? null, entry.at);
    }
  }
  return {
    latest,
    of(run: { id: string; request: string; supersededBy?: string | null }): Decision | undefined {
      if (run.supersededBy) return undefined;
      return approvals.get(run.id) ?? decisions.get(run.id) ??
        (requestOf(run.request)?.resultRun ? undefined : decisions.get(run.request));
    },
  };
}
