import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import type { HistoryRow } from "@/domain/history-rows";
import { dialogueRows, replyKey } from "@/domain/history-turns";
import { readerHistoryPosition } from "@/state/reader-position";
import { EVERYONE, type WorkOpen } from "./turns/TurnWork";
import type { LiveDisclosure } from "./turns/LiveWork";

/** The keys a turn's open work, detail rows, and live card disclosures are kept under among the rows' own. */
const TURN_CHECKS = "turn-checks:";
const WORK = "turn:", WORK_PART = "\n", WORK_ROW = "turn-row:", LIVE_PERSON = "live-person:", LIVE_MORE = "live-more:";
const EMPTY_ROW_STATES: ReadonlyMap<string, boolean> = new Map();
const EMPTY_OPEN_PEOPLE: ReadonlySet<string> = new Set();
const NOOP_SUBSCRIBE = () => () => {};

const sameMap = (a: ReadonlyMap<string, boolean> | undefined, b: ReadonlyMap<string, boolean>) => {
  if (a === b) return true;
  if (!a || a.size !== b.size) return false;
  for (const [key, value] of b) if (a.get(key) !== value) return false;
  return true;
};

const sameSet = (a: ReadonlySet<string> | undefined, b: ReadonlySet<string>) => {
  if (a === b) return true;
  if (!a || a.size !== b.size) return false;
  for (const value of b) if (!a.has(value)) return false;
  return true;
};

/** The records a row stands for: its own and the repeats folded under it. */
export const slipRecords = (row: HistoryRow) => [row.key, ...row.older.map(each => each.key)];

/** Whether a row or repeat record is explicitly opened in `chosen`. */
export const isRowOpened = (chosen: ReadonlyMap<string, boolean>, key: string): boolean => chosen.get(key) === true;

/** Groups a reply's handed rows by target task id in appearance order. */
export function groupReplySlips(handed: readonly HistoryRow[]): Map<string, HistoryRow[]> {
  const slips = new Map<string, HistoryRow[]>();
  for (const each of handed) {
    const group = slips.get(each.report.taskId);
    if (group) group.push(each);
    else slips.set(each.report.taskId, [each]);
  }
  return slips;
}

/**
 * The reply slip groups in `handed` that stand open under `chosen`, in appearance order.
 * Single owner shared by ReplySlips rendering (`FeedChosenStore.slipsOpen`) and History window protection.
 */
export function openSlips(handed: readonly HistoryRow[], chosen: ReadonlyMap<string, boolean>): [string, HistoryRow[]][] {
  if (!handed.length || !chosen.size) return [];
  const open: [string, HistoryRow[]][] = [];
  for (const [taskId, slipRows] of groupReplySlips(handed)) {
    if (slipRows.some(each => slipRecords(each).some(key => isRowOpened(chosen, key)))) {
      open.push([taskId, slipRows]);
    }
  }
  return open;
}

/**
 * Single owner of a ReportFeed's disclosure state (rows, reply slips, turn work, flow rows, and live card folds).
 * `map` is the sole canonical writable source; per-turn views are derived from `map` and reuse unchanged Map/Set
 * references so toggling one row notifies only the subscribed leaf rows without re-rendering FeedDays, FeedDaySection,
 * FeedTurnSection, or unrelated turns.
 */
export class FeedChosenStore {
  readonly taskId: string;
  private map: Map<string, boolean>;
  private derivedFor: Map<string, boolean> | null = null;
  private workOpenCache = new Map<string, WorkOpen | false>();
  private rowStatesCache = new Map<string, ReadonlyMap<string, boolean>>();
  private openPeopleCache = new Map<string, ReadonlySet<string>>();
  private listeners = new Set<() => void>();

  constructor(taskId: string) {
    this.taskId = taskId;
    this.map = new Map(Object.entries(readerHistoryPosition(taskId)?.rows ?? {}));
  }

