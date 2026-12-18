/**
 * Browser-safe: the home list as the server projects it. Its rows, sections and counts are made in one place
 * (index-feed's homeRows); the screen draws them and derives none of them.
 */
import { z } from 'zod';
import { taskIdSchema } from './fields.js';
import { userTurn, type Ball } from './ball.js';
import { isFinished } from './finished-branch.js';
import type { TaskBaseState } from '@alpacawork/raw';

/** Working, Error, Awaiting review, Idle, Not started, Held, Done. */
export const HOME_SECTIONS = ['doing', 'error', 'review', 'awaited', 'todo', 'held', 'done'] as const;
export const taskActionSchema = z.enum(['report_doing', 'report_done', 'submit_review', 'confirm', 'stop', 'resume', 'hold', 'unhold']);
const countSchema = z.number().int().nonnegative();
export const homeRowSchema = z.object({
  taskId: taskIdSchema, section: z.enum(HOME_SECTIONS),
  /** Children finished of all children. */
  summary: z.object({ done: countSchema, total: countSchema }).strict(),
}).strict();
/** Progress among direct children, with stopped children excluded from the total. */
export function childWorkProgress(counts?: { live: number; states: { done: number } }): z.infer<typeof homeRowSchema>['summary'] {
  const done = counts?.states.done ?? 0;
  return { done, total: (counts?.live ?? 0) + done };
}

/**
 * How many rows each section lists in one scope, counted from the rows. Done is not among them: its rows come in
 * closed pages, which the index counts with those pages.
 */
export const homeCountsSchema = z.object({ doing: countSchema, error: countSchema, review: countSchema, awaited: countSchema, held: countSchema, todo: countSchema })
  .strict();

export type HomeSection = typeof HOME_SECTIONS[number];
const TURN_SECTION: Readonly<Record<Extract<Ball, { holder: 'user' }>['reason'], 'review' | 'error'>> = {
  review: 'review', question: 'review', failed: 'error', limit: 'error', unconfirmed: 'error', blocked: 'error',
};
type HomeTask = { id: string; parentId: string | null; kind: string; lifecycle: string;
  baseState: TaskBaseState; hold: boolean; summary: { done: number; total: number } };
/** What a Task's position reads: its own hold, stage and turn, and whether work runs on it or below it. */
type PositionFacts = { hold: boolean; baseState: TaskBaseState;
  turn: Extract<Ball, { holder: 'user' }>['reason'] | null; working: boolean };
/** `shown`: a row above it, the nearest doing row among its ancestors, already lists its work in the doing section. */
type HomeFacts = PositionFacts & { top: boolean; shown: boolean };
/**
 * A Task's position: where the home list would put it as a top row, from its own facts alone. Every screen says a Task
 * by its position (Waiting is a pause, Error the error), so the same Task looks the same wherever it is drawn.
 * First matching rule wins.
 */
const POSITION_RULES: readonly { id: string; when: (f: PositionFacts) => boolean; section: (f: PositionFacts) => HomeSection }[] = [
  { id: 'L03', when: f => f.hold, section: () => 'held' },
  { id: 'L04', when: f => f.turn !== null, section: f => TURN_SECTION[f.turn!] },
  { id: 'L05', when: f => f.baseState === 'error', section: () => 'error' },
  // A report becomes a review only once its Run has ended and the review is the user's turn; while that Run still runs, the Task is working.
  { id: 'L06', when: f => f.baseState === 'waiting' && !f.working, section: () => 'review' },
  { id: 'L07', when: f => f.baseState === 'todo', section: () => 'todo' },
  { id: 'L08', when: f => isFinished(f.baseState), section: () => 'done' },
  { id: 'L09', when: f => f.working, section: () => 'doing' },
  { id: 'L10', when: () => true, section: () => 'awaited' },
];
export const taskPosition = (facts: PositionFacts): HomeSection => POSITION_RULES.find(rule => rule.when(facts))!.section(facts);
/**
 * First matching rule wins. These rules select rows, never Task state or whose turn it is. A top row, and a subtask the
 * user holds or has a turn on, is listed by its position, so its row sits where its mark says (a held subtask with a
 * question is in Held, not Awaiting review). Work running anywhere else is listed in the doing section exactly once: on
 * the highest Task no doing row above already lists it (L00), so a subtask works on its own row while its parent awaits
 * review, is held or failed, and on its parent's while that works.
 */
const HOME_RULES: readonly { id: string; when: (f: HomeFacts) => boolean; section: (f: HomeFacts) => HomeSection | null }[] = [
  { id: 'L00', when: f => !f.top && !f.hold && f.turn === null && f.working && !f.shown, section: () => 'doing' },
  { id: 'L01', when: f => !f.top && !f.hold && f.turn === null, section: () => null },
  { id: 'position', when: () => true, section: taskPosition },
];

/** One pass through the tree propagates work through every active depth, including held children.
 * Projects and inactive branches stop propagation. Rows retain the input order; cycles are a fault. */
