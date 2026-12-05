import type { ModelSelection, RequestStage } from '@alpacawork/contract';

export const MODEL_SELECTION = { window: 10, minimum: 3, passRate: 0.8, passesBeforeTrial: 9, lookbackDays: 30 } as const;

export type Verdict = { score: number; weight: number };
export type StageEvidence = {
  /** Most recent verdict first, within each rung. */
  verdicts: readonly (readonly Verdict[])[];
  /** Most recent judged jobs in this stage after the latest trial. */
  recent: readonly { rung: number; verdict: Verdict }[];
  pendingTrial: boolean;
};

export function passRate(verdicts: readonly Verdict[]): ModelSelection['evidence'] {
  const count = verdicts.reduce((sum, verdict) => sum + verdict.weight, 0);
  return { count, rate: count ? verdicts.reduce((sum, verdict) => sum + verdict.score * verdict.weight, 0) / count : null };
}

/** The evidence and availability have the same order as the choices, strongest first. */
export function chooseModelRung<T>(rungs: readonly T[], stage: RequestStage, evidence: StageEvidence,
  startable: readonly boolean[], unheld: readonly boolean[]) {
  const windows = rungs.map((_, index) => passRate(evidence.verdicts[index]?.slice(0, MODEL_SELECTION.window) ?? []));
  const review = stage === 'review';
  let current = 0;
  if (!review) {
    for (const { count, rate } of windows.slice(1)) {
      if (count < MODEL_SELECTION.minimum || (rate ?? 0) < MODEL_SELECTION.passRate) break;
      current++;
    }
  }
  const streak = evidence.recent.slice(0, MODEL_SELECTION.passesBeforeTrial);
  const trial = !review && !evidence.pendingTrial && current + 1 < rungs.length && startable[current + 1] &&
    unheld[current + 1] && streak.length === MODEL_SELECTION.passesBeforeTrial &&
    streak.every(job => job.rung === current && job.verdict.score === 1);
  const preferred = trial ? current + 1 : current;
  const order = [
    preferred,
    ...rungs.slice(0, preferred).map((_, index) => index).reverse(),
    ...rungs.slice(preferred + 1).map((_, index) => preferred + 1 + index),
  ];
  const usable = rungs.length ? order.filter(index => startable[index]) : [];
  const selected = usable.find(index => unheld[index]) ?? usable[0];
  const reason: ModelSelection['reason'] = selected === undefined ? 'no_ladder' :
    selected !== preferred ? 'unavailable' : review ? 'review' : trial ? 'trial' : current === 0 ? 'starting_point' : 'current';
  return {
    current: rungs[current] ?? null,
    windows,
    rows: selected === undefined ? [] : [rungs[selected]!, ...usable.filter(index => index !== selected).map(index => rungs[index]!)],
    reason,
    evidence: (selected === undefined ? null : windows[selected]) ?? passRate([]),
  };
}
