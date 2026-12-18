import { createContext, use, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CheckStatus, TaskChecklistView } from "@alpacawork/contract";
import type { TaskHistoryDTO } from "@alpacawork/contract/control";
import type { TurnHead } from "@alpacawork/contract";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { turnResources, useKeptUp } from "@/data/turns";
import { answerLine } from "@/domain/history-rows";
import { recordHeading } from "@/domain/report-labels";

type Item = TaskChecklistView["groups"][number]["items"][number];
type Event = Item["events"][number];
type Sent = Extract<Event, { kind: "ok" | "ng" }>;

/** Empty checklist view for turns in tasks that have not added any checklist items yet. */
export const EMPTY_CHECKLIST: TaskChecklistView = {
  summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 },
  senders: {},
  groups: [],
};

/**
 * The Task's checklist as History last read it, for the records that tell what a request checked. null: History says
 * it has one, still being read (the records keep the room of what they will say of it); undefined: none, or not to be had.
 */
export const ChecklistOf = createContext<TaskChecklistView | null | undefined>(undefined);

/**
 * The Task's checklist as History reads it, kept up to `last` (the checklist's last event History says); not read
 * before History says it has one. Its line over History and the records that tell what a request checked share it.
 */
export function useChecklistRead(taskId: string, last: string | undefined) {
  const root = useWorkspaceInfo(info => info.root);
  const ready = last !== undefined;
  const read = useQuery({ ...turnResources.checklist(root, taskId, last ?? ""), enabled: ready });
  useKeptUp(read, read.data?.of, last, ready);
  return read;
}

/** Overview and the Turns tab read the same history pages and checklist revision. */
export function useTaskTurnChecks(taskId: string) {
  const root = useWorkspaceInfo(info => info.root);
  const history = useTaskHistory(root, taskId);
  const pages = history.data?.pages;
  const turns = useMemo(() => turnBoundaries(pages), [pages]);
  const last = pages?.[0]?.checklist;
  const checks = useChecklistRead(taskId, last);
  const hasOlderTurns = !!history.hasNextPage;
  const checklist = last === undefined
    ? turns.length || hasOlderTurns ? EMPTY_CHECKLIST : undefined
    : checks.data?.checklist;
  const failed = history.error ? history : last !== undefined && checks.error ? checks : null;
  return {
    turns,
    checklist,
    checksLoading: history.isPending || (last !== undefined && checks.isPending),
    failure: failed?.error,
    retry: history.error && history.isFetchNextPageError ? history.fetchNextPage : failed?.refetch,
    hasOlderTurns,
    loadOlderTurns: history.fetchNextPage,
    loadingOlderTurns: history.isFetchingNextPage,
  };
}

/** The time a check is drawn as of: the record a request ended with (`at`), or now without it. */
export const asOf = (at?: string) => at === undefined ? Infinity : Date.parse(at);

/** The span of one turn: `[from, to]` when inclusive, `[from, to)` otherwise, and `[from, Infinity)` without `to`. */
export type TurnCheckSpan = { from: string; to?: string; inclusive?: boolean };

/** Why an existing check is in a turn: it was left open, reopened, or checked again. Added checks have `"added"`. */
export type TurnOriginKind = "added" | "reopened" | "carry-ng" | "carry-un" | "rechecked";

/**
 * One active check in a turn, with the facts the turn view needs: its state at the end, before the turn, how it came
 * into the turn, its NG history in the span and up to the end, and when its latest counted event stood.
 */
export type TurnCheckEntry = {
  item: Item;
  status: "ok" | "ng" | "unchecked";
  beforeStatus: CheckStatus | null;
  origin: "target" | "added";
  originKind: TurnOriginKind;
  hadNgInSpan: boolean;
  ngCountInSpan: number;
  ngTotalByEnd: number;
  /** Which of the item's results stands at the end (as `tries` numbers them, "3rd: NG"); null while none does. */
  result: Try | null;
  latestAt: string | null;
  latestSeq: number;
};

/**
 * One turn's checks, split into mutually exclusive origins: added in the span, targeted by the span, and already
 * passed before it. `active` is added and targeted together (what changed or had to change in this turn).
 */
export type TurnChecks = {
  from: string;
  at: string | null;
  target: TurnCheckEntry[];
  added: TurnCheckEntry[];
  active: TurnCheckEntry[];
  kept: Item[];
  ok: TurnCheckEntry[];
  ng: TurnCheckEntry[];
  unchecked: TurnCheckEntry[];
  addedCount: number;
  targetCount: number;
  total: number;
};

