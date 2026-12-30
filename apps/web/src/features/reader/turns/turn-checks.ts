import { createContext, use, useEffect, useMemo } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { CheckStatus, TaskChecklistView } from "@alpacawork/contract";
import type { TaskHistoryDTO } from "@alpacawork/contract/control";
import type { TurnHead } from "@alpacawork/contract";
import { useHeldHistoryMarks, useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { turnResources, useKeptUp } from "@/data/turns";
import { CHECK_RANK, countedAs } from "@/components/ui/check-look";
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
export function useChecklistRead(taskId: string, last: string | undefined, { retryOnMount = true } = {}) {
  const root = useWorkspaceInfo(info => info.root);
  const ready = last !== undefined;
  const read = useQuery({ ...turnResources.checklist(root, taskId, last), retryOnMount });
  useKeptUp(read, read.data?.of, last, ready);
  return read;
}

/** All turn lists page through the same catalog, independently of the displayed History window. */
export function useTaskTurnIndex(taskId: string, enabled = true, includeTurn?: string) {
  const root = useWorkspaceInfo(info => info.root);
  const version = useHeldHistoryMarks(root, taskId).history;
  const active = enabled && !!taskId && version !== undefined;
  const query = useInfiniteQuery({ ...turnResources.index(root, taskId, version ?? "", includeTurn), enabled: active });
  useKeptUp(query, query.data?.pages[0]?.of, version, active);
  const hasIncluded = !includeTurn || (query.data?.pages.some(page => Object.hasOwn(page.turns, includeTurn)) ?? false);
  const checkedIncluded = !includeTurn || (query.data?.pages.some(page => page.included === includeTurn) ?? false);
  useEffect(() => {
    if (!active || !query.data || hasIncluded || checkedIncluded || !query.hasNextPage || query.isFetching || query.isFetchNextPageError) return;
    void query.fetchNextPage();
  }, [active, query.data, hasIncluded, checkedIncluded, query.hasNextPage, query.isFetching, query.isFetchNextPageError, query.fetchNextPage]);
  return query;
}

export function useTaskTurnChecks(taskId: string, focusedTurn?: string) {
  const root = useWorkspaceInfo(info => info.root);
  const history = useTaskHistory(root, taskId);
  const index = useTaskTurnIndex(taskId, true, focusedTurn);
  const focused = focusedTurn ? collectTurnHeads(history.data?.pages).get(focusedTurn) : undefined;
  const turns = useMemo(() => {
    const pages = index.data?.pages ?? [];
    return turnBoundaries(taskId, focusedTurn && focused && !pages.some(page => Object.hasOwn(page.turns, focusedTurn))
      ? [...pages, { turns: { [focusedTurn]: focused } }] : pages);
  }, [taskId, index.data, focused, focusedTurn]);
  const last = history.data?.pages[0]?.checklist;
  const checks = useChecklistRead(taskId, last);
  const checklist = last === undefined ? turns.length ? EMPTY_CHECKLIST : undefined : checks.data?.checklist;
  const failed = index.error ? index : history.error ? history : last !== undefined && checks.error ? checks : null;
  return {
    turns,
    checklist,
    historyLoading: history.isPending,
    checksLoading: history.isPending || (last !== undefined && checks.isPending),
    turnsLoading: index.isPending,
    failure: failed?.error,
    retry: index.isFetchNextPageError ? index.fetchNextPage : failed?.refetch,
    hasOlderTurns: !!index.hasNextPage,
    loadOlderTurns: index.fetchNextPage,
    loadingOlderTurns: index.isFetchingNextPage,
  };
}

/** The time a check is drawn as of: the record a request ended with (`at`), or now without it. */
export const asOf = (at?: string) => at === undefined ? Infinity : Date.parse(at);

/** The span of one turn: `[from, to]` when inclusive, `[from, to)` otherwise, and `[from, Infinity)` without `to`. */
export type TurnCheckSpan = { from: string; to?: string; inclusive?: boolean };

/** Why an existing check is in a turn: it was left open, reopened, or checked again. Added checks have `"added"`. */
export type TurnOriginKind = "added" | "reopened" | "carry-ng" | "carry-un" | "rechecked";

export type CheckSender = TaskChecklistView["senders"][string];

/** Resolves the Run sender recorded on an OK/NG verdict event, or null when unchecked or unrecorded. */
function senderForEvent(event: Event | null, senders: TaskChecklistView["senders"] | undefined): CheckSender | null {
  if (!event || (event.kind !== "ok" && event.kind !== "ng") || !event.run || !senders) return null;
  return senders[event.run] ?? null;
}

/** Who a check's row names: who is checking it now, else who sent the result it stands on. */
export const senderNow = (event: Event | null, checking: string | undefined, senders: TaskChecklistView["senders"] | undefined) =>
  (checking ? senders?.[checking] : undefined) ?? senderForEvent(event, senders);

/**
 * One active check in a turn, with the facts the turn view needs: its state at the end, before the turn, how it came
 * into the turn, its NG history in the span and up to the end, when its latest counted event stood, and who sent it.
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
  /** The Run checking it now, in the open-ended span only: one that has ended says nothing of now. */
  checking?: string;
  /** Who sent the result it stands on, or who is checking it now. */
  sender: CheckSender | null;
  latestAt: string | null;
  latestSeq: number;
  /** How long its results in the span took to reach: null when none has a recorded time, undefined without a result. */
  tookMs: number | null | undefined;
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
  /** By item, how long its results in the span took, as `TurnCheckEntry.tookMs` says it; a check set aside since is among them. */
  took: ReadonlyMap<string, number | null>;
  /** The recorded times in `took` together; null when none is recorded. */
  tookMs: number | null;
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

/** The recorded times together; null when none is recorded. */
export function totalMs(times: Iterable<number | null | undefined>): number | null {
  let total: number | null = null;
  for (const ms of times) if (typeof ms === "number") total = (total ?? 0) + ms;
  return total;
}

/** How long the results among these events took to reach, as `TurnCheckEntry.tookMs` says it. */
function resultsTook(events: readonly Event[]): number | null | undefined {
  const sent = events.filter((event): event is Sent => !event.uncounted && (event.kind === "ok" || event.kind === "ng"));
  return sent.length ? totalMs(sent.map(event => event.tookMs)) : undefined;
}

const withinEnd = (at: number, end: number, inclusive: boolean) => inclusive ? at <= end : at < end;

/** The state an item is drawn in from its last counted event: passed, sent back, or still to check. */
const entryStatus = (event: Event): "ok" | "ng" | "unchecked" =>
  event.kind === "ok" || event.kind === "ng" ? event.kind : "unchecked";

const beforeStatusOf = (event: Event | null): CheckStatus | null =>
  !event ? null : event.kind === "excluded" ? "excluded" : entryStatus(event);

const rankOf = ({ status, checking }: TurnCheckEntry) => CHECK_RANK[countedAs(status, checking)];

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
  const took = new Map<string, number | null>();
  const orders = new Map<string, number>();
  let order = 0;

  for (const group of list.groups) for (const item of group.items) {
    const itemOrder = order++;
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
    const tookMs = resultsTook(inSpan);
    if (tookMs !== undefined) took.set(item.id, tookMs);
    const endEvent = standingWithin(item, end, inclusive);
    if (!endEvent || endEvent.kind === "excluded") continue;
    const beforeEvent = standingWithin(item, start, false);
    const beforeStatus = beforeStatusOf(beforeEvent);
    const wasAddedHere = inSpan.some(event => event.kind === "added");
    const hadNgInSpan = inSpan.some(event => event.kind === "ng");
    const ngCountInSpan = inSpan.reduce((count, event) => count + Number(event.kind === "ng"), 0);
    const hadValidActivity = inSpan.some(event => event.kind === "reopened" || event.kind === "ok" || event.kind === "ng");
    const status = entryStatus(endEvent);
    const checking = bounded ? undefined : item.checking;
    const result = tries(item).find(each => each.event === endEvent) ?? null;
    const base = {
      item,
      status,
      beforeStatus,
      hadNgInSpan,
      ngCountInSpan,
      ngTotalByEnd,
      result,
      checking,
      sender: senderNow(result?.event ?? null, checking, list.senders),
      latestAt: endEvent.at,
      latestSeq: endEvent.seq,
      tookMs,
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
    rankOf(a) - rankOf(b) || (orders.get(a.item.id) ?? 0) - (orders.get(b.item.id) ?? 0));
  sortByState(added);
  sortByState(target);
  const active = [...target, ...added].sort((a, b) =>
    rankOf(a) - rankOf(b) || (orders.get(a.item.id) ?? 0) - (orders.get(b.item.id) ?? 0));
  return { from: span.from, at: span.to ?? null, kept, took, tookMs: totalMs(took.values()), ...divided(target, added, active) };
}

/** What a turn's checks are counted as, from its two sections; `active` is all of them. */
export function divided(target: TurnCheckEntry[], added: TurnCheckEntry[], active = [...target, ...added]) {
  const by = (status: TurnCheckEntry["status"]) => active.filter(entry => entry.status === status);
  return { target, added, active, ok: by("ok"), ng: by("ng"), unchecked: by("unchecked"), addedCount: added.length, targetCount: target.length, total: active.length };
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
 * The History window may include a focused turn beyond the currently loaded catalog pages.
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

/** The first heading that has words, rendered identically wherever a turn is listed. */
export function turnTitle(taskId: string, sources: readonly TurnHead["ask"][]) {
  for (const source of sources) {
    if (!source) continue;
    const title = recordHeading({
      note: source.noteTitle === undefined ? undefined : { title: source.noteTitle, description: null },
      text: (source.answer && answerLine(source.answer)) || source.text, taskId,
    });
    if (title) return title;
  }
  return "";
}

/** The catalog's canonical bounds and headings, newest first. */
export function turnBoundaries(taskId: string, pages: readonly Pick<TaskHistoryDTO, "turns">[]): TurnBoundary[] {
  return [...new Map(pages.flatMap(page => Object.entries(page.turns ?? {})))].map(([key, head]) => ({
    key, from: head.from, to: head.to, live: head.live, number: head.number,
    title: turnTitle(taskId, [head.waiting?.heading, head.result?.heading, head.ask]),
  })).sort((a, b) => b.number - a.number);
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

export type CheckTime = { item: Item; ms: number; turns: { number: number; ms: number }[]; earlierMs: number };
/**
 * How long each check took over the Task, longest first, and by turn; `earlierMs` is what the loaded turns do not hold.
 * A check set aside later still took its time, here as in its turn.
 * `unrecorded` are the checks with results but no recorded time. Null when no check has a recorded time.
 */
export function checkTimes(list: TaskChecklistView, turns: readonly TurnBoundary[]): { total: number; checks: CheckTime[]; unrecorded: Item[] } | null {
  const checks: CheckTime[] = [], unrecorded: Item[] = [];
  const indexed = buildTurnCheckIndex(list, turns).turns;
  for (const group of list.groups) for (const item of group.items) {
    const ms = resultsTook(item.events);
    if (ms === undefined) continue;
    if (ms === null) { unrecorded.push(item); continue; }
    const byTurn = indexed.flatMap(turn => {
      const took = turn.checks.took.get(item.id);
      return typeof took === "number" ? [{ number: turn.number, ms: took }] : [];
    });
    checks.push({ item, ms, turns: byTurn, earlierMs: ms - (totalMs(byTurn.map(turn => turn.ms)) ?? 0) });
  }
  const total = totalMs(checks.map(check => check.ms));
  return total === null ? null : { total, checks: checks.sort((a, b) => b.ms - a.ms), unrecorded };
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
