/** Pure translations of the published records. No database or filesystem reads belong here. */
import type { ConversationChange } from '@alpacawork/contract/run';
import type { ControlRequestDTO } from '@alpacawork/contract/control';
import type { RecordsReader } from './projection-contract.js';

export { recordedRun } from '../runs/run-view.js';

export function recordedRequests(records: RecordsReader, task: string, requests = records.bundle(task)?.requests ?? []): ControlRequestDTO[] {
  const bodies = records.requestBodies(requests.map(saved => saved.id));
  return requests.map(saved => {
    const runId = saved.runId ?? records.runByRequest(saved.id);
    const run = runId ? records.run(runId) : undefined;
    return { id: saved.id, taskId: saved.taskId, placementId: saved.placementId, runId: saved.runId,
      recipientRole: run?.task === saved.taskId && run.placementId === saved.placementId ? run.role : null,
      aboutRunId: saved.aboutRunId, purpose: saved.purpose, author: saved.author, mode: saved.mode,
      body: bodies.get(saved.id)!, submittedAt: saved.submittedAt, deliveryState: saved.deliveryState,
      ...(saved.lentTaskId ? { lentTaskId: saved.lentTaskId } : {}),
      ...(saved.loanEndedAt ? { loanEndedAt: saved.loanEndedAt } : {}) };
  });
}

/** A handoff names the report as a person reads it, when its title is still available. */
export function nameConversationReports(changes: readonly ConversationChange[], titleOf: (id: string) => string | null | undefined): ConversationChange[] {
  return changes.map(change => {
    if (change.change !== 'new' || change.report === undefined) return change;
    const { report, ...rest } = change, title = titleOf(report);
    return title ? { ...rest, report: title } : rest;
  });
}