function standingWithin(item: Item, bound: number, inclusive: boolean): Event | null {
  let found: Event | null = null;
  for (const event of item.events) {
    const at = Date.parse(event.at);
    if (at > bound || (!inclusive && at === bound)) break;
    if (!event.uncounted) found = event;
  }
  return found;
}

const withinEnd = (at: number, end: number, inclusive: boolean) => inclusive ? at <= end : at < end;

/** The state an item is drawn in from its last counted event: passed, sent back, or still to check. */
const entryStatus = (event: Event): "ok" | "ng" | "unchecked" =>
  event.kind === "ok" || event.kind === "ng" ? event.kind : "unchecked";

const beforeStatusOf = (event: Event | null): CheckStatus | null =>
  !event ? null : event.kind === "excluded" ? "excluded" : entryStatus(event);

const RANK = { ng: 0, unchecked: 1, ok: 2 } as const;

/**
 * The checks of one turn span, in strictly exclusive groups: added in it, targeted by it, or kept from before it.
 * Uncouned events change nothing; excluded items and items added after the span are out of it. The span is inclusive
 * at its end by default, and half-open when `inclusive` is false.
 */
export function turnChecks(list: TaskChecklistView, span: TurnCheckSpan): TurnChecks {
  const start = Date.parse(span.from);
  const bounded = span.to !== undefined;
  const end = bounded ? Date.parse(span.to!) : Infinity;
  const inclusive = bounded ? span.inclusive === true : true;
  const added: TurnCheckEntry[] = [];
  const target: TurnCheckEntry[] = [];
  const kept: Item[] = [];
  const orders = new Map<string, number>();
  let order = 0;

  for (const group of list.groups) for (const item of group.items) {
    const itemOrder = order++;
    const endEvent = standingWithin(item, end, inclusive);
    if (!endEvent || endEvent.kind === "excluded") continue;
    const beforeEvent = standingWithin(item, start, false);
    const beforeStatus = beforeStatusOf(beforeEvent);
    const inSpan: Event[] = [];
    let ngTotalByEnd = 0;
    for (const event of item.events) {
      if (event.uncounted) continue;
      const at = Date.parse(event.at);
      if (withinEnd(at, end, inclusive) && event.kind === "ng") ngTotalByEnd++;
      if (at < start) continue;
      if (bounded && !withinEnd(at, end, inclusive)) continue;
      inSpan.push(event);
    }
    const wasAddedHere = inSpan.some(event => event.kind === "added");
    const hadNgInSpan = inSpan.some(event => event.kind === "ng");
    const ngCountInSpan = inSpan.reduce((count, event) => count + Number(event.kind === "ng"), 0);
    const hadValidActivity = inSpan.some(event => event.kind === "reopened" || event.kind === "ok" || event.kind === "ng");
    const status = entryStatus(endEvent);
    const base = {
      item,
      status,
      beforeStatus,
      hadNgInSpan,
      ngCountInSpan,
      ngTotalByEnd,
      result: tries(item).find(each => each.event === endEvent) ?? null,
      latestAt: endEvent.at,
      latestSeq: endEvent.seq,
    };

    if (wasAddedHere) {
      added.push({ ...base, origin: "added", originKind: "added" });
      orders.set(item.id, itemOrder);
      continue;
    }
    if (beforeStatus === "ng" || beforeStatus === "unchecked" || hadValidActivity) {
      const originKind: TurnOriginKind = beforeStatus === "ng" ? "carry-ng"
        : beforeStatus === "unchecked" ? "carry-un"
        : inSpan.some(event => event.kind === "reopened") ? "reopened"
        : "rechecked";
      target.push({ ...base, origin: "target", originKind });
      orders.set(item.id, itemOrder);
      continue;
    }
    if (beforeStatus === "ok") kept.push(item);
  }

  const sortByState = (entries: TurnCheckEntry[]) => entries.sort((a, b) =>
    RANK[a.status] - RANK[b.status] || (orders.get(a.item.id) ?? 0) - (orders.get(b.item.id) ?? 0));
  sortByState(added);
  sortByState(target);
  const active = [...target, ...added].sort((a, b) =>
    RANK[a.status] - RANK[b.status] || (orders.get(a.item.id) ?? 0) - (orders.get(b.item.id) ?? 0));
  const ok = active.filter(entry => entry.status === "ok");
  const ng = active.filter(entry => entry.status === "ng");
  const unchecked = active.filter(entry => entry.status === "unchecked");
  return {
    from: span.from,
    at: span.to ?? null,
    target,
    added,
    active,
    kept,
    ok,
    ng,
    unchecked,
    addedCount: added.length,
    targetCount: target.length,
    total: active.length,
  };
}

