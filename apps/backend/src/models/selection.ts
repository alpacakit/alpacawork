import { MODEL_SELECTION, type ModelSelection, type RequestStage } from '@alpacawork/contract';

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

/** Only the uninterrupted passes at the current model, newest first, count towards another trial. */
export function consecutiveModelPasses(recent: StageEvidence['recent'], current: number) {
  if (current < 0) return 0;
  let passes = 0;
  for (const job of recent.slice(0, MODEL_SELECTION.passesBeforeTrial)) {
    if (job.rung !== current || job.verdict.score !== 1) break;
    passes++;
  }
  return passes;
}

function trialProgress(length: number, stage: RequestStage, current: number, evidence: StageEvidence) {
  if (stage === 'review') return { kind: 'review' as const };
  if (evidence.pendingTrial) return { kind: 'pending' as const };
  if (current < 0 || !length) return null;
  if (current + 1 >= length) return { kind: 'lightest' as const };
  return { kind: 'next' as const,
    remaining: MODEL_SELECTION.passesBeforeTrial - consecutiveModelPasses(evidence.recent, current) };
}

export function nextModelTrial<T>(rungs: readonly T[], stage: RequestStage, current: number,
  evidence: StageEvidence & { pendingModel: { model: string; effort: string | null } | null }) {
  const progress = trialProgress(rungs.length, stage, current, evidence);
  if (progress?.kind === 'pending') return evidence.pendingModel &&
    { ...progress, model: evidence.pendingModel, candidate: current < 0 ? null : rungs[current + 1] ?? null };
  if (progress?.kind === 'next') return { ...progress, candidate: rungs[current + 1]! };
  return progress;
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
  const progress = trialProgress(rungs.length, stage, current, evidence);
  const trial = progress?.kind === 'next' && progress.remaining === 0 && startable[current + 1] && unheld[current + 1];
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
