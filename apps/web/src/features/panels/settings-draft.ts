import { detailWriteBasis, type WriteBasis } from "@/data/connection";
import type { QueryClient } from "@tanstack/react-query";
import { stringify } from "yaml";
import { z } from "zod";
import { DEFAULT_FIELDS, MAX_PROJECT_ALIAS_LENGTH, PROJECT_POLICY, PROJECT_SUMMARY, hardLimit, projectColorSchema, titleSchema,
  type ModelRuleEdit, type ServerSettings, type ValuesPatch } from "@alpacawork/contract";
import { automationApprovalSettingInputSchema } from "@alpacawork/contract/automation-program";
import { readServerAgents, serverAgentDraftSchema, stackKind, STACK_FIELDS } from './server-agent-draft';
import { readStack, syncAiStacks, writeStack } from './ai-stack-draft';
import { taskWriteResultSchema, type ControlTaskHeadDTO } from "@alpacawork/contract/control";
import { writeTask } from "@/data/task-write";
import { markRead } from "@/state/read-store";

/** Setup also edits the initial model orders. */
export type ServerDraft = z.infer<typeof serverAgentDraftSchema>;

export function serverConfigDraft(settings: ServerSettings) {
  return { limits: { ...settings.limits }, agents: readServerAgents(settings.agentsText, settings.modelLists) };
}

export function serverDraft(settings: ServerSettings, previous?: ServerDraft): ServerDraft {
  const { limits, agents } = serverConfigDraft(settings);
  const stacks = {
    aiStack: readStack(settings.aiStack, previous?.aiStack),
    coordinatorAiStack: readStack(settings.coordinatorAiStack, previous?.coordinatorAiStack),
  };
  const fixed = { tasks: settings.aiStack.includes('stop'), coordinator: settings.coordinatorAiStack.includes('stop') };
  return { limits, agents, fixed,
    ...(agents.ok ? syncAiStacks(stacks, agents.value.agents, fixed) : stacks) };
}
export const configYaml = ({ limits }: Pick<ServerDraft, 'limits'>) => stringify({ limits }, { lineWidth: 0 });

export function rootChanges(loaded: ServerSettings, draft: ServerDraft, before = serverDraft(loaded)): ModelRuleEdit[] {
  if (!draft.agents.ok) return [];
  const agents = draft.agents.value.agents;
  const priorAgents = before.agents.ok ? before.agents.value.agents : [];
  return STACK_FIELDS.flatMap(field => {
    const kind = stackKind(field), prefix = writeStack(draft[field], agents, draft.fixed[kind]);
    if (JSON.stringify(prefix) === JSON.stringify(writeStack(before[field], priorAgents, before.fixed[kind]))) return [];
    const stamp = loaded.modelRoots[kind];
    return [{
      key: { kind: 'order', project: null, coordinator: kind === 'coordinator', work: null, target: null },
      expectedVersion: stamp.latestVersion, expectedActiveVersion: stamp.activeVersion, prefix,
    }];
  });
}
/** The most a project's summary may hold: what the server takes for its field (about 30% over the size aimed for). */
export const PROJECT_SUMMARY_LIMIT = hardLimit(DEFAULT_FIELDS.find(({ id }) => id === PROJECT_SUMMARY)!.maxChars!);
/** The project's own values the settings edit, by the draft key holding each as typed ("" for none). */
const PROJECT_VALUES = { summary: PROJECT_SUMMARY, policy: PROJECT_POLICY } as const;
type ProjectValueKey = keyof typeof PROJECT_VALUES;
const projectValueKeys = Object.keys(PROJECT_VALUES) as ProjectValueKey[];
/** Counted as the server counts the field's length, so the form refuses what a save would be refused for. */
const summarySchema = z.string().superRefine((value, context) => {
  if (value.length > PROJECT_SUMMARY_LIMIT)
    context.addIssue({ code: "custom", message: `At most ${PROJECT_SUMMARY_LIMIT} characters`, params: { kind: "too_long", maximum: PROJECT_SUMMARY_LIMIT } });
});
const aliasSchema = z.string().superRefine((value, context) => {
  if (value.trim().length > MAX_PROJECT_ALIAS_LENGTH)
    context.addIssue({ code: "custom", message: `At most ${MAX_PROJECT_ALIAS_LENGTH} characters`, params: { kind: "too_long", maximum: MAX_PROJECT_ALIAS_LENGTH } });
});
/**
 * A project's settings as one draft: its Task's title, optional short alias and colour, its code location on this PC, the fields its Tasks
 * use in order (`ownFields` false: inherited from above, as `fields` shows them) and its own values (summary, policy) as typed.
 */
