/**
 * Browser-safe: a Task's History by turns. A turn is what the Task was asked (a request or an answer, or the user's words
 * a record passed on to the Task) and everything until it is next asked. The server alone decides where a turn starts and
 * which part of it each History event is; the screen only draws them. A turn's work (who was asked what, what came back
 * and how it was taken) is read apart from the events, for the turns on screen alone.
 */
import { z } from 'zod';
import { ASPECTS, CAUSES, PLACED_AS, DECISION_CODES, TRIGGERS, decisionOriginSchema, settlesResult } from '@alpacawork/raw/reasons';
import type { TaskActor } from '@alpacawork/raw/task-log-schema';
import { conversationChangeSchema } from './history-conversation.js';
import { runIdSchema, taskIdSchema } from './fields.js';
import { runAvailabilitySchema } from './run-failure.js';
import { runReasonSchema } from './run-contract.js';

const instant = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();
const takenLineSchema = z.enum(['adopted', 'back']);
/** The ID of the event that opens the turn (the oldest event's, for what precedes the first request). */
export const turnKeySchema = z.string().min(1).max(160);
/**
 * Which part of its turn an event is: what was asked (`ask`), the request the Coordinator wrote from words shown as the
 * ask (`covered`), what it ended with (`result`: the last question, review or report of the Task to whom it answers),
 * what the user did with it or noted afterwards, including words to the Coordinator not passed on to the Task (`after`), what nobody may miss whatever its place
 * (`notice`: a failure, an urgent report, a change of the Task), a record of the work between (`work`), or one the
 * turn's work says itself as a job (`told`: a request to a member, what a child reported), which a History window carries as its place alone (no words) and does not count among its events.
 */
export const turnPartSchema = z.enum(['ask', 'covered', 'result', 'after', 'notice', 'work', 'told']);
export const eventTurnSchema = z.object({ key: turnKeySchema, part: turnPartSchema }).strict();

/** Why History may be narrowed to a turn: a result sent back or set aside (by cause), an agent chosen, the direction rewritten. */
export const turnReasonSchema = z.string().regex(/^(?:decision|placed|trigger):[a-z_]+$/);
export const turnHeadingSchema = z.strictObject({ text: z.string(), noteTitle: z.string().optional(), answer: z.string().optional() });
const turnRecordAddressSchema = z.strictObject({ key: z.string(), cursor: z.string().min(1) });
/** A turn’s summary from the complete History, also sent with the windows that contain its records. */
export const turnHeadSchema = z.object({
  /** 1-based canonical turn number across the entire Task history (oldest = 1). */
  number: z.number().int().positive(),
  from: instant,
  /** When the next turn starts; null for the newest. */
  to: instant.nullable(),
  /** The rows its work lists (its seats), so the screen keeps their room before the work is read. 0: nobody worked in it. */
  seats: count,
  /** The tokens its Runs used in all, as its work says them (null: none recorded): its figures are said with the History. */
  tokens: count.nullable(),
  /** Changes whenever what `task/turns` answers for it may have: a reader that holds this version reads nothing again. */
  version: z.string().min(1),
  /** A Run of it is still going. */
  live: z.boolean(),
  /** The result and its address, even when its row is outside the History window. */
  result: turnRecordAddressSchema.extend({ heading: turnHeadingSchema }).optional(),
  /** A pending reply to act on when it is distinct from the result. */
  waiting: turnRecordAddressSchema.extend({ heading: turnHeadingSchema }).optional(),
  /** Where to go when the turn has no reply. */
  start: turnRecordAddressSchema.optional(),
  ask: turnHeadingSchema.optional(),
  reasons: z.array(turnReasonSchema),
  /** The result's last settling decision, when it calls for a coloured line. */
  takenLine: takenLineSchema.optional(),
}).strict();

export const TURN_INDEX_PAGE_SIZE = 20;
export const taskTurnIndexSchema = z.strictObject({
  turns: z.record(turnKeySchema, turnHeadSchema),
  nextBefore: z.number().int().positive().nullable(),
});
export type TaskTurnIndex = z.infer<typeof taskTurnIndexSchema>;

