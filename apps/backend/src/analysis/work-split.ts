/**
 * Where a Run's time and tokens went, read from the records alone (no phase is declared by the AI):
 * - the part: checking (a Run asked to review checklist items, and each `checklist test` execution), fixing (while an
 *   item of the Run's task is NG, outside checking), else work;
 * - the content: the step that ran (read, write, test, delegate), or none (between steps: thinking and waiting).
 * Each Run is cut at every boundary (its start and end, an execution's start and end, a status change of its task's
 * items, a step's start and end); each piece goes to one part and one content once, and pieces several things share are
 * split equally. Tokens go by each usage observation: its time names the part, its steps the content. What cannot be
 * placed stays unsplit, and the sum of the placed and the unsplit is the Runs' total.
 */
import type { z } from 'zod';
import type { checklistEventSchema } from '@alpacawork/contract';
import { replayChecklist } from '../control/checklist-events.js';
import { reconcileRunUsage, type RunUsageEvidence, type UsageObservation } from '@alpacawork/contract/usage-observations';
import { TOKEN_COUNTER_KEYS, type RunRecord, type TokenCounters } from '@alpacawork/contract/run';
import { runUsage, runUsageMs, runUsageSource, totalTokenCounters } from '@alpacawork/contract';
import { isTestCommand, shellInput } from '../runs/shell-evidence.js';
import type { TraceRecords, TraceRun, TraceStep } from './timeline.js';
import { analysisWorkParts as WORK_PARTS, analysisWorkContents as WORK_CONTENTS, type AnalysisWorkSplit } from '@alpacawork/contract/analysis';

export type WorkPart = typeof WORK_PARTS[number];
export type WorkContent = typeof WORK_CONTENTS[number];

export type ChecklistEvent = z.output<typeof checklistEventSchema>;
/** A top-level step with its times and what it did. */
export type SplitStep = { id: string; from: number; to: number; content: WorkContent };
export type ReviewItem = { item: number; from: number };
export type SplitRun = {
  id: string; task: string; from: number; to: number;
  /** The task's checklist items, from when the Run received each review request. */
  review: readonly ReviewItem[];
  /** Null when the Run's steps are not known: its content cannot be split. */
  steps: readonly SplitStep[] | null;
  /** Every step the Run's usage observations may name (sub-agent steps included), by ID. */
  stepContent: ReadonlyMap<string, WorkContent>;
  usage: { evidence: RunUsageEvidence | null; run: TokenCounters | null; includesEarlier: boolean };
};

export type Amount = { ms: number; tokens: number };
export type Cell = AnalysisWorkSplit['cells'][number];
export type ItemCost = { check: Amount; fix: Amount; outputChars: number; shared: boolean };
export type Split = {
  cells: Cell[];
  items: Map<string, ItemCost>;
  totals: { ms: number; tokens: AnalysisWorkSplit['tokens']; unknownRuns: number; exceededRuns: number; observedRuns: number };
};

export const itemKey = (task: string, item: number) => `${task}\u0000${item}`;
const counters = (): TokenCounters => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
const allocation = () => ({ total: 0, placed: 0, unallocated: 0, observedExcess: 0, unknownPlaced: 0, unknownUnallocated: 0 });

/** Each instant's NG items, replayed once in event sequence and looked up by recorded time. */
export function ngTimeline(events: readonly ChecklistEvent[]): { at: number; ng: number[] }[] {
  const result: { at: number; ng: number[] }[] = [], open = new Set<number>();
  replayChecklist(events, (event, state) => {
    const had = open.has(event.item), has = state.status === 'ng';
    if (had === has) return;
    if (has) open.add(event.item); else open.delete(event.item);
    result.push({ at: Date.parse(event.at), ng: [...open] });
  });
  return result.sort((a, b) => a.at - b.at);
}

/** The executions a Run sent with `checklist test`, each with its item. */
export function trialsOf(events: readonly ChecklistEvent[], run: string) {
  return events.flatMap(event => (event.kind === 'ok' || event.kind === 'ng') && event.run === run && event.detail.trial
    ? [{ item: event.item, from: Date.parse(event.detail.trial.startedAt), to: Date.parse(event.detail.trial.endedAt),
      outputChars: event.detail.trial.outputChars }] : []);
}

