import type { DatabaseSync } from 'node:sqlite';
import type { RequestInput } from '@alpacawork/contract/control';
import type { Selection } from '@alpacawork/contract';
import type { RunRecord } from '@alpacawork/contract/run';
import type { StoredPlacement } from '@alpacawork/runs';
import { launchSnapshot, type AgentsSettings } from '../agents-settings.js';
import { appliedConversationValues } from '../runs/session-continuation.js';
import { ModelRules, modelPickInputs, placementModelInputs } from './model-rules.js';

/** Resolve the matrix at admission. A request's choice never changes the next request's starting row. */
export function requestAiPlan(db: DatabaseSync, config: AgentsSettings, placement: StoredPlacement,
  input: Pick<RequestInput, 'taskId' | 'review' | 'work' | 'item' | 'exclude' | 'policyCandidates' | 'aiStack' | 'selected'>, project: string, head: RunRecord | null, runs: readonly RunRecord[],
  options: { userNamed: boolean; automation: boolean; initial?: Selection }) {
  const rules = new ModelRules(db, config);
  const { saved, prefix } = placementModelInputs(db, placement.id);
  const role = placement.responsible ? 'owner' : input.review?.length ? 'review' : 'make';
  const key = rules.keyFor(input.taskId, project, role, input, saved);
  const standing = saved ? { prefix, profile: saved.profile, userNamed: saved.userNamed,
    input: { ...saved.input, policyCandidates: saved.project === project ? saved.input.policyCandidates : undefined } }
    : { provenance: 'unknown' as const, prefix };
  const initial = input.aiStack?.[0] && input.aiStack[0] !== 'stop' ? undefined : options.initial;
  const selected = initial && Object.keys(initial).length ? { ...initial, ...input.selected } : input.selected;
  const plan = rules.select({ project, key, input: modelPickInputs(input), prefix: input.aiStack, placement: standing,
    selected, requestSelected: input.selected, selectedNamed: input.selected ? options.userNamed : saved?.userNamed, userNamed: options.userNamed, automation: options.automation });
  const first = plan.rows[0]!;
  return {
    ...plan, agent: first.agent,
    snapshot(mode: 'new' | 'continue', path: string) {
      const previous = mode === 'continue' && head
        ? { ...head.launch, selectionBase: first.values, applied: appliedConversationValues(head, runs) }
        : undefined;
      return launchSnapshot(config, first.agent, mode === 'new' ? 'start' : 'resume', path, first.values, previous);
    },
  };
}

/** The stopped invocation is the sole candidate for a verified continuation. */
export function fixedRequestAiPlan(config: AgentsSettings, source: RunRecord, runs: readonly RunRecord[]) {
  const row = { agent: source.agent, values: source.launch.values };
  return {
    agent: row.agent, rows: [row], record: undefined,
    snapshot() {
      return launchSnapshot(config, row.agent, 'resume', source.launch.path, row.values,
        { ...source.launch, applied: appliedConversationValues(source, runs) });
    },
  };
}