export function projectHome(tasks: readonly HomeTask[], balls: Readonly<Record<string, Ball>>, working: ReadonlySet<string>):
  z.infer<typeof homeRowSchema>[] {
  return placeHome(tasks, balls, working).flatMap(({ row }) => row ? [row] : []);
}
/**
 * projectHome with, for each active Task, its position and whether a doing row (its own or one above) lists the work on
 * and below it: the fact the Tasks below it read, so only a change to it reaches them.
 */
export function placeHome(tasks: readonly HomeTask[], balls: Readonly<Record<string, Ball>>, working: ReadonlySet<string>):
  { taskId: string; row: z.infer<typeof homeRowSchema> | null; position: HomeSection; listsWork: boolean }[] {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const children = new Map<string | null, HomeTask[]>();
  for (const task of tasks) {
    const parent = task.parentId !== null && byId.has(task.parentId) ? task.parentId : null;
    const group = children.get(parent) ?? [];
    group.push(task); children.set(parent, group);
  }
  const visited = new Set<string>(), work = new Set<string>();
  const stack = (children.get(null) ?? []).map(task => ({ task, exit: false }));
  while (stack.length) {
    const { task, exit } = stack.pop()!;
    if (!exit) {
      if (visited.has(task.id)) throw new Error(`Cyclic home tree: ${task.id}`);
      visited.add(task.id);
      stack.push({ task, exit: true });
      for (const child of children.get(task.id) ?? []) stack.push({ task: child, exit: false });
    } else if (task.lifecycle === 'active' && (working.has(task.id) || task.kind === 'task' &&
      (children.get(task.id) ?? []).some(child => work.has(child.id)))) work.add(task.id);
  }
  if (visited.size !== tasks.length) throw new Error('Cyclic home tree');
  // Each active Task's section and whether its work is listed, from the top down (a row's section reads the rows above).
  const placed = new Map<string, { section: HomeSection | null; position: HomeSection; listsWork: boolean }>();
  const place = (task: HomeTask): { section: HomeSection | null; position: HomeSection; listsWork: boolean } => {
    const known = placed.get(task.id);
    if (known) return known;
    const parent = task.parentId === null ? undefined : byId.get(task.parentId);
    const top = !parent || parent.kind !== 'task' || parent.lifecycle !== 'active';
    const shown = !top && place(parent).listsWork;
    const facts: HomeFacts = { top, baseState: task.baseState, hold: task.hold,
      turn: userTurn(balls[task.id] ?? null)?.reason ?? null, working: work.has(task.id), shown };
    const section = HOME_RULES.find(rule => rule.when(facts))!.section(facts);
    const result = { section, position: taskPosition(facts), listsWork: shown || section === 'doing' };
    placed.set(task.id, result);
    return result;
  };
  return tasks.flatMap(task => {
    if (task.lifecycle !== 'active' || task.kind === 'project' &&
        (isFinished(task.baseState) || task.baseState === 'todo' && !task.hold && !work.has(task.id) && !balls[task.id])) return [];
    const { section, position, listsWork } = place(task);
    return [{ taskId: task.id, row: section === null ? null : { taskId: task.id, section, summary: { ...task.summary } }, position, listsWork }];
  });
}

/**
 * When a home row came to stand where it is listed: an Awaiting review row by when your turn on it began, so what happens
 * below it does not make it new again; any other by when it last moved. The list's order, latest first, and the days a
 * section is divided into (the screen's SECTION_START) both read this one time.
 */
export const homeRowAt = (section: HomeSection, ball: Ball | null | undefined, movedAt: number): number =>
  section === 'review' ? Date.parse(userTurn(ball ?? null)?.at ?? '') || movedAt : movedAt;

/**
 * The home list after a patch's changes: rows it removes or moves leave, and each changed row goes right after the row
 * it names (`after`: null for the first), whether that row is kept or is itself among the changed ones, in any order
 * the patch lists them. The kept rows keep their order. Null when a named row is not in the result: the list held is not
 * the one the patch follows, and the whole list has to be read again.
 */
export function placeHomeRows<R extends { readonly taskId: string }>(home: readonly R[],
  change: { readonly upsert: readonly { readonly row: R; readonly after?: string | null }[]; readonly remove: readonly string[] }): R[] | null {
  const moved = new Set([...change.remove, ...change.upsert.map(each => each.row.taskId)]);
  const following = new Map<string | null, R[]>();
  for (const { row, after = null } of change.upsert) following.set(after, [...following.get(after) ?? [], row]);
  const out: R[] = [];
  const placeAfter = (id: string | null) => {
    const stack = [...following.get(id) ?? []].reverse(); following.delete(id);
    while (stack.length) {
      const row = stack.pop()!; out.push(row);
      const next = following.get(row.taskId);
      if (next) { following.delete(row.taskId); stack.push(...[...next].reverse()); }
    }
  };
  placeAfter(null);
  for (const row of home) if (!moved.has(row.taskId)) { out.push(row); placeAfter(row.taskId); }
  return following.size ? null : out;
}
