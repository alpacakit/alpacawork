import { z } from 'zod';
import { turnHeadingSchema } from './history-turns.js';
import { taskIdSchema } from './fields.js';
import { runWorkSummarySchema } from './run-contract.js';

const positive = z.number().int().positive();
export const deliverableId = z.string().regex(/^D[1-9]\d*$/).refine(value => Number.isSafeInteger(Number(value.slice(1))));
export const versionRef = z.string().regex(/^D[1-9]\d*@[1-9]\d*$/).refine(value =>
  value.slice(1).split('@').every(n => Number.isSafeInteger(Number(n))));
const label = z.string().min(1).regex(/^[^\s()<>\[\]#@=:,]+$/u);
const coordinate = z.number().int().nonnegative();
const crop = z.strictObject({ label, area: z.tuple([coordinate, coordinate, positive, positive]) });
const file = { label, path: z.string().min(1) };
export const evidenceInput = z.strictObject({ ...file, target: deliverableId.optional(),
  source: crop.extend({ version: versionRef }).optional() });
const part = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('file'), ...file, role: z.enum(['whole', 'change']), source: crop.optional() }),
  z.strictObject({ kind: z.literal('commit'), label, role: z.literal('whole'), ref: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/), repo: z.string().min(1) }),
  z.strictObject({ kind: z.enum(['url', 'pr']), label, role: z.literal('whole'), ref: z.httpUrl() }),
]);
const name = z.string().trim().min(1).max(120);
const note = z.string().optional();
const task = taskIdSchema.optional();
export const declareInput = z.strictObject({ task, name, note });
export const addVersionInput = z.strictObject({ task, id: deliverableId.optional(), new: name.optional(), note,
  parts: z.array(part).optional(), basedOn: versionRef.optional(), change: z.string().trim().min(1).optional(),
  drop: z.array(label).optional(), addresses: z.array(z.string().regex(/^C?[1-9]\d*$/)).optional(),
}).refine(v => v.id ? !v.new && !v.task && v.note === undefined && (!v.basedOn || v.basedOn.startsWith(v.id + '@'))
  : !!v.new && !v.basedOn, 'Choose a deliverable and its own base version, or use --new');
export const updateInput = z.strictObject({ id: deliverableId, name: name.optional(), note, restore: z.boolean().optional() })
  .refine(v => v.name || v.note !== undefined || v.restore, 'Supply --name, --note or --restore');
export const dropInput = z.strictObject({ id: deliverableId, reason: z.string().trim().min(1) });
export const exportInput = z.strictObject({ id: versionRef });
export const getDeliverableInput = z.strictObject({ task, checks: z.boolean().optional(), active: z.boolean().optional(), turns: z.boolean().optional(), item: z.string().regex(/^C[1-9]\d*$/).optional(), id: z.union([deliverableId, versionRef]).optional(),
  version: positive.optional(), versions: z.boolean().optional(), before: positive.optional(), limit: positive.optional(),
  only: z.enum(['marked', 'verdict', 'changed']).optional(), selected: positive.optional(), from: positive.optional(), to: positive.optional(),
  all: z.boolean().optional(), at: positive.optional(),
}).refine(v => {
  const history = v.before || v.limit || v.only === 'marked' || v.only === 'verdict' || v.selected;
  const compare = v.from || v.to || v.only === 'changed';
  if (v.turns && (v.item || v.id)) return false;
  if (v.at && !v.item) return false;
  if (v.item) return !!v.task && !v.id && !v.versions && !history && !compare && !v.version && !v.checks && !v.active && !v.all;
  if (!v.id) return !v.versions && !history && !compare && !v.version && !v.all;
  if (v.task || v.active || (v.id.includes('@') && (v.version || v.versions || v.checks || compare))) return false;
  if (v.checks) return !v.versions && !history && !compare && !v.version;
  if (v.all) return false;
  if (v.versions) return !compare && !v.version;
  return !history && (!compare || !!v.from && !!v.to && !v.version);
}, 'Choose a task list, one check item, one version, --versions, or --from and --to');
export const deliverableReceipt = z.strictObject({ id: deliverableId, number: positive.optional(), version: versionRef.optional(),
  basedOn: positive.nullable().optional(), addresses: z.array(positive).optional(),
  intervening: z.array(z.strictObject({ number: positive, run: z.string().nullable() })).optional(),
  carried: z.array(label).optional(), changed: z.array(label).optional() });