export const projectDraftSchema = z.object({ title: titleSchema, alias: aliasSchema, color: projectColorSchema, cwd: z.string(),
  fields: z.array(z.string()), ownFields: z.boolean(), summary: summarySchema, policy: z.string(),
  editApproval: automationApprovalSettingInputSchema });
export type ProjectDraft = z.infer<typeof projectDraftSchema>;
/** The project's own values as a draft holds them, from the values its Task was read with. */
export function draftValues(values: Readonly<Record<string, unknown>>): Pick<ProjectDraft, ProjectValueKey> {
  return Object.fromEntries(projectValueKeys.map((key) => {
    const value = values[PROJECT_VALUES[key]];
    return [key, typeof value === "string" ? value : ""];
  })) as Pick<ProjectDraft, ProjectValueKey>;
}
/**
 * What a project's settings change on its Task, against the hash they were read with: its title, colour and own values
 * (null clearing one); in this PC's config.yaml, its code location (`null` inherits it).
 */
export type ProjectUpdate = { task: string; title?: string; alias?: string | null; color?: string; values?: ValuesPatch; cwd?: string | null; reason?: string; expectedTaskHash: string };
/** A policy that only differs by surrounding whitespace clears or keeps the same stored value. */
const policyValue = (policy?: string) => (policy?.trim() ? policy : "");
/** Whether a draft changes the project's policy, which can carry a change reason. */
export const projectPolicyChanged = (was: ProjectDraft | null | undefined, sent: Pick<ProjectDraft, "policy">) =>
  was !== null && was !== undefined && policyValue(sent.policy) !== policyValue(was.policy);
/** What a save writes on the Task: each key only when it changed; a value or alias emptied is cleared. */
export function projectChange(was: ProjectDraft, sent: ProjectDraft, reason = ""): Pick<ProjectUpdate, "title" | "alias" | "color" | "values" | "reason"> {
  const values: ValuesPatch = Object.fromEntries(projectValueKeys.filter((key) => key === "policy"
    ? projectPolicyChanged(was, sent) : sent[key] !== was[key])
    .map((key) => [PROJECT_VALUES[key], sent[key].trim() ? sent[key] : null]));
  return { ...sent.title === was.title ? {} : { title: sent.title },
    ...sent.alias === was.alias ? {} : { alias: sent.alias || null },
    ...sent.color === was.color ? {} : { color: sent.color },
    ...Object.keys(values).length ? { values } : {},
    ...("project_policy" in values ? { reason: reason.trim() } : {}) };
}
/** Whether a save changes the project's own fields: their order or membership, or whether it inherits them. */
export const schemaChanged = (was: ProjectDraft, sent: ProjectDraft) =>
  was.ownFields !== sent.ownFields || sent.ownFields && JSON.stringify(was.fields) !== JSON.stringify(sent.fields);
/** The draft once a save sent again is answered: what that save carried, the rest as it was. */
export function draftAfterResend(draft: ProjectDraft, { title, alias, color, values, cwd }: ProjectUpdate): ProjectDraft {
  const sentValues = projectValueKeys.filter((key) => values && PROJECT_VALUES[key] in values)
    .map((key) => [key, draftValues(values!)[key]]);
  return { ...draft, ...title === undefined ? {} : { title }, ...alias === undefined ? {} : { alias: alias ?? "" }, ...color === undefined ? {} : { color },
    ...Object.fromEntries(sentValues),
    ...cwd === undefined ? {} : { cwd: cwd ?? "" } };
}
/** Saves `input` on the project's Task and answers the Task as written, so the next save expects its new hash. */
export async function saveProject(client: QueryClient, input: ProjectUpdate, opId: string, basis?: WriteBasis): Promise<ControlTaskHeadDTO> {
  const { task, local } = await writeTask(client, "task/update", input, taskWriteResultSchema, opId, basis ?? detailWriteBasis(input.task, input.expectedTaskHash));
  // The writer has seen what they wrote; their own save is not news to them.
  if (local === 'applied') markRead(task.id);
  return task;
}