const seatKey = z.string().min(1);
/** A turn's lines, in the order they stand: who asked, the Task's own owner and members, and each direct child as one (its members' work counted on it). */
export const turnSeatRoleSchema = z.enum(['user', 'coordinator', 'automation', 'parent', 'owner', 'member', 'child']);
/** Whoever acts from outside every Task's agents, by the kind its records name, and the line it stands on. What it asks of a Task is an ask. */
export const OUTSIDE_SEAT = { human: 'user', main: 'coordinator', automation: 'automation' } as const satisfies
  Record<Exclude<TaskActor['kind'], 'placement'>, TurnSeatRole>;
export const isOutside = (kind: string | undefined): kind is keyof typeof OUTSIDE_SEAT => kind !== undefined && Object.hasOwn(OUTSIDE_SEAT, kind);
const uses = { skills: z.array(z.string()), mcp: z.array(z.object({ name: z.string(), calls: count }).strict()) };
/** One line of the work: the agents of one role, Task, model and effort; or who asked (no model, no Runs). */
export const turnSeatSchema = z.object({
  key: seatKey, role: turnSeatRoleSchema, task: taskIdSchema.nullable(), title: z.string().nullable(),
  agent: z.string().nullable(), modelId: z.string().nullable(), effort: z.string().nullable(),
  /** How many placements the line stands for. */
  agents: count, ms: count, tokens: count.nullable(), ...uses,
  /** Conversations started anew and compacted. */
  anew: count, compacted: count,
  /**
   * What it was for, taken from a request to it word for word (the first that says it, else an earlier turn's); null for
   * the Task's own owner and whoever asked. A child's is its title.
   */
  aim: z.string().nullable(),
}).strict();

const turnInterruptionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('stopped'), by: z.enum([...Object.values(OUTSIDE_SEAT), 'self', 'parent', 'member', 'child', 'other']).nullable(),
    started: z.boolean(), replaced: z.boolean() }),
  z.strictObject({ kind: z.enum(['limit', 'unavailable']), ...runAvailabilitySchema.shape }),
  z.strictObject({ kind: z.literal('needs_review'), reason: runReasonSchema.nullable() }),
  z.strictObject({ kind: z.enum(['cancelled', 'timeout', 'launch', 'busy', 'unconfirmed']) }),
]);
/** What became of a result sent back: the last of the jobs that followed, one sent back after another, by the records' own links. */
const outcomeFields = { at: instant.nullable() };
const outcomes = [
  z.strictObject({ end: z.enum(['working', 'reported', 'adopted', 'sentBack', 'dropped', 'failed']), ...outcomeFields }),
  z.strictObject({ end: z.literal('interrupted'), ...outcomeFields, interruption: turnInterruptionSchema }),
] as const;
export const turnOutcomeSchema = z.discriminatedUnion('end', outcomes);
const follow = {
  /** The job that answered it, when it is of the same turn; and whether it is of a later one. */
  job: z.string().nullable(), later: z.boolean(),
  /** How it ended in the end. */
  last: turnOutcomeSchema,
};
export const turnFollowSchema = z.discriminatedUnion('end', [outcomes[0].extend(follow), outcomes[1].extend(follow)]);

/** The question and its fixed destination. A null destination is the user. */
export const verdictQuestionSchema = z.strictObject({ id: z.string(), title: z.string(), askedTo: taskIdSchema.nullable() });