  private ensureDerived() {
    if (this.derivedFor === this.map) return;
    const nextWorkOpen = new Map<string, WorkOpen | false>();
    const rowGroups = new Map<string, Map<string, boolean>>();
    const peopleGroups = new Map<string, Set<string>>();
    for (const [key, on] of this.map) {
      if (key.startsWith(WORK)) {
        const [turn, what] = key.slice(WORK.length).split(WORK_PART);
        if (turn !== undefined) nextWorkOpen.set(turn, on ? what! : false);
      } else if (key.startsWith(WORK_ROW)) {
        const rest = key.slice(WORK_ROW.length);
        const sep = rest.indexOf(WORK_PART);
        if (sep < 0) continue;
        const turn = rest.slice(0, sep), rowKey = rest.slice(sep + WORK_PART.length);
        let group = rowGroups.get(turn);
        if (!group) rowGroups.set(turn, group = new Map());
        group.set(rowKey, on);
      } else if (on && key.startsWith(LIVE_PERSON)) {
        const rest = key.slice(LIVE_PERSON.length);
        const sep = rest.indexOf(WORK_PART);
        if (sep < 0) continue;
        const turn = rest.slice(0, sep), person = rest.slice(sep + WORK_PART.length);
        let set = peopleGroups.get(turn);
        if (!set) peopleGroups.set(turn, set = new Set());
        set.add(person);
      }
    }
    const nextRowStates = new Map<string, ReadonlyMap<string, boolean>>();
    for (const [turn, group] of rowGroups) {
      const prev = this.rowStatesCache.get(turn);
      nextRowStates.set(turn, sameMap(prev, group) ? prev! : group);
    }
    const nextOpenPeople = new Map<string, ReadonlySet<string>>();
    for (const [turn, set] of peopleGroups) {
      const prev = this.openPeopleCache.get(turn);
      nextOpenPeople.set(turn, sameSet(prev, set) ? prev! : set);
    }
    this.workOpenCache = nextWorkOpen;
    this.rowStatesCache = nextRowStates;
    this.openPeopleCache = nextOpenPeople;
    this.derivedFor = this.map;
  }

