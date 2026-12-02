/**
 * Browser-safe: a Task's History by turns. A turn is what the Task was asked (the user's words, a request or an answer)
 * and everything until it is next asked. The server alone decides where a turn starts and which part of it each History
 * event is; the screen only draws them. A turn's work (who was asked what, what came back and how it was taken) is read
 * apart from the events, for the turns on screen alone.
 */
import { z } from 'zod';
import { ASPECTS, CAUSES, PLACED_AS, DECISION_CODES, TRIGGERS } from '@alpacawork/raw/reasons';
import { conversationChangeSchema } from './history-conversation.js';
import { runIdSchema, taskIdSchema } from './fields.js';
import { runErrorCauseSchema } from './run-failure.js';

const instant = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();
/** The ID of the event that opens the turn (the oldest event's, for what precedes the first request). */
export const turnKeySchema = z.string().min(1).max(160);
/**
 * Which part of its turn an event is: what was asked (`ask`), the request the Coordinator wrote from words shown as the
 * ask (`covered`), what it ended with (`result`: the last question, review or report of the Task to whom it answers),
 * what the user did with it or noted afterwards (`after`), what nobody may miss whatever its place
 * (`notice`: a failure, an urgent report, a change of the Task), a record of the work between (`work`), or one the
 * turn's work says itself as a job (`told`: a request to a member, what a child reported), which a History window carries as its place alone (no words) and does not count among its events.
 */
export const turnPartSchema = z.enum(['ask', 'covered', 'result', 'after', 'notice', 'work', 'told']);
export const eventTurnSchema = z.object({ key: turnKeySchema, part: turnPartSchema }).strict();

/** Why History may be narrowed to a turn: a result sent back or set aside (by cause), an agent chosen, the direction rewritten. */
export const turnReasonSchema = z.string().regex(/^(?:taken|placed|trigger):[a-z_]+$/);
/** What a History window says of each turn its events are of, from the records it already holds. */
export const turnHeadSchema = z.object({
  from: instant,
  /** When the next turn starts; null for the newest. */
  to: instant.nullable(),
  /** The rows its work lists (its seats), so the screen keeps their room before the work is read. 0: nobody worked in it. */
  seats: count,
  /** Changes whenever what `task/turns` answers for it may have: a reader that holds this version reads nothing again. */
  version: z.string().min(1),
  /** A Run of it is still going. */
  live: z.boolean(),
  reasons: z.array(turnReasonSchema),
}).strict();

const seatKey = z.string().min(1);
/** A turn's lines: who asked, the Task's own owner and members, and each direct child as one (its members' work counted on it). */
export const turnSeatRoleSchema = z.enum(['user', 'coordinator', 'parent', 'owner', 'member', 'child']);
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

/** What became of a result sent back: the last of the jobs that followed, one sent back after another, by the records' own links. */
export const turnOutcomeSchema = z.object({
  end: z.enum(['working', 'reported', 'adopted', 'sentBack', 'dropped', 'failed']), at: instant.nullable(),
}).strict();
export const turnFollowSchema = turnOutcomeSchema.extend({
  /** The job that answered it, when it is of the same turn; and whether it is of a later one. */
  job: z.string().nullable(), later: z.boolean(),
  /** How it ended in the end. */
  last: turnOutcomeSchema,
}).strict();

/** The question and its fixed destination. A null destination is the user. */
export const verdictQuestionSchema = z.strictObject({ id: z.string(), title: z.string(), askedTo: taskIdSchema.nullable() });