export const exportManifest = z.object({ id: versionRef, files: z.array(z.object(file)) });
export const deliverablePartPath = (id: string, version: number, label: string) =>
  '/api/deliverables/' + id + '/versions/' + version + '/parts/' + encodeURIComponent(label);

export const deliverableGitDiffPath = (id: string, version: number, label: string) =>
  'deliverables/' + id + '/versions/' + version + '/git-diff/' + encodeURIComponent(label);
export const deliverableGitDiff = z.object({ diff: z.string().nullable() });

const numberedDeliverableTurn = z.strictObject({
  number: positive,
  from: z.string(),
  live: z.boolean(),
});
/** A numbered turn's start, live state and candidate headings for the overview. */
const deliverableTurnHead = numberedDeliverableTurn.extend({
  headings: z.array(turnHeadingSchema),
});
/** A version written after the last numbered turn's report waits here until another turn opens. */
const afterReport = z.strictObject({ number: z.null() });
export type DeliverableOverviewTurn = z.infer<typeof deliverableTurnHead> | z.infer<typeof afterReport>;
const deliverableVersionTurn = z.union([numberedDeliverableTurn, afterReport]);
const verdictCounts = z.object({ ok: z.number().int().nonnegative(), ng: z.number().int().nonnegative() });
const versionPreview = z.object({
  number: positive, created_at: z.string(), change: z.string().nullable(),
  thumbnail: label.nullable(), thumbnail_version: positive.optional(), verdict_counts: verdictCounts,
});
export const deliverableSummary = z.object({ id: deliverableId, name, note: z.string(), updated_at: z.string(), latest: positive.nullable(),
  primary_path: z.string().nullable().optional(),
  verdict_summary: verdictCounts.optional(),
  change: z.string().nullable(), thumbnail: label.nullable(), for_item: positive.nullable(), dropped_at: z.string().nullable(), drop_reason: z.string().nullable(), labels: z.array(label),
  parts: z.array(z.object({ label, description: z.string() })) });
const deliverableTurnVersion = versionPreview.omit({ verdict_counts: true }).extend({
  turn: positive.nullable(), ng: positive.optional(),
});
export const deliverableOverview = z.object({
  items: z.array(deliverableSummary.extend({ turnVersions: z.array(deliverableTurnVersion) })),
  heads: z.array(deliverableTurnHead),
});
const event = z.looseObject({ seq: positive });
const verdictEvent = z.looseObject({ seq: positive, role: z.enum(['subject', 'evidence']),
  final: z.boolean(), inEffect: z.boolean() });
const history = versionPreview.extend({ source: z.string(), run_id: z.string().nullable(),
  turn: deliverableVersionTurn.nullable() });
export const deliverableItemChanges = z.object({
  base: positive, turn: positive,
  changed: z.array(label), added: z.array(label),
});
/** Pull requests and commits are version information, not selectable items. */
export const isDeliverableItem = (kind: string) => kind !== 'pr' && kind !== 'commit';
export const deliverableStoredPart = z.looseObject({ label, role: z.enum(['whole', 'change']), kind: z.enum(['file', 'url', 'pr', 'commit']),
  ordinal: z.number().int().nonnegative().optional(),
  path: z.string().nullable(), /** For a file: the pull request whose diff it holds. */ ref: z.string().nullable(),
  repo: z.string().nullable().optional(), bound_version: positive.optional(),
  source_label: z.string().nullable().optional(),
  /** A picture's or video's width and height; a picture's areas are measured on them. */ pixels: z.tuple([z.number().positive(), z.number().positive()]).optional(),
  /** How long a video plays. */ seconds: z.number().positive().optional(),
  area_x: z.number().int().nullable().optional(), area_y: z.number().int().nullable().optional(),
  area_w: z.number().int().nullable().optional(), area_h: z.number().int().nullable().optional() });
