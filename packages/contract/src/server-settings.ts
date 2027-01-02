import { resolvedModelPricingSchema } from './model-pricing.js';
import { agentModelListsSchema } from './agent-model-list.js';
import { selectionOfferSchema } from './agent-selection.js';
import { deepFreeze } from '@alpacawork/core/freeze';
import { modelContextSchema } from './agent-context.js';
import { modelOrderPrefixSchema } from './ai-stack.js';
import { modelRuleStampSchema } from './model-rules.js';
import { agentSettingShapeSchema, agentSettingsSchema, paramsSchema } from './agent-settings.js';
import { AGENT_ADAPTERS, BUILTIN_ADAPTER_IDS, builtinAdapterIdSchema, defaultParamKeys, optionsBase, type BuiltinAdapterId } from './agent-adapters.js';
import { problemErrorSchema } from './problem.js';
/**
 * config.yaml as the screen edits it, and the one set of rules that keeps it working: the screen
 * checks a draft with them before saving, and the backend checks every read and write with them.
 */
import { z } from 'zod';
import { digestSchema } from './fields.js';

/** Coordinator limits apply only to screen Runs: the whole turn in minutes, each command in seconds. */
export const DEFAULT_LIMITS = deepFreeze({
  parallel: 8, depth: 8, children_per_run: 200, attachment_mib: 50,
  coordinator_run_minutes: 30, coordinator_command_seconds: 10,
  context_compaction_tokens: 300_000, context_compaction_percent: 50,
  context_compaction_floor_tokens: 200_000, context_compaction_floor_percent: 80,
  coordinator_attachment_days: 30,
});
export const LIMIT_KEYS = Object.keys(DEFAULT_LIMITS) as (keyof typeof DEFAULT_LIMITS)[];
export const LIMIT_MINIMUM = deepFreeze({
  parallel: 1, depth: 1, children_per_run: 1, attachment_mib: 1,
  coordinator_run_minutes: 1, coordinator_command_seconds: 1,
  context_compaction_tokens: 0, context_compaction_percent: 0,
  context_compaction_floor_tokens: 0, context_compaction_floor_percent: 0,
  coordinator_attachment_days: 0,
}) satisfies Record<keyof typeof DEFAULT_LIMITS, number>;
/**
 * The backend holds a whole file in memory while it receives, compares and serves it, and the framed
 * HTML view decodes it to one string (V8 stops near 512 MiB). The receiver's request deadline is set
 * for the default on a slow link; a larger limit needs a faster one.
 */
export const LIMIT_MAXIMUM = deepFreeze({
  attachment_mib: 500, context_compaction_percent: 100, context_compaction_floor_percent: 100,
}) satisfies Partial<Record<keyof typeof DEFAULT_LIMITS, number>>;
const limit = (key: keyof typeof DEFAULT_LIMITS) => z.number().int().min(LIMIT_MINIMUM[key]).max((LIMIT_MAXIMUM as Partial<Record<keyof typeof DEFAULT_LIMITS, number>>)[key] ?? Number.MAX_SAFE_INTEGER);
/** One attached, written or shown file at most this many bytes. */
export const attachmentBytes = (limits: Pick<Limits, 'attachment_mib'>) => limits.attachment_mib * 1024 * 1024;
/** What the backend may ever read into memory for one file, whatever the setting is now. */
export const MAX_FILE_BYTES = attachmentBytes({ attachment_mib: LIMIT_MAXIMUM.attachment_mib });
/** The one rule for each limit; the backend adds the defaults, the screen sends them all. */
export const limitsShape = Object.fromEntries(LIMIT_KEYS.map(key => [key, limit(key)])) as
  Record<keyof typeof DEFAULT_LIMITS, z.ZodNumber>;
export type Limits = { [K in keyof typeof DEFAULT_LIMITS]: number };
/** The part of config.yaml a config/set writes besides the agents block. */
export const configEditSchema = z.object({
  limits: z.object(limitsShape).strict(),
  /* jev: jevSettingsSchema.optional() */
}).strict();

export const agentsSchema = agentSettingsSchema;

/** Read-only adapter metadata, derived from the built-in catalog. */
export const adapterCatalogEntrySchema = z.object({
  id: builtinAdapterIdSchema, command: z.string().nullable(), prefix: z.array(z.string()),
  params: paramsSchema.optional(), paramKeys: z.array(z.string()).optional(), env: agentSettingShapeSchema.shape.env.unwrap(),
  options: z.object({ start: z.string(), resume: z.string() }).strict(),
  optionsBase: digestSchema, referenceUrl: z.string(),
}).strict();
export const adapterCatalogSchema = z.array(adapterCatalogEntrySchema);
export function adapterCatalog(): z.infer<typeof adapterCatalogSchema> {
  return BUILTIN_ADAPTER_IDS.map(id => {
    const adapter = AGENT_ADAPTERS[id];
    return { id, command: adapter.command, prefix: [...adapter.prefix], options: { ...adapter.options },
      ...(adapter.modelDiscovery ? { paramKeys: defaultParamKeys(id) } :
        { params: Object.fromEntries(Object.entries(adapter.defaultParams).map(([key, values]) => [key, [...values]])) }),
      env: [...adapter.defaultEnv],
      optionsBase: optionsBase(id), referenceUrl: adapter.referenceUrl };
  });
}