/** One section's initial entries, with a representative OK when the section is cut short and has any OK. */
function representative(entries: readonly TurnCheckEntry[], cap: number): TurnCheckEntry[] {
  if (cap <= 0) return [];
  if (entries.length <= cap) return [...entries];
  const head = entries.slice(0, cap);
  if (head.some(entry => entry.status === "ok")) return head;
  const ok = entries.find(entry => entry.status === "ok");
  return ok ? [...head.slice(0, cap - 1), ok] : head;
}

export type InitialTurnChecks = { target: TurnCheckEntry[]; added: TurnCheckEntry[]; hiddenCount: number };

/**
 * The entries a turn opens with under `cap`: all when they fit; otherwise both origin sections share the room, and
 * every section that has an OK shows a representative one, so progress and unresolved work both stay visible.
 */
export function selectInitialEntries(checks: TurnChecks, cap: number): InitialTurnChecks {
  const limit = Math.max(0, Math.floor(cap));
  if (checks.total <= limit) return { target: checks.target, added: checks.added, hiddenCount: 0 };
  const both = checks.target.length > 0 && checks.added.length > 0;
  if (!both) {
    const list = checks.target.length ? checks.target : checks.added;
    const shown = representative(list, limit);
    return { target: list === checks.target ? shown : [], added: list === checks.added ? shown : [], hiddenCount: checks.total - shown.length };
  }
  const half = Math.floor(limit / 2);
  let targetCap = Math.min(checks.target.length, limit - half);
  let addedCap = Math.min(checks.added.length, limit - targetCap);
  if (targetCap + addedCap < limit) {
    const spare = limit - (targetCap + addedCap);
    if (checks.target.length > targetCap) targetCap = Math.min(checks.target.length, targetCap + spare);
    else addedCap = Math.min(checks.added.length, addedCap + spare);
  }
  if (limit >= 2) {
    if (targetCap === 0) targetCap = 1;
    if (addedCap === 0) addedCap = 1;
    if (targetCap + addedCap > limit) {
      if (targetCap > addedCap) targetCap = limit - addedCap;
      else addedCap = limit - targetCap;
    }
  }
  const target = representative(checks.target, targetCap);
  const added = representative(checks.added, addedCap);
  return { target, added, hiddenCount: checks.total - target.length - added.length };
}

/**
 * The half-open checklist span `[from, to)` for a server `TurnHead` (open-ended only when `head.to === null`,
 * independent of whether the turn is still live).
 */
export function turnHeadSpan(head: Pick<TurnHead, "from" | "to">): TurnCheckSpan {
  return head.to === null ? { from: head.from } : { from: head.from, to: head.to, inclusive: false };
}

/**
 * One turn boundary drawn from History pages: its key, inclusive start, exclusive end from the server's `TurnHead.to`
 * (null only when the server leaves the turn open-ended, independent of `live`), whether it is still live, and its
 * 1-based number once every older turn is loaded.
 */
export type TurnBoundary = {
  key: string;
  from: string;
  to: string | null;
  live: boolean;
  number: number;
  title: string;
};

/**
 * The one place that collects TurnHead records from loaded History pages and merges the live working turn's head.
 * Both History rendering and Overview turn lists read heads through this function so neither drifts.
 */
export function collectTurnHeads(pages: readonly TaskHistoryDTO[] | undefined): Map<string, TurnHead> {
  const heads = new Map<string, TurnHead>();
  for (const page of pages ?? []) {
    for (const [key, head] of Object.entries(page.turns ?? {})) heads.set(key, head);
  }
  const live = pages?.[0]?.live;
  if (live) heads.set(live.key, live.head);
  return heads;
}

type TitleRecord = TaskHistoryDTO["events"][number];

function turnTitleRecords(pages: readonly TaskHistoryDTO[] | undefined) {
  const byTurn = new Map<string, { waiting?: TitleRecord; result?: TitleRecord; ask?: TitleRecord }>();
  // History pages and their events run newest first. Take the latest wait or result and the earliest ask.
  for (const page of pages ?? []) for (const event of page.events) {
    const turn = event.turn;
    if (!turn || event.fromChild) continue;
    const waiting = event.open && (event.kind === "review" || event.kind === "question");
    const result = turn.part === "result";
    const ask = turn.part === "ask" && (event.kind === "dialogue" || event.kind === "request" || event.kind === "answer");
    if (!waiting && !result && !ask) continue;
    const records = byTurn.get(turn.key) ?? {};
    if (waiting) records.waiting ??= event;
    if (result) records.result ??= event;
    if (ask) records.ask = event;
    byTurn.set(turn.key, records);
  }
  return byTurn;
}