/** How the receiver recorded it took a result; never inferred. */
export const turnVerdictSchema = z.object({
  code: z.enum(DECISION_CODES), cause: z.enum(CAUSES).nullable(), aspects: z.array(z.enum(ASPECTS)), note: z.string().nullable(),
  /** When the record that says so was made, and whose it is: whoever asked for the work, the Coordinator, or the user. */
  at: instant.nullable(), by: z.enum(['asker', 'coordinator', 'user']).nullable(),
  question: verdictQuestionSchema.optional(), actorTask: taskIdSchema.optional(), origin: decisionOriginSchema, source: z.string().optional(),
  next: turnFollowSchema.nullable(),
}).strict();
const placed = z.object({ code: z.enum(PLACED_AS), note: z.string().nullable() }).strict();
const turnJobRequestSchema = z.strictObject({
  id: z.string().min(1), at: instant, asker: seatKey.nullable(),
  askerPlacement: z.string().min(1).optional(),
  /** The execution that sent the request, when recorded. */
  askerRun: runIdSchema.optional(),
  words: z.string(), more: z.boolean(),
  /** The accepting Run's selection when another Run did the work. */
  initialAgent: z.strictObject({ agent: z.string().min(1), modelId: z.string().nullable(), effort: z.string().nullable() }).optional(),
  /** On a request that sends a result back: when that result was reported. */
  again: z.strictObject({ at: instant.nullable(), job: z.string().optional() }).nullable(),
  answers: z.strictObject({ id: z.string(), title: z.string() }).nullable(),
});
/** One piece of work: what was asked of a seat, and what came back. */
export const turnJobSchema = z.object({
  id: z.string().min(1),
  /** The Run's start time, on a job with no request, report or ending to say when it was. The tally records counts, without times of individual calls. */
  at: instant.optional(),
  seat: seatKey, asker: seatKey.nullable(), askerPlacement: z.string().min(1).optional(),
  /** Whose work it is, of those on the seat. */
  placement: z.string().min(1).optional(),
  /** The first request anchors the line drawn beside the job. All admitted instructions are listed in time order. */
  request: turnJobRequestSchema.nullable(),
  requests: z.array(turnJobRequestSchema),
  /** null while it is being worked on. `words`: the report's first sentence or heading that is not how it was looked into. */
  report: z.object({ run: runIdSchema, at: instant, words: z.string(), more: z.boolean(),
    /** The time of an actual reply, even if its Run subsequently failed. */
    receivedAt: instant.optional(),
    /** The reason recorded by a failed Run that had no recognized interruption. */
    failure: z.object({ reason: z.string() }).strict().nullable() }).strict().nullable(),
  /** An interruption is separate from the report and does not count as a failed result. */
  ending: z.strictObject({ run: runIdSchema, at: instant, outcome: turnInterruptionSchema }).nullable(),
  verdicts: z.array(turnVerdictSchema),
  /** Its Runs, oldest first: the way to their steps and words. */
  runs: z.array(runIdSchema),
  ...uses,
  conversation: z.array(z.object({ at: instant, change: conversationChangeSchema }).strict()),
  placed: placed.nullable(),
}).strict();
/** A recorded reason that belongs to no job: why the direction was rewritten, or why an agent was placed before any request. */
export const turnNoteSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('trigger'), id: z.string(), at: instant, seat: seatKey, code: z.enum(TRIGGERS), fields: z.array(z.string()), note: z.string().nullable() }).strict(),
  z.object({ kind: z.literal('placed'), id: z.string(), at: instant, seat: seatKey, code: z.enum(PLACED_AS), note: z.string().nullable(),
    modelId: z.string().nullable(), effort: z.string().nullable() }).strict(),
  z.object({ kind: z.literal('conversation'), id: z.string(), at: instant, seat: seatKey,
    run: runIdSchema, placement: z.string().min(1).optional(), change: conversationChangeSchema }).strict(),
  z.strictObject({ kind: z.literal('responsible'), id: z.string(), at: instant, seat: seatKey,
    action: z.enum(['replaced', 'released']), placement: z.string(), placed: placed.nullable() }),
]);
/** Everything done in one turn, oldest first. */
export const turnWorkSchema = z.object({
  version: z.string().min(1),
  /** From the turn's start to its result, or to the last work while it has none or work went on after it. */
  ms: count, toResult: z.boolean(), tokens: count.nullable(),
  seats: z.array(turnSeatSchema), jobs: z.array(turnJobSchema), notes: z.array(turnNoteSchema),
  /** When each seat's Runs worked. `request` names the instruction the execution was working on. */
  working: z.array(z.object({ seat: seatKey, placement: z.string().min(1).optional(), run: runIdSchema,
    request: z.string().min(1).optional(), from: instant, to: instant.nullable() }).strict()),
  /** Judgments of the turn's result and answers to its questions, oldest first. */
  verdicts: z.array(turnVerdictSchema),
}).strict();
export const TURNS_READ_MAX = 12;
export const taskTurnsInput = z.object({ task: taskIdSchema,
  turns: z.string().transform(value => value.split(',').filter(Boolean)).pipe(z.array(turnKeySchema).min(1).max(TURNS_READ_MAX)) }).strict();