/** How the receiver recorded it took a result; never inferred. */
export const turnVerdictSchema = z.object({
  code: z.enum(DECISION_CODES), cause: z.enum(CAUSES).nullable(), aspects: z.array(z.enum(ASPECTS)), note: z.string().nullable(),
  /** When the record that says so was made, and whose it is: whoever asked for the work, the Coordinator, or the user. */
  at: instant.nullable(), by: z.enum(['asker', 'coordinator', 'user']).nullable(),
  question: verdictQuestionSchema.optional(), actorTask: taskIdSchema.optional(), origin: z.literal('own_done').optional(), source: z.string().optional(),
  followup: z.enum(['same_goal', 'new_goal', 'next_request']).optional(), next: turnFollowSchema.nullable(),
}).strict();
const placed = z.object({ code: z.enum(PLACED_AS), note: z.string().nullable() }).strict();
/** One piece of work: what was asked of a seat, and what came back. */
export const turnJobSchema = z.object({
  id: z.string().min(1),
  /** For a usage-only job, the Run's start time. The tally records counts, without times of individual calls. */
  at: instant.optional(),
  seat: seatKey, asker: seatKey.nullable(),
  /** Whose work it is, of those on the seat; absent for a usage-only job. */
  placement: z.string().min(1).optional(),
  request: z.object({
    id: z.string().min(1), at: instant,
    /** The sentence that asks, taken from the request word for word; and whether the request says more. */
    words: z.string(), more: z.boolean(),
    /** On a request that sends a result back: when that result was reported. */
    again: z.object({ at: instant.nullable() }).strict().nullable(),
  }).strict().nullable(),
  /** null while it is being worked on. `words`: the report's first sentence or heading that is not how it was looked into. */
  report: z.object({ run: runIdSchema, at: instant, words: z.string(), more: z.boolean(),
    /** Why its Run failed: the cause read in its words, and the reason its end recorded. */
    failure: z.object({ cause: runErrorCauseSchema.nullable(), reason: z.string() }).strict().nullable() }).strict().nullable(),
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
  z.object({ kind: z.literal('conversation'), id: z.string(), at: instant, seat: seatKey, change: conversationChangeSchema }).strict(),
]);
/** Everything done in one turn, oldest first. */
export const turnWorkSchema = z.object({
  version: z.string().min(1),
  /** From the turn's start to its result, or to the last work while it has none or work went on after it. */
  ms: count, toResult: z.boolean(), tokens: count.nullable(),
  seats: z.array(turnSeatSchema), jobs: z.array(turnJobSchema), notes: z.array(turnNoteSchema),
  /** When each seat's Runs of it ran, for that seat's line. `back`: that Run's result was sent back or set aside. */
  working: z.array(z.object({ seat: seatKey, from: instant, to: instant.nullable(), back: z.boolean() }).strict()),
  /** Judgments of the turn's result and answers to its questions, oldest first. */
  verdicts: z.array(turnVerdictSchema),
}).strict();
export const TURNS_READ_MAX = 12;
export const taskTurnsInput = z.object({ task: taskIdSchema,
  turns: z.string().transform(value => value.split(',').filter(Boolean)).pipe(z.array(turnKeySchema).min(1).max(TURNS_READ_MAX)) }).strict();
/** A turn asked for that is no longer there is absent. */
export const taskTurnsSchema = z.object({ turns: z.record(turnKeySchema, turnWorkSchema) }).strict();

/** The Task's figures over all its ended Runs, its own alone or with every Task under it. */
export const taskRunStatsInput = z.object({ task: taskIdSchema, scope: z.enum(['self', 'subtree']) }).strict();
const tokenCounts = z.object({ input: count, output: count, cacheRead: count, cacheWrite: count }).strict();
export const taskRunStatsSchema = z.object({
  ms: count, runs: count, tokens: tokenCounts, tokensUnknown: count,
  /** Runs whose use of skills and MCP is not recorded. */
  usesUnknown: count,
  /** Every Run counted, by who ran it: unlike a turn's lines, the figures of the subtree name a child's members apart. */
  models: z.array(z.object({ role: z.enum(['owner', 'member', 'child', 'childMember']), agent: z.string(),
    modelId: z.string().nullable(), effort: z.string().nullable(), runs: count, ms: count, output: count, tokens: count,
    /** What it was used for: each request's (a member's) or report's (an owner's) first words, newest first for an owner. */
    words: z.array(z.string()) }).strict()),
  skills: z.array(z.object({ name: z.string(), calls: count }).strict()), mcp: z.array(z.object({ name: z.string(), calls: count }).strict()),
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
export type TurnNote = z.infer<typeof turnNoteSchema>;
export type TurnWork = z.infer<typeof turnWorkSchema>;
export type TaskTurns = z.infer<typeof taskTurnsSchema>;
export type TaskRunStats = z.infer<typeof taskRunStatsSchema>;

/** A recorded reason says something of its own when it is off the usual way, or has words; another only stands on a line already there. */
export const noteSpeaks = (note: Pick<Extract<TurnNote, { kind: 'trigger' | 'placed' }>, 'kind' | 'code' | 'note'>) => note.kind === 'placed'
  ? note.code === 'lighter' || note.code === 'exception' : note.code === 'found' || note.code === 'misjudged' || !!note.note;
