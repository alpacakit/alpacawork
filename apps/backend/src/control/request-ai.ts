import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { aiStackPrefixSchema, aiStackSchema, type AiRow, type Selection } from '@alpacawork/contract';
import type { RequestInput } from '@alpacawork/contract/control';
import type { RunRecord } from '@alpacawork/contract/run';
import type { StoredPlacement } from '@alpacawork/runs';
import { launchSnapshot, type AgentsSettings } from '../agents-settings.js';
import { aiRows, standingAiRows } from '../ai-stack.js';
import { appliedConversationValues } from '../runs/session-continuation.js';
import { givesLaunchValues } from './action-reasons.js';

export function placementAiFacts(db: DatabaseSync, id: string) {
  const stored = db.prepare('SELECT ai_prefix,ai_explicit FROM placements WHERE id=?').get(id);
  const prefix = typeof stored?.ai_prefix === 'string' ? aiStackPrefixSchema.parse(JSON.parse(stored.ai_prefix)) : undefined;
  // Only a recorded unnamed placement can opt in. Earlier placements have no profile-choice fact.
  return { prefix, unnamed: stored?.ai_explicit === 0 };
}

type Choices = Pick<RequestInput, 'aiStack' | 'mode' | 'selected'>;

export function permitsAutomaticAi(input: Choices, placement: ReturnType<typeof placementAiFacts>) {
  return placement.unnamed && !givesLaunchValues(input);
}

/** The current frozen rows are inherited across ordinary continuations of a server-selected conversation. */
function inheritsAutomaticOrder(db: DatabaseSync, requestId: string) {
  return db.prepare(`WITH RECURSIVE lineage(id, position, mode, head, explicit, model) AS (
    SELECT id,rowid,mode,head_run_id,ai_explicit OR ai_prefix IS NOT NULL,json_extract(model_selection,'$.model')
      FROM requests WHERE id=?
    UNION ALL
    SELECT q.id,q.rowid,q.mode,q.head_run_id,q.ai_explicit OR q.ai_prefix IS NOT NULL,json_extract(q.model_selection,'$.model')
      FROM lineage l JOIN runs r ON r.id=CAST(substr(l.head,2) AS INTEGER) JOIN requests q ON q.id=r.request_id
      WHERE l.mode='continue' AND NOT l.explicit AND q.rowid<l.position
  ) SELECT 1 FROM lineage WHERE model IS NOT NULL LIMIT 1`).get(requestId) !== undefined;
}

/** The starting AI, its values and the remaining fallback order are resolved together for each Task Request. */
export function requestAiPlan(db: DatabaseSync, config: AgentsSettings, placement: StoredPlacement,
  facts: ReturnType<typeof placementAiFacts>, input: Choices, head: RunRecord | null, runs: readonly RunRecord[],
  chosen?: readonly AiRow[]) {
  const placementPrefix = facts.prefix;
  const headRequest = head ? db.prepare('SELECT ai_explicit,ai_prefix,ai_stack FROM requests WHERE id=?').get(head.requestId) : undefined;
  const inherited = !chosen && head && input.mode !== 'new' && !givesLaunchValues(input) &&
    typeof headRequest?.ai_stack === 'string' && inheritsAutomaticOrder(db, head.requestId)
    ? aiStackSchema.parse(JSON.parse(headRequest.ai_stack)) : undefined;
  const rows = chosen ?? inherited ?? aiRows(config, input.aiStack, placementPrefix);
  const requestedRow = chosen?.[0] ?? (input.aiStack?.[0] && input.aiStack[0] !== 'stop' ? rows[0] : undefined);
  // A request's stop cuts off the fallback order. The standing rows still govern which launch values carry forward.
  const standing = !input.aiStack ? rows : requestedRow ? [] : standingAiRows(config, placementPrefix);
  const placedRow = !requestedRow && placementPrefix?.[0] && placementPrefix[0] !== 'stop' &&
    standing[0]?.agent === placement.profileKey ? standing[0] : undefined;
  const matchesHead = (row: AiRow) => !!head && row.agent === head.agent && isDeepStrictEqual(row.values, head.launch.values);
  const standingPosition = standing.findIndex(matchesHead);
  const requestScopedHead = !inherited && !!head && standingPosition < 0 &&
    (typeof headRequest?.ai_prefix === 'string' || head.attempt !== undefined ||
      headRequest?.ai_explicit === 1 && config.aiStack !== undefined);
  const carriesFallback = standingPosition >= 0 && runs.some(run => run.attempt !== undefined &&
    matchesHead({ agent: run.agent, values: run.launch.values }) && (run.id === head?.id || run.started_at !== null));
  const standingAgent = placedRow?.agent ?? placement.profileKey;
  // Compare against the AI a continuation would use, even when the sender explicitly asks to start fresh.
  const continuationAgent = requestedRow?.agent ?? (requestScopedHead ? standingAgent : head?.agent ?? standingAgent);
  const agent = input.mode === 'new' && !carriesFallback ? requestedRow?.agent ?? standingAgent : continuationAgent;
  const standingValues = (placedRow?.agent === agent ? placedRow.values : undefined) ??
    config.aiStack?.find(row => row.agent === agent)?.values;

  return {
    agent, continuationAgent, inherited: inherited !== undefined,
    returnsToConfiguredValues: requestScopedHead && !requestedRow,
    following: inherited ? rows.slice(Math.max(0, standingPosition)) :
      carriesFallback && !input.aiStack && !chosen ? rows.slice(standingPosition + 1) : rows,
    snapshot(mode: 'new' | 'continue', path: string, initialValues: () => Selection | undefined) {
      if (mode === 'continue') {
        const selectionBase = requestedRow?.values ?? (requestScopedHead ? standingValues ?? {} : undefined);
        const previous = head ? { ...head.launch, selectionBase, applied: appliedConversationValues(head, runs) } : undefined;
        return launchSnapshot(config, agent, 'resume', path, input.selected, previous);
      }
      const values = requestedRow?.values ?? (carriesFallback ? head?.launch.values : standingValues);
      return launchSnapshot(config, agent, 'start', path, input.selected,
        { values: { ...values, ...(requestedRow ? undefined : initialValues()) } });
    },
  };
}
