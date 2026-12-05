/** The durable part of a Run's screen representation, shared by History and the live view. */
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { runUsageSource, type RequestModelChoice } from '@alpacawork/contract';
import { compareRunIds, type ReadRunRecord } from '@alpacawork/contract/run';
import type { ControlRunDTO } from '@alpacawork/contract/control';

import type { StoredRequest } from '@alpacawork/runs';
import { matchesSelectedModel } from '../models/ladder.js';

/** A continuation uses the choice of the conversation it resumes. A new request clears any previous choice. */
export function runModelChoices(runs: readonly ReadRunRecord[], requests: readonly StoredRequest[]) {
  const choices = new Map<string, RequestModelChoice>();
  if (!requests.some(request => request.modelChoice)) return choices;
  const byRequest = new Map(requests.map(request => [request.id, request]));
  const byRun = new Map(runs.map(run => [run.id, run]));
  const conversation = new Map<string, RequestModelChoice>();
  for (const run of [...runs].sort(compareRunIds)) {
    const request = byRequest.get(run.requestId);
    if (!request || request.deliveryState === 'aborted') continue;
    const previousId = run.resumes ?? request.headRunId;
    const previous = previousId === null ? undefined : byRun.get(previousId);
    const choice = request.mode === 'new' ? request.modelChoice :
      previous?.placementId === run.placementId ? conversation.get(previous.id) : undefined;
    if (!choice) continue;
    conversation.set(run.id, choice);
    const { values, adapter } = run.launch;
    const { model, effort } = choice.selection;
    if ((values.effort ?? null) === effort && matchesSelectedModel(model, adapter, values.model ?? null))
      choices.set(run.id, choice);
  }
  return choices;
}

export function recordedRun(run: ReadRunRecord, modelChoice?: RequestModelChoice): ControlRunDTO {
  return { id: run.id, taskId: run.task, placementId: run.placementId, requestId: run.requestId,
    ...(modelChoice ? { modelChoice } : {}),
    agent: run.agent, ...launchModelAndEffort(run.launch),
    caller: run.caller ? { ...run.caller } : null, resumes: run.resumes, continues: run.continues,
    session: run.session ? { ...run.session } : null, cwd: run.cwd, reason: run.reason, into: run.into,
    // History and timeline use the persisted execution facts, not the input affordance of an open Run.
    takesInput: false, launchValues: { ...run.launch.values }, activity: null,
    ...(run.availability ? { availability: { ...run.availability } } : {}),
    ...(run.supersededBy ? { supersededBy: run.supersededBy } : {}),
    ...(run.newConversation ? { newConversation: { ...run.newConversation } } : {}),
    ...(run.compactions?.length ? { compactions: run.compactions.map(compaction => ({ ...compaction })) } : {}),
    ...runUsageSource(run), createdAt: run.created_at };
}