  private commit(next: Map<string, boolean>) {
    this.map = next;
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  snapshot = (): ReadonlyMap<string, boolean> => this.map;

  rowChosen = (key: string): boolean | undefined => this.map.get(key);

  slipsOpen = (handed: readonly HistoryRow[]): string =>
    openSlips(handed, this.map).map(([taskId]) => taskId).join(" ");

  workOpen = (turnKey: string): WorkOpen | false | undefined => {
    this.ensureDerived();
    return this.workOpenCache.get(turnKey);
  };

  rowStates = (turnKey: string): ReadonlyMap<string, boolean> => {
    this.ensureDerived();
    return this.rowStatesCache.get(turnKey) ?? EMPTY_ROW_STATES;
  };

  openPeople = (turnKey: string): ReadonlySet<string> => {
    this.ensureDerived();
    return this.openPeopleCache.get(turnKey) ?? EMPTY_OPEN_PEOPLE;
  };

  moreDone = (turnKey: string): boolean => this.map.get(`${LIVE_MORE}${turnKey}`) === true;

  private choose = (key: string, open: boolean) => {
    if (this.map.get(key) === open) return;
    this.commit(new Map(this.map).set(key, open));
  };

  toggleRow = (key: string, wasOpen: boolean) => this.choose(key, !wasOpen);

  turnChecksOpen = (turn: string): boolean | undefined => this.map.get(`${TURN_CHECKS}${turn}`);
  setTurnChecksOpen = (turn: string, open: boolean) => this.choose(`${TURN_CHECKS}${turn}`, open);

  /**
   * The rows a record named by the URL or a jump opens: its own, and a dialogue's reply too, which stands on its own row
   * over your words (dialogueRows) and is what the dialogue is read for. Already open (pressed open, which names it too),
   * the record leaves its reply as it is.
   */
  openRow = (row: HistoryRow) => {
    if (isRowOpened(this.map, row.key)) return;
    const next = new Map(this.map);
    next.set(row.key, true);
    if (dialogueRows(row)) next.set(replyKey(row.key), true);
    this.commit(next);
  };

  toggleSlip = (records: readonly string[], wasOpen: boolean) => {
    const next = new Map(this.map);
    let changed = false;
    if (wasOpen) {
      for (const key of records) {
        if (isRowOpened(next, key)) {
          next.set(key, false);
          changed = true;
        }
      }
    } else if (records[0] && !isRowOpened(next, records[0])) {
      next.set(records[0], true);
      changed = true;
    }
    if (!changed) return;
    this.commit(next);
  };

  openWork = (turn: string, what: WorkOpen) => {
    const prefix = `${WORK}${turn}${WORK_PART}`;
    const next = new Map<string, boolean>();
    for (const [key, value] of this.map) {
      if (!key.startsWith(prefix)) next.set(key, value);
    }
    if (what !== null) next.set(`${prefix}${what}`, true);
    else next.set(`${prefix}${EVERYONE}`, false);
    this.commit(next);
  };

  ensureWorkOpen = (turn: string) => {
    const key = `${WORK}${turn}${WORK_PART}${EVERYONE}`;
    if (this.map.get(key)) return;
    this.commit(new Map(this.map).set(key, true));
  };

  setFlowRowOpen = (turn: string, rowKey: string, open: boolean) => {
    const full = `${WORK_ROW}${turn}${WORK_PART}${rowKey}`;
    const workKey = `${WORK}${turn}${WORK_PART}${EVERYONE}`;
    if (this.map.get(full) === open && (open || this.map.get(workKey) !== undefined)) return;
    const next = new Map(this.map);
    next.set(full, open);
    // Closing an individual row inside an open TurnWork keeps TurnWork itself open until the user explicitly folds it.
    if (!open && next.get(workKey) === undefined) next.set(workKey, true);
    if (open && next.get(workKey) === false) next.delete(workKey);
    this.commit(next);
  };

  toggleLivePerson = (turnKey: string, person: string) => {
    const full = `${LIVE_PERSON}${turnKey}${WORK_PART}${person}`;
    const workKey = `${WORK}${turnKey}${WORK_PART}${EVERYONE}`;
    const next = new Map(this.map);
    if (next.get(full)) {
      next.delete(full);
    } else {
      next.set(full, true);
      if (next.get(workKey) === false) next.delete(workKey);
    }
    this.commit(next);
  };

  toggleLiveReport = (turnKey: string, reportKey: string, person: string, currentlyOpen: boolean) => {
    const full = `${WORK_ROW}${turnKey}${WORK_PART}${reportKey}`;
    const personFull = `${LIVE_PERSON}${turnKey}${WORK_PART}${person}`;
    const workKey = `${WORK}${turnKey}${WORK_PART}${EVERYONE}`;
    const next = new Map(this.map);
    if (currentlyOpen) {
      next.set(full, false);
      next.delete(personFull);
    } else {
      next.set(full, true);
      next.set(personFull, true);
      if (next.get(workKey) === false) next.delete(workKey);
    }
    this.commit(next);
  };

  toggleLiveMoreDone = (turnKey: string) => {
    const full = `${LIVE_MORE}${turnKey}`;
    const next = new Map(this.map);
    if (next.get(full)) next.delete(full);
    else next.set(full, true);
    this.commit(next);
  };
}

export const FeedTurnKey = createContext<string | null>(null);
export const FeedChosenContext = createContext<FeedChosenStore | null>(null);

export function useFeedChosenStore(): FeedChosenStore {
  const store = useContext(FeedChosenContext);
  if (!store) throw new Error("FeedChosenContext is required inside ReportFeed");
  return store;
}

export function useRowChosen(key: string): boolean | undefined {
  const store = useFeedChosenStore();
  return useSyncExternalStore(store.subscribe, () => store.rowChosen(key));
}

export function useReplySlipsOpen(handed: readonly HistoryRow[]): string {
  const store = useFeedChosenStore();
  const hasHanded = handed.length > 0;
  const subscribe = hasHanded ? store.subscribe : NOOP_SUBSCRIBE;
  const getSnapshot = useCallback(() => (hasHanded ? store.slipsOpen(handed) : ""), [store, hasHanded, handed]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

export function useTurnWorkChosen(turnKey: string | null) {
  const store = useFeedChosenStore();
  const subscribe = turnKey ? store.subscribe : NOOP_SUBSCRIBE;
  const workOpen = useSyncExternalStore(subscribe, () => (turnKey ? store.workOpen(turnKey) : undefined));
  const rowStates = useSyncExternalStore(subscribe, () => (turnKey ? store.rowStates(turnKey) : EMPTY_ROW_STATES));
  const openPeople = useSyncExternalStore(subscribe, () => (turnKey ? store.openPeople(turnKey) : EMPTY_OPEN_PEOPLE));
  return {
    open: typeof workOpen === "string" ? workOpen : null,
    explicitClosed: workOpen === false,
    rowStates,
    openPeople,
    openWork: store.openWork,
    setFlowRowOpen: store.setFlowRowOpen,
  };
}

/**
 * Subscribe a WorkingCard to only its own live turn's disclosures (open people, done report rows, and done overflow).
 * Toggling an unrelated History row never invalidates this object.
 */
export function useTurnLiveDisclosure(turnKey: string | null): LiveDisclosure {
  const store = useFeedChosenStore();
  // LiveWork keys an unattached working card under "" before its turn exists.
  const key = turnKey ?? "";
  const people = useSyncExternalStore(store.subscribe, () => store.openPeople(key));
  const rowStates = useSyncExternalStore(store.subscribe, () => store.rowStates(key));
  const moreDone = useSyncExternalStore(store.subscribe, () => store.moreDone(key));
  const togglePerson = useCallback((person: string) => store.toggleLivePerson(key, person), [store, key]);
  const toggleReport = useCallback((reportKey: string, person: string, currentlyOpen: boolean) => store.toggleLiveReport(key, reportKey, person, currentlyOpen), [store, key]);
  const toggleMoreDone = useCallback(() => store.toggleLiveMoreDone(key), [store, key]);
  return useMemo((): LiveDisclosure => ({
    people, togglePerson, rowStates, toggleReport, moreDone, toggleMoreDone,
  }), [people, togglePerson, rowStates, toggleReport, moreDone, toggleMoreDone]);
}