type Piece = { from: number; to: number; part: WorkPart; items: Map<number, number>; contents: Map<WorkContent, number> };

/** The pieces of one Run: each with its part, the items sharing it (weights summing to 1) and its content weights. */
function pieces(run: SplitRun, trials: ReturnType<typeof trialsOf>, ng: ReturnType<typeof ngTimeline>): Piece[] {
  const cuts = new Set([run.from, run.to]);
  const inside = (at: number) => { if (at > run.from && at < run.to) cuts.add(at); };
  for (const trial of trials) { inside(trial.from); inside(trial.to); }
  for (const review of run.review) inside(review.from);
  for (const change of ng) inside(change.at);
  for (const step of run.steps ?? []) { inside(step.from); inside(step.to); }
  const ordered = [...cuts].sort((a, b) => a - b), result: Piece[] = [];
  let change = 0, open: number[] = [];
  for (let i = 0; i + 1 < ordered.length; i++) {
    const from = ordered[i]!, to = ordered[i + 1]!;
    while (change < ng.length && ng[change]!.at <= from) open = ng[change++]!.ng;
    const covering = trials.filter(trial => trial.from <= from && trial.to >= to && trial.to > trial.from);
    const reviewing = run.review.filter(review => review.from <= from);
    const items = new Map<number, number>();
    let part: WorkPart;
    if (covering.length) {
      part = 'check';
      for (const trial of covering) items.set(trial.item, (items.get(trial.item) ?? 0) + 1 / covering.length);
    } else if (reviewing.length) {
      part = 'check';
      for (const { item } of reviewing) items.set(item, 1 / reviewing.length);
    } else {
      part = open.length ? 'fix' : 'work';
      for (const item of open) items.set(item, 1 / open.length);
    }
    const contents = new Map<WorkContent, number>();
    if (run.steps) {
      const active = run.steps.filter(step => step.from <= from && step.to >= to && step.to > step.from);
      if (!active.length) contents.set('between', 1);
      for (const step of active) contents.set(step.content, (contents.get(step.content) ?? 0) + 1 / active.length);
    }
    result.push({ from, to, part, items, contents });
  }
  return result;
}

const sameShare = (a: Piece, b: Piece) => a.part === b.part && a.items.size === b.items.size &&
  [...a.items].every(([item, weight]) => b.items.get(item) === weight);

/** The piece an observation falls in: a call by its time, a notification only when its whole span has one part and one share. */
function placeOf(row: UsageObservation, parts: readonly Piece[], run: SplitRun): Piece | null {
  if (!row.time) return null;
  const at = Date.parse(row.time.at);
  if (row.unit === 'call' || row.time.since === null) {
    if (row.unit !== 'call' && row.time.since === null) return null;
    if (at < run.from || at > run.to) return null;
    return parts.find(piece => piece.from <= at && at < piece.to) ?? (at === run.to ? parts.at(-1) ?? null : null);
  }
  const since = Date.parse(row.time.since);
  if (since < run.from || at > run.to || since > at) return null;
  const spanned = parts.filter(piece => piece.to > since && piece.from < at || piece.from <= since && since < piece.to);
  return spanned.length && spanned.every(piece => sameShare(piece, spanned[0]!)) ? spanned[0]! : null;
}

/** An observation's content: its steps' contents shared equally, none for a call that ran no step; unknown without step IDs to read. */
function contentOf(row: UsageObservation, run: SplitRun): Map<WorkContent, number> | null {
  if (row.unit !== 'call') return null;
  const known = row.stepIds.flatMap(id => { const content = run.stepContent.get(id); return content ? [content] : []; });
  if (row.stepIds.length && known.length !== row.stepIds.length) return null;
  if (!known.length) return new Map([['between', 1]]);
  const result = new Map<WorkContent, number>();
  for (const content of known) result.set(content, (result.get(content) ?? 0) + 1 / known.length);
  return result;
}