/** A turn asked for that is no longer there is absent. */
export const taskTurnsSchema = z.object({ turns: z.record(turnKeySchema, turnWorkSchema) }).strict();
/** Full request text of one turn job (`task/turns?job=...`, shared with `analysis/turns`). */
export const analysisTurnTextSchema = z.strictObject({ source: z.enum(['user', 'request']), text: z.string().nullable() });

/** The Task's figures over all launched Runs (ended and live), its own alone or with every Task under it. */
export const taskRunStatsInput = z.object({ task: taskIdSchema, scope: z.enum(['self', 'subtree']) }).strict();
const tokenCounts = z.object({ input: count, output: count, cacheRead: count, cacheWrite: count }).strict();
export const taskRunStatsSchema = z.object({
  ms: count,
  /** Start timestamps (epoch ms) of currently running Runs; the UI adds live elapsed time on top of `ms`. */
  runningSince: z.array(count),
  runs: count,
  tokens: tokenCounts.nullable(),
  tokensUnknown: count,
  /** Non-live Runs whose use of skills and MCP is not recorded. */
  usesUnknown: count,
  /** Every Run counted, by who ran it: unlike a turn's lines, the figures of the subtree name a child's members apart. */
  /** Ordered by descending token total (unrecorded last), then run count, then agent name. */
  models: z.array(z.object({
    role: z.enum(['owner', 'member', 'child', 'childMember']),
    agent: z.string(),
    modelId: z.string().nullable(),
    effort: z.string().nullable(),
    runs: count,
    ms: count,
    runningSince: z.array(count),
    output: count.nullable(),
    tokens: count.nullable(),
    /** What it was used for: each request's (a member's) or report's (an owner's) first words, newest first for an owner. */
    words: z.array(z.string()),
  }).strict()),
  skills: z.array(z.object({ name: z.string(), calls: count }).strict()),
  mcp: z.array(z.object({ name: z.string(), calls: count }).strict()),
}).strict();

/** The versions of a Task's figures: each changes whenever what `task/run-stats` answers for its scope may have. */
export const figuresVersionsSchema = z.object({ self: z.string().min(1), subtree: z.string().min(1) }).strict();
export type FiguresVersions = z.infer<typeof figuresVersionsSchema>;

export type EventTurn = z.infer<typeof eventTurnSchema>;
export type TurnHead = z.infer<typeof turnHeadSchema>;
export type TurnSeat = z.infer<typeof turnSeatSchema>;
export type TurnSeatRole = z.infer<typeof turnSeatRoleSchema>;
export type TurnVerdict = z.infer<typeof turnVerdictSchema>;
export type TurnOutcome = z.infer<typeof turnOutcomeSchema>;
export type TurnFollow = z.infer<typeof turnFollowSchema>;
export type TurnJob = z.infer<typeof turnJobSchema>;
export type TurnInterruption = z.infer<typeof turnInterruptionSchema>;
export type TurnNote = z.infer<typeof turnNoteSchema>;
export type TurnWork = z.infer<typeof turnWorkSchema>;
export type TaskTurns = z.infer<typeof taskTurnsSchema>;
export type TaskRunStats = z.infer<typeof taskRunStatsSchema>;

export function turnTakenLine(verdicts: readonly Pick<TurnVerdict, 'code'>[]): z.infer<typeof takenLineSchema> | null {
  const last = verdicts.filter(verdict => settlesResult(verdict.code)).at(-1)?.code;
  return last === 'adopted' ? 'adopted' : last === 'fix' || last === 'redo' ? 'back' : null;
}

/** A recorded reason says something of its own when it is off the usual way, or has words; another only stands on a line already there. */
export const noteSpeaks = (note: Pick<Extract<TurnNote, { kind: 'trigger' | 'placed' }>, 'kind' | 'code' | 'note'> | Pick<TurnNote, 'kind'> & { kind: 'conversation' | 'responsible' }) =>
  note.kind === 'conversation' || note.kind === 'responsible' || ('code' in note && (note.kind === 'placed'
    ? note.code === 'exception' : note.code === 'found' || note.code === 'misjudged' || !!note.note));
