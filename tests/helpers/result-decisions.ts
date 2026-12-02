import type { ResultDecision, TakenReason, TaskLog } from '@alpacawork/raw';

export function judged(entry: TaskLog, taken: TakenReason, overrides: Partial<ResultDecision> = {}): TaskLog {
  const actor = entry.actor.kind === 'human' ? 'user' : entry.actor.kind === 'main' ? 'coordinator' : 'agent';
  const question = entry.questionId ?? entry.answers ?? null;
  return { ...entry, decisions: [{
    id: `decision:${entry.id}`, task: 'T1', source: entry.id, at: entry.at,
    origin: question ? 'answer' : entry.kind === 'review_approved' ? 'review' : 'request',
    actor, actorTask: null, actorPlacement: actor === 'agent' && entry.actor.kind === 'placement' ? entry.actor.placementId : null, actorRun: null, actorContext: null,
    subjectRequest: question ? null : taken.of, subjectRun: question ? taken.of : entry.kind === 'review_approved' ? entry.runId ?? null : null,
    subjectLog: null, question, followup: null, taken, ...overrides,
  }] };
}