/**
 * The loaded History's turn boundaries, newest first, preserving each turn's server-provided end (`head.to`)
 * and canonical 1-based number (`head.number`) regardless of `live` or unloaded older pages.
 */
export function turnBoundaries(pages: readonly TaskHistoryDTO[] | undefined): TurnBoundary[] {
  const heads = collectTurnHeads(pages);
  const liveKey = pages?.[0]?.live?.key;
  const records = turnTitleRecords(pages);
  const heading = (event: TitleRecord | undefined) => {
    if (!event) return "";
    const text = event.kind === "answer"
      ? answerLine(event.quote || event.answerText || event.summary) || event.title
      : event.title;
    return recordHeading({ note: event.note, text, taskId: event.taskId });
  };
  const ordered = [...heads.entries()]
    .map(([key, head]) => ({ key, head }))
    .sort((a, b) => b.head.number - a.head.number || Date.parse(b.head.from) - Date.parse(a.head.from) || a.key.localeCompare(b.key));
  return ordered.map(({ key, head }) => {
    const source = records.get(key);
    return {
      key,
      from: head.from,
      to: head.to,
      live: head.live || key === liveKey,
      number: head.number,
      title: heading(source?.waiting) || heading(source?.result) || heading(source?.ask),
    };
  });
}

export type IndexedTurn = TurnBoundary & { checks: TurnChecks };
export type TurnCheckIndex = { turns: IndexedTurn[]; earlier: Item[] };

/**
 * Each loaded turn's checks, newest first, and the non-excluded items that appear in no loaded turn's active checks.
 * Every turn is read through `turnHeadSpan` using its server-provided `[from, to)` span.
 */
export function buildTurnCheckIndex(list: TaskChecklistView, turns: readonly TurnBoundary[]): TurnCheckIndex {
  const indexed: IndexedTurn[] = turns.map(turn => ({
    ...turn,
    checks: turnChecks(list, turnHeadSpan(turn)),
  }));
  const activeIds = new Set<string>();
  for (const turn of indexed) for (const entry of turn.checks.active) activeIds.add(entry.item.id);
  const earlier: Item[] = [];
  for (const group of list.groups) {
    for (const item of group.items) {
      const latest = standingAt(item);
      if (latest?.kind !== "excluded" && !activeIds.has(item.id)) earlier.push(item);
    }
  }
  return { turns: indexed, earlier };
}

/**
 * One result that counted on an item: which it was (`n`, from 1, as the item's checks came), and which round of checking
 * it came in (a reopen starts the next one, so each new version is checked again).
 */
export type Try = { event: Sent; n: number; round: number };
/** Every result that counted on an item, oldest first. One the server did not count changed nothing and is not among them. */
export function tries(item: Item): Try[] {
  const found: Try[] = [];
  let round = 0;
  for (const event of item.events) {
    if (event.uncounted) continue;
    if (event.kind === "reopened") round++;
    else if (event.kind === "ok" || event.kind === "ng") found.push({ event, n: found.length + 1, round });
  }
  return found;
}

/** One result sent to an item, and how many times in a row: "NG ×2". */
export type Run = { kind: Sent["kind"]; n: number };
/** The results an item had by `at` (inclusive; all, without it), oldest first, each run of one result as one: NG, NG, OK is NG ×2 then OK. */
export function resultRuns(item: Item, at?: string): Run[] {
  const until = asOf(at), runs: Run[] = [];
  for (const { event } of tries(item)) {
    if (Date.parse(event.at) > until) break;
    const last = runs.at(-1);
    if (last?.kind === event.kind) last.n++;
    else runs.push({ kind: event.kind, n: 1 });
  }
  return runs;
}

/** The event in effect on an item at `at` (inclusive; now, without it): its last one then that counted. */
export function standingAt(item: Item, at?: string): Event | null {
  return standingWithin(item, asOf(at), true);
}

/** Only the record that ended a request reads its checks and reserves room for the count during the read. */
export function useTurnChecks(span: TurnCheckSpan | null) {
  const list = span ? use(ChecklistOf) : undefined;
  const from = span?.from, to = span?.to, inclusive = span?.inclusive;
  const checks = useMemo(
    () => list && from !== undefined ? turnChecks(list, to === undefined ? { from } : { from, to, inclusive }) : null,
    [list, from, to, inclusive],
  );
  return { checks, checksHeld: list === null };
}
