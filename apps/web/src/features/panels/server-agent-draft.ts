import type { AgentModelLists } from '@alpacawork/contract';
import { z } from 'zod';
import { checkAgentsText, serverFormSchema } from '@alpacawork/contract/config-yaml';
import { readAgentsDraft, validateAgentsDraft, writeAgentsDraft, type AgentsDraft, type DraftResult } from './agent-settings-draft';
import { catalogForAgent, snapshotModels } from './agent-model-draft';
import { stackIssues, type StackRowDraft } from './ai-stack-draft';

/** The draft's two stacks, by the list each edits (AiStack's `kind`). */
export const STACK_FIELDS = ['aiStack', 'coordinatorAiStack'] as const;
export type StackField = typeof STACK_FIELDS[number];
export const stackKind = (field: StackField) => field === 'aiStack' ? 'tasks' as const : 'coordinator' as const;

const configFields = z.object({
  limits: serverFormSchema.shape.limits,
  agents: z.custom<DraftResult<AgentsDraft>>(),
});
export const serverConfigSchema = configFields.superRefine((draft, context) => {
  const issues = draft.agents.ok ? validateAgentsDraft(draft.agents.value) : draft.agents.issues;
  if (issues.length) context.addIssue({ code: 'custom', path: ['agents'], message: 'Invalid agent settings' });
});

/** Setup edits both the profiles and initial model orders. */
export const serverAgentDraftSchema = serverConfigSchema.safeExtend({
  aiStack: z.custom<StackRowDraft[]>(),
  coordinatorAiStack: z.custom<StackRowDraft[]>(),
  fixed: z.object({ tasks: z.boolean(), coordinator: z.boolean() }),
}).superRefine((draft, context) => {
  for (const stack of STACK_FIELDS)
    if (draft.agents.ok && stackIssues(draft[stack], draft.agents.value.agents).length)
      context.addIssue({ code: 'custom', path: [stack], message: 'Invalid AI stack' });
});
export function readServerAgents(source: string, modelLists?: AgentModelLists): DraftResult<AgentsDraft> {
  // The API owns the YAML envelope and syntax rules; contextual field errors remain editable below.
  const boundary = checkAgentsText(source).issues.filter(issue => issue.kind === 'yaml' || !issue.path);
  if (boundary.length) return { ok: false, issues: boundary.map(issue => ({ field: 'yaml', message: issue.message })) };
  return readAgentsDraft(source, 'agents', modelLists);
}
export function serverAgentsYaml(draft: Pick<z.infer<typeof serverAgentDraftSchema>, 'agents'>,
  modelLists?: AgentModelLists): DraftResult<string> {
  if (!draft.agents.ok) return draft.agents;
  const { value } = draft.agents;
  if (!modelLists) return writeAgentsDraft(value);
  const agents = value.agents.map(agent => {
    const catalog = catalogForAgent({ ...agent, modelLists });
    return catalog ? { ...agent, models: snapshotModels(agent, catalog.list) } : agent;
  });
  return writeAgentsDraft({ ...value, agents });
}