/** How long the server spends on all agents' executable and sign-in checks for one answer, at most. */
export const AGENT_CHECK_MS = 10_000;
/** How long the server waits, before those checks, for the PATH a terminal opened now would have. */
export const PATH_READ_MS = 5_000;
/** How long a reader of those checks waits: the server's bounds plus time for the answer to arrive, so it is never cut
 * short while the server is still within them. */
export const AGENT_CHECK_READ_MS = PATH_READ_MS + AGENT_CHECK_MS + 5_000;
export const agentAvailabilitySchema = z.object({
  command: z.string().nullable(), version: z.string().nullable(),
  candidates: z.array(z.object({ path: z.string(), version: z.string().nullable() }).strict()),
  status: z.enum(['ready', 'signed_out', 'unknown', 'not_found']),
  nextAction: z.string().nullable(), issue: z.string().nullable(),
}).strict();
export type AgentAvailability = z.infer<typeof agentAvailabilitySchema>;

/** What each status says about the agent. `unknown` counts as able to work: the check did not answer, or this kind has
 * none, so nothing says it is signed out. */
const AGENT_STATUS: Readonly<Record<AgentAvailability['status'], { installed: boolean; mayWork: boolean }>> = {
  ready: { installed: true, mayWork: true },
  unknown: { installed: true, mayWork: true },
  signed_out: { installed: true, mayWork: false },
  not_found: { installed: false, mayWork: false },
};
/** Whether the agent can be given work, as far as the check could tell. */
export const agentMayWork = (seen: Pick<AgentAvailability, 'status'>): boolean => AGENT_STATUS[seen.status].mayWork;
/** Whether this PC has an agent of this kind. A kind run from alpacawork's own bundle has no CLI to find, so only a
 * confirmed sign-in tells that the person uses it. */
export const agentOnThisPc = (id: BuiltinAdapterId, seen: Pick<AgentAvailability, 'status'>): boolean =>
  AGENT_ADAPTERS[id].command === null ? seen.status === 'ready' : AGENT_STATUS[seen.status].installed;

export const agentInspectionInput = z.object({
  adapter: builtinAdapterIdSchema.optional(), command: agentSettingShapeSchema.shape.command,
}).strict().superRefine((value, ctx) => {
  if ((value.adapter === undefined) !== (value.command === undefined))
    ctx.addIssue({ code: 'custom', path: ['command'], message: 'adapter and command must be supplied together' });
  if (value.adapter && value.command !== undefined && AGENT_ADAPTERS[value.adapter].command === null)
    ctx.addIssue({ code: 'custom', path: ['command'], message: 'This adapter uses a bundled runtime and does not accept command' });
});

export const serverAgentChoicesSchema = z.strictObject({
  modelLists: agentModelListsSchema,
  offers: z.record(z.string(), selectionOfferSchema),
});
export type ServerAgentChoices = z.infer<typeof serverAgentChoicesSchema>;

/** config.yaml's limits and agents block; `hash` is the file's, so a save refuses a file changed since this read. */
export const serverSettingsSchema = z.object({
  // jev: jevFormSettingsSchema, // Initial release.
  hash: digestSchema.nullable(),
  limits: z.object(limitsShape).strict(),
  commandTimeoutUnavailable: z.literal(true).optional(),
  /** The `agents:` block of config.yaml as written, comments included. */
  agentsText: z.string(),
  /** Effective values at the time of the read or save. */
  agents: agentsSchema,
  ...serverAgentChoicesSchema.shape,
  /** The two roots' explicit rows and the stamps required to save each one. */
  aiStack: modelOrderPrefixSchema,
  coordinatorAiStack: modelOrderPrefixSchema,
  modelRoots: z.strictObject({ tasks: modelRuleStampSchema, coordinator: modelRuleStampSchema }),
  catalog: adapterCatalogSchema,
  modelPricing: z.record(z.string(), z.record(z.string(), resolvedModelPricingSchema)).optional(),
  /** What agents have reported of their models' windows, by kind and model (agents/context-limits). */
  reportedContext: z.record(z.string(), z.record(z.string(), modelContextSchema)).optional(),
  availability: z.record(z.string(), agentAvailabilitySchema).optional(),
  detected: z.record(z.string(), agentAvailabilitySchema).optional(),
  inspected: agentAvailabilitySchema.optional(),
  error: problemErrorSchema.optional(),
}).strict();
export type ServerSettings = z.infer<typeof serverSettingsSchema>;
export const serverInspectionSchema = serverSettingsSchema.omit({ modelLists: true, offers: true }).strip();
export type ServerInspection = z.infer<typeof serverInspectionSchema>;