export const deliverableFrame = z.object({ latest: positive.nullable(), deliverable: z.looseObject({ id: deliverableId, name, note: z.string() }),
  version: z.looseObject({ number: positive, based_on: positive.nullable(), change: z.string().nullable(), created_at: z.string(), source: z.string(),
    turn: z.strictObject({ number: positive.nullable() }).nullable() }).nullable(), parts: z.array(deliverableStoredPart),
  preceding: positive.nullable(), following: positive.nullable(), verdicts: z.array(verdictEvent), addresses: z.array(event),
  checkCount: z.number().int().nonnegative().optional(),
  itemChanges: deliverableItemChanges.optional(),
  run: runWorkSummarySchema.nullable() });
export const deliverablePairStatus = z.enum(['changed', 'unchanged', 'added', 'removed']);
export const deliverableComparison = z.object({ id: deliverableId, from: positive, to: positive,
  summary: z.object({ changed: z.number().int().nonnegative(), added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(), unchanged: z.number().int().nonnegative() }),
  parts: z.array(z.object({
    label, status: deliverablePairStatus, from: deliverableStoredPart.nullable(), to: deliverableStoredPart.nullable(),
    diff: z.string().nullable(),
    earlier: z.object({ version: positive, same: z.boolean(), part: deliverableStoredPart }).nullable().optional(),
  })) });
export const deliverableCheckPartPreview = z.object({
  label, kind: z.enum(['file', 'url', 'pr', 'commit']), path: z.string().nullable(), ref: z.string().nullable(),
});
export const deliverableCheckEvidence = z.object({
  deliverable: deliverableId, version: positive, name: z.string(),
  parts: z.array(z.object({
    label, role: z.enum(['whole', 'change']), kind: z.enum(['file', 'url', 'pr', 'commit']),
    path: z.string().nullable(), ref: z.string().nullable(),
    source_version: versionRef.nullable(), source_label: z.string().nullable(),
    area_x: z.number().int().nullable(), area_y: z.number().int().nullable(),
    area_w: z.number().int().nullable(), area_h: z.number().int().nullable(),
  })),
});
export const deliverableCheckVerdict = z.object({
  seq: positive, kind: z.enum(['ok', 'ng']), at: z.string(), run_id: z.string().nullable(),
  note: z.string().nullable(), version: positive, preview: deliverableCheckPartPreview.nullable(),
  evidence: z.array(deliverableCheckEvidence), addressedBy: z.array(positive),
  final: z.boolean(), inEffect: z.boolean(),
});
export const deliverableChecks = z.object({
  id: deliverableId,
  items: z.array(z.object({
    task: taskIdSchema, item: z.string(), text: z.string(), path: z.string().nullable(),
    verdicts: z.array(deliverableCheckVerdict),
  })),
});
export const checkItemSubject = z.object({
  deliverable: deliverableId,
  name: z.string(),
  version: positive,
  preview: deliverableCheckPartPreview.nullable(),
});
export const checkItemVerdict = z.object({
  seq: positive,
  kind: z.enum(['ok', 'ng']),
  at: z.string(),
  run_id: z.string().nullable(),
  note: z.string().nullable(),
  subjects: z.array(checkItemSubject),
  evidence: z.array(deliverableCheckEvidence),
  addressedBy: z.array(z.object({ deliverable: deliverableId, version: positive })),
});
/** A checklist item's state. */
export const checklistStatus = z.enum(['unchecked', 'ok', 'ng', 'excluded']);
/** Where a checklist item stands: its state and the verdict that decides it (null when it was reopened or set aside, or before any result). */
const checkItemStanding = z.object({ status: checklistStatus, verdict: positive.nullable() });
/**
 * The results that counted on one checklist item, oldest first: the n-th verdict is the item's n-th result. `now`:
 * where the item stands, after `through`, its last event that counted; `asOf`: where it stood just after the event asked for with `at`.
 */
export const checkItemHistory = z.object({
  task: taskIdSchema,
  item: z.string(),
  text: z.string(),
  verdicts: z.array(checkItemVerdict),
  now: checkItemStanding,
  through: z.number().int().nonnegative(),
  asOf: checkItemStanding.nullable(),
});
export const deliverableReadResult = z.union([z.array(deliverableSummary), z.array(history), deliverableFrame, deliverableComparison, deliverableChecks, checkItemHistory, deliverableOverview]);