/** Round fractional shares while preserving the sum, with input order breaking equal remainders. */
export function apportion(shares: readonly number[], total: number): number[] {
  const amounts = shares.map(Math.floor);
  const remaining = total - amounts.reduce((sum, amount) => sum + amount, 0);
  const ranked = shares.map((share, index) => ({ index, remainder: share - amounts[index]! }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of ranked.slice(0, Math.max(0, remaining))) amounts[index]!++;
  if (remaining < 0) for (const { index } of ranked.reverse().filter(({ index }) => amounts[index]! > 0).slice(0, -remaining)) amounts[index]!--;
  return amounts;
}

const cellKey = (part: WorkPart | null, content: WorkContent | null) => `${part}:${content}`;

/** Splits recorded use. Cap each counter independently within a Run, before combining Runs. */
export function splitWork(runs: readonly SplitRun[], eventsOf: (task: string) => readonly ChecklistEvent[]): Split {
  const cells = new Map<string, Cell>(), items = new Map<string, ItemCost>();
  const totals: Split['totals'] = { ms: 0, tokens: { input: allocation(), cacheRead: allocation(), cacheWrite: allocation(), output: allocation() },
    unknownRuns: 0, exceededRuns: 0, observedRuns: 0 };
  const histories = new Map<string, { ng: ReturnType<typeof ngTimeline>; events: readonly ChecklistEvent[] }>();
  const cell = (part: WorkPart | null, content: WorkContent | null) => {
    const key = cellKey(part, content);
    let found = cells.get(key);
    if (!found) cells.set(key, found = { part, content, ms: 0, tokens: counters() });
    return found;
  };
  const item = (task: string, number: number) => {
    const key = itemKey(task, number);
    let found = items.get(key);
    if (!found) items.set(key, found = { check: { ms: 0, tokens: 0 }, fix: { ms: 0, tokens: 0 }, outputChars: 0, shared: false });
    return found;
  };
  const give = (piece: Piece | null, contents: Map<WorkContent, number> | null, task: string, ms: number, tokens: TokenCounters) => {
    const part = piece?.part ?? null;
    const share = (content: WorkContent | null, weight: number) => {
      if (part === null && content === null && ms === 0) return;
      const target = cell(part, content);
      target.ms += ms * weight;
      for (const key of TOKEN_COUNTER_KEYS) target.tokens[key] += tokens[key] * weight;
    };
    if (contents) for (const [content, weight] of contents) share(content, weight);
    else share(null, 1);
    if (!piece || piece.part === 'work') return;
    for (const [number, weight] of piece.items) {
      const cost = item(task, number), into = piece.part === 'check' ? cost.check : cost.fix;
      into.ms += ms * weight;
      into.tokens += totalTokenCounters(tokens) * weight;
      if (weight < 1) cost.shared = true;
    }
  };
  for (const run of runs) {
    let history = histories.get(run.task);
    if (!history) {
      const events = eventsOf(run.task);
      histories.set(run.task, history = { events, ng: ngTimeline(events) });
    }
    const trials = trialsOf(history.events, run.id), parts = pieces(run, trials, history.ng);
    totals.ms += run.to - run.from;
    for (const piece of parts) give(piece, run.steps ? piece.contents : null, run.task, piece.to - piece.from, counters());
    for (const trial of trials) item(run.task, trial.item).outputChars += trial.outputChars;

    const evidence = run.usage.evidence ?? { observations: [], issues: [] };
    const reconciled = reconcileRunUsage(evidence, run.usage);
    if (run.usage.includesEarlier || !run.usage.run) totals.unknownRuns++;
    if (evidence.observations.some(row => row.scope === 'run' && row.final && TOKEN_COUNTER_KEYS.some(key => row.counters[key] !== null)))
      totals.observedRuns++;
    if (TOKEN_COUNTER_KEYS.some(key => reconciled[key].reason === 'observed_exceeds_total')) totals.exceededRuns++;

    const observed = evidence.observations.filter(row => row.scope === 'run' && row.final).map(row =>
      ({ row, piece: placeOf(row, parts, run), contents: contentOf(row, run), tokens: counters() }));
    for (const key of TOKEN_COUNTER_KEYS) {
      const { run: known, observed: measured } = reconciled[key], summary = totals.tokens[key];
      if (known !== null) summary.total += known;
      if (measured === null) { summary.unallocated += known ?? 0; continue; }
      const usable = known === null ? measured : Math.min(known, measured);
      const factor = measured > 0 ? usable / measured : 0;
      const amounts = apportion(observed.map(({ row }) => (row.counters[key] ?? 0) * factor), usable);
      let placed = 0;
      observed.forEach((entry, index) => {
        if (!entry.piece && !entry.contents) return;
        placed += amounts[index]!;
        entry.tokens[key] = amounts[index]!;
      });
      summary.placed += placed;
      if (known === null) {
        summary.unknownPlaced += placed;
        summary.unknownUnallocated += measured - placed;
      } else {
        summary.unallocated += known - placed;
        summary.observedExcess += measured - usable;
      }
    }
    for (const { piece, contents, tokens } of observed)
      if (totalTokenCounters(tokens)) give(piece, contents, run.task, 0, tokens);
  }
  const result = [...cells.values()].sort((a, b) => cellKey(a.part, a.content).localeCompare(cellKey(b.part, b.content)));
  const byPart = [...WORK_PARTS, null].map(part => result.filter(cell => cell.part === part));
  const roundCells = (total: number, value: (cell: Cell) => number, set: (cell: Cell, amount: number) => void) => {
    const partTotals = apportion(byPart.map(cells => cells.reduce((sum, cell) => sum + value(cell), 0)), total);
    byPart.forEach((cells, index) => {
      const amounts = apportion(cells.map(value), partTotals[index]!);
      cells.forEach((cell, index) => set(cell, amounts[index]!));
    });
  };
  roundCells(totals.ms, cell => cell.ms, (cell, value) => { cell.ms = value; });
  for (const key of TOKEN_COUNTER_KEYS)
    roundCells(totals.tokens[key].placed, cell => cell.tokens[key], (cell, value) => { cell.tokens[key] = value; });
  for (const part of ['check', 'fix'] as const) {
    const costs = [...items].sort(([a], [b]) => a.localeCompare(b)).map(([, cost]) => cost[part]);
    const partCells = result.filter(cell => cell.part === part);
    for (const metric of ['ms', 'tokens'] as const) {
      const amount = partCells.reduce((sum, cell) => sum + (metric === 'ms' ? cell.ms : totalTokenCounters(cell.tokens)), 0);
      const observed = costs.reduce((sum, cost) => sum + cost[metric], 0);
      const ratio = observed === 0 ? 0 : amount / observed;
      const allocated = apportion(costs.map(cost => cost[metric] * ratio), amount);
      costs.forEach((cost, index) => { cost[metric] = allocated[index]!; });
    }
  }
  return { cells: result.filter(cell => cell.ms || totalTokenCounters(cell.tokens)), items, totals };
}

/**
 * Shell commands that write files or the work folder (by their first line), the one list the repeat rules read: output
 * redirection (other than to /dev/null or another stream), tee, rm, mv, cp, sed -i, touch, mkdir, ln, chmod, truncate,
 * dd, patch, git commands that change the work folder, package installs, and interpreters run inline (which may write).
 */
const WRITING_COMMANDS: readonly RegExp[] = [
  // A redirection to a file, `>&file` and `&>file` included; not `2>&1`, `>&-` or /dev/null.
  /(?:^|[^=\-<>&])(?:&>>?|>>?)(?:&(?![0-9-]))?(?![&>=])(?!\s*\/dev\/null)/,
  /\b(?:tee|rm|rmdir|mv|cp|touch|mkdir|ln|chmod|chown|truncate|dd|patch|install|rsync|unzip|tar)\b/,
  /\bsed\b[^|;&]*\s-[a-zA-Z]*i/,
  /\bperl\b[^|;&]*\s-[a-zA-Z]*i/,
  // Global options (`-C <path>`, `-c <key=value>`, `--git-dir=…`) may come before the command.
  /\bgit(?:\s+-[Cc]\s+\S+|\s+--[\w-]+(?:=\S+)?)*\s+(?:commit|checkout|switch|restore|apply|am|reset|merge|rebase|pull|stash|cherry-pick|revert|add|rm|mv|clean|worktree|branch|tag|init|clone)\b/,
  /\b(?:pnpm|npm|yarn|pip3?|cargo|go)\s+(?:install|i|add|remove|update|get|build)\b/,
  /\b(?:python3?|node|ruby|perl|bash|sh|zsh)\s+(?:-[a-zA-Z]*[ce]\b|-\s*$|-\s*<<)/,
];
/**
 * Whether a step may have written: an edit, a command matching WRITING_COMMANDS, or one whose body (lines after its
 * first) is not read here. When it is not known, it counts as a write, so a repeat across it is no finding.
 */
export const stepMayWrite = (step: TraceStep) => step.kind === 'edit' ||
  step.kind === 'command' && (step.more > 0 || WRITING_COMMANDS.some(pattern => pattern.test(step.line)));

/** What a step did: a test the step journal names, a sub-agent or a request to another agent, a write (findings' rule), else a read. */
export function stepContent(step: TraceStep, tests: ReadonlySet<number>): WorkContent {
  const script = shellInput(undefined, step.tool, { text: step.line, omitted: step.more })?.script;
  if (tests.has(step.n) || script && isTestCommand(script)) return 'test';
  if (step.subagentSteps > 0 || DELEGATING_TOOLS.has(step.tool) || DELEGATING_COMMAND.test(step.line)) return 'delegate';
  return stepMayWrite(step) ? 'write' : 'read';
}
const DELEGATING_TOOLS: ReadonlySet<string> = new Set(['Task', 'Agent']);
const DELEGATING_COMMAND = /\balpacawork\s+(?:task\s+request|agent\s+assign)\b/;

export function recordedWorkSpan(record: RunRecord, now: number): { from: number; to: number } | null {
  const usage = runUsage(runUsageSource(record));
  return usage && { from: usage.started, to: usage.started + runUsageMs(usage, now) };
}

/** A traced Run as the split reads it, or null for one that did not run. */
export function splitRunOf(run: TraceRun, review: readonly ReviewItem[]): SplitRun | null {
  if (!run.workSpan) return null;
  const { from, to } = run.workSpan, tests = new Set(run.summary.tests.map(({ test }) => test.step));
  const stepContents = new Map((run.stepRecords ?? run.steps ?? []).map(step => [step.id, stepContent(step, tests)] as const));
  const steps = run.steps && run.steps.flatMap(step => step.inside === null && step.from !== null
    ? [{ id: step.id, from: Math.max(from, step.from), to: Math.min(to, step.to ?? to), content: stepContents.get(step.id)! }] : []);
  return { id: run.id, task: run.task, from, to, review, steps, stepContent: stepContents,
    usage: run.usage ?? { evidence: null, run: null, includesEarlier: false } };
}

export function stepTime(run: SplitRun): { total: number; read: number } {
  const split = splitWork([{ ...run, usage: { evidence: null, run: null, includesEarlier: false } }], () => []);
  return classifiedStepTime(split.cells);
}

export function classifiedStepTime(cells: readonly Cell[]): { total: number; read: number } {
  let total = 0, read = 0;
  for (const { content, ms } of cells) {
    if (content === null || content === 'between') continue;
    total += ms;
    if (content === 'read') read += ms;
  }
  return { total, read };
}

export function callContext(evidence: RunUsageEvidence | null) {
  let calls = 0, measuredCalls = 0, tokens = 0;
  for (const row of evidence?.observations ?? []) {
    if (row.unit !== 'call' || !row.final || row.scope !== 'run') continue;
    calls++;
    const { input, cacheRead, cacheWrite } = row.counters;
    if (input === null || cacheRead === null || cacheWrite === null) continue;
    measuredCalls++;
    tokens += input + cacheRead + cacheWrite;
  }
  return { calls, measuredCalls, tokens };
}

/** The split of the Runs of a trace that started in its window, whole, as `analysis trace` gives it. */
export function workSplit(records: TraceRecords, window: { from: number; to: number }): AnalysisWorkSplit {
  const runs = records.runs.flatMap(run => {
    if (!run.workSpan || run.workSpan.from < window.from || run.workSpan.from > window.to) return [];
    const split = splitRunOf(run, records.reviews?.get(run.id) ?? []);
    return split ? [split] : [];
  });
  const { cells, totals } = splitWork(runs, task => records.checklists?.get(task) ?? []);
  return {
    runs: { counted: runs.length, withSteps: runs.filter(run => run.steps !== null).length,
      observed: totals.observedRuns, unknownTotal: totals.unknownRuns, exceeded: totals.exceededRuns },
    checklist: records.tasks.some(task => records.checklists?.get(task.id)?.some(event =>
      event.kind === 'added' && event.detail.source.kind !== 'migration')),
    cells, ms: totals.ms, tokens: totals.tokens,
  };
}
