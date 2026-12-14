import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import type { HistoryRow } from "@/domain/history-rows";
import { dialogueRows, replyKey } from "@/domain/history-turns";
import { readerHistoryPosition } from "@/state/reader-position";
import { EVERYONE, type WorkOpen } from "./turns/TurnWork";
import type { LiveDisclosure } from "./turns/LiveWork";

/** The keys a turn's open work, detail rows, and live card disclosures are kept under among the rows' own. */
const WORK = "turn:", WORK_PART = "\n", WORK_ROW = "turn-row:", LIVE_PERSON = "live-person:", LIVE_MORE = "live-more:";
const EMPTY_ROW_STATES: ReadonlyMap<string, boolean> = new Map();
const EMPTY_OPEN_PEOPLE: ReadonlySet<string> = new Set();
const NOOP_SUBSCRIBE = () => () => {};

/** The records a row stands for: its own and the repeats folded under it. */
export const slipRecords = (row: HistoryRow) => [row.key, ...row.older.map(each => each.key)];

/**
 * Single owner of a ReportFeed's disclosure state (rows, reply slips, turn work, flow rows, and live card folds).
 * Kept outside FeedBody's React state so toggling one row notifies only the subscribed leaf rows without
 * re-rendering FeedDays, FeedDaySection, FeedTurnSection, or unrelated rows.
 */
export class FeedChosenStore {
  readonly taskId: string;
  private map: Map<string, boolean>;
  private workOpenCache = new Map<string, WorkOpen | false>();
  private rowStatesCache = new Map<string, ReadonlyMap<string, boolean>>();
  private openPeopleCache = new Map<string, ReadonlySet<string>>();
  private listeners = new Set<() => void>();

  constructor(taskId: string) {
    this.taskId = taskId;
    this.map = new Map(Object.entries(readerHistoryPosition(taskId)?.rows ?? {}));
    this.rebuildTurnCaches();
  }

  private rebuildTurnCaches() {
    this.workOpenCache.clear();
    this.rowStatesCache.clear();
    this.openPeopleCache.clear();
    const rowGroups = new Map<string, Map<string, boolean>>();
    const peopleGroups = new Map<string, Set<string>>();
    for (const [key, on] of this.map) {
      if (key.startsWith(WORK)) {
        const [turn, what] = key.slice(WORK.length).split(WORK_PART);
        if (turn !== undefined) this.workOpenCache.set(turn, on ? what! : false);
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
    for (const [turn, group] of rowGroups) this.rowStatesCache.set(turn, group);
    for (const [turn, set] of peopleGroups) this.openPeopleCache.set(turn, set);
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  snapshot = (): ReadonlyMap<string, boolean> => this.map;

  rowChosen = (key: string): boolean | undefined => this.map.get(key);

  slipsOpen = (handed: readonly HistoryRow[]): string => {
    if (!handed.length) return "";
    let result = "";
    for (const each of handed) {
      if (this.map.get(each.key) || each.older.some(item => this.map.get(item.key))) {
        result = result ? `${result} ${each.key}` : each.key;
      }
    }
    return result;
  };

  workOpen = (turnKey: string): WorkOpen | false | undefined => this.workOpenCache.get(turnKey);

  rowStates = (turnKey: string): ReadonlyMap<string, boolean> => this.rowStatesCache.get(turnKey) ?? EMPTY_ROW_STATES;

  openPeople = (turnKey: string): ReadonlySet<string> => this.openPeopleCache.get(turnKey) ?? EMPTY_OPEN_PEOPLE;

  moreDone = (turnKey: string): boolean => this.map.get(`${LIVE_MORE}${turnKey}`) === true;

  toggleRow = (key: string, wasOpen: boolean) => {
    const next = !wasOpen;
    if (this.map.get(key) === next) return;
    this.map = new Map(this.map).set(key, next);
    this.emit();
  };

  /**
   * The rows a record named by the URL or a jump opens: its own, and a dialogue's reply too, which stands on its own row
   * over your words (dialogueRows) and is what the dialogue is read for. Already open (pressed open, which names it too),
   * the record leaves its reply as it is.
   */
  openRow = (row: HistoryRow) => {
    if (this.map.get(row.key)) return;
    const next = new Map(this.map);
    next.set(row.key, true);
    if (dialogueRows(row)) next.set(replyKey(row.key), true);
    this.map = next;
    this.emit();
  };

  toggleSlip = (records: readonly string[], wasOpen: boolean) => {
    const next = new Map(this.map);
    let changed = false;
    if (wasOpen) {
      for (const key of records) {
        if (next.has(key) && next.get(key) !== false) {
          next.set(key, false);
          changed = true;
        }
      }
    } else if (records[0] && next.get(records[0]) !== true) {
      next.set(records[0], true);
      changed = true;
    }
    if (!changed) return;
    this.map = next;
    this.emit();
  };

  openWork = (turn: string, what: WorkOpen) => {
    const prefix = `${WORK}${turn}${WORK_PART}`;
    const next = new Map<string, boolean>();
    for (const [key, value] of this.map) {
      if (!key.startsWith(prefix)) next.set(key, value);
    }
    if (what !== null) {
      next.set(`${prefix}${what}`, true);
      this.workOpenCache.set(turn, what);
    } else {
      next.set(`${prefix}${EVERYONE}`, false);
      this.workOpenCache.set(turn, false);
    }
    this.map = next;
    this.emit();
  };

  ensureWorkOpen = (turn: string) => {
    const key = `${WORK}${turn}${WORK_PART}${EVERYONE}`;
    if (this.map.get(key)) return;
    const next = new Map(this.map);
    next.set(key, true);
    this.workOpenCache.set(turn, EVERYONE);
    this.map = next;
    this.emit();
  };

  setFlowRowOpen = (turn: string, rowKey: string, open: boolean) => {
    const full = `${WORK_ROW}${turn}${WORK_PART}${rowKey}`;
    const workKey = `${WORK}${turn}${WORK_PART}${EVERYONE}`;
    if (this.map.get(full) === open && (open || this.map.get(workKey) !== undefined)) return;
    const next = new Map(this.map);
    next.set(full, open);
    const nextRows = new Map(this.rowStatesCache.get(turn));
    nextRows.set(rowKey, open);
    this.rowStatesCache.set(turn, nextRows);
    // Closing an individual row inside an open TurnWork keeps TurnWork itself open until the user explicitly folds it.
    if (!open && next.get(workKey) === undefined) {
      next.set(workKey, true);
      this.workOpenCache.set(turn, EVERYONE);
    }
    if (open && next.get(workKey) === false) {
      next.delete(workKey);
      this.workOpenCache.delete(turn);
    }
    this.map = next;
    this.emit();
  };

  toggleLivePerson = (turnKey: string, person: string) => {
    const full = `${LIVE_PERSON}${turnKey}${WORK_PART}${person}`;
    const workKey = `${WORK}${turnKey}${WORK_PART}${EVERYONE}`;
    const next = new Map(this.map);
    const nextPeople = new Set(this.openPeopleCache.get(turnKey));
    if (next.get(full)) {
      next.delete(full);
      nextPeople.delete(person);
    } else {
      next.set(full, true);
      nextPeople.add(person);
      if (next.get(workKey) === false) {
        next.delete(workKey);
        this.workOpenCache.delete(turnKey);
      }
    }
    if (nextPeople.size) this.openPeopleCache.set(turnKey, nextPeople);
    else this.openPeopleCache.delete(turnKey);
    this.map = next;
    this.emit();
  };

  toggleLiveReport = (turnKey: string, reportKey: string, person: string, currentlyOpen: boolean) => {
    const full = `${WORK_ROW}${turnKey}${WORK_PART}${reportKey}`;
    const personFull = `${LIVE_PERSON}${turnKey}${WORK_PART}${person}`;
    const workKey = `${WORK}${turnKey}${WORK_PART}${EVERYONE}`;
    const next = new Map(this.map);
    const nextRows = new Map(this.rowStatesCache.get(turnKey));
    const nextPeople = new Set(this.openPeopleCache.get(turnKey));
    if (currentlyOpen) {
      next.set(full, false);
      nextRows.set(reportKey, false);
      next.delete(personFull);
      nextPeople.delete(person);
    } else {
      next.set(full, true);
      nextRows.set(reportKey, true);
      next.set(personFull, true);
      nextPeople.add(person);
      if (next.get(workKey) === false) {
        next.delete(workKey);
        this.workOpenCache.delete(turnKey);
      }
    }
    this.rowStatesCache.set(turnKey, nextRows);
    if (nextPeople.size) this.openPeopleCache.set(turnKey, nextPeople);
    else this.openPeopleCache.delete(turnKey);
    this.map = next;
    this.emit();
  };

  toggleLiveMoreDone = (turnKey: string) => {
    const full = `${LIVE_MORE}${turnKey}`;
    const next = new Map(this.map);
    if (next.get(full)) next.delete(full);
    else next.set(full, true);
    this.map = next;
    this.emit();
  };
}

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
  const openPeople = useSyncExternalStore(store.subscribe, () => store.openPeople(key));
  const rowStates = useSyncExternalStore(store.subscribe, () => store.rowStates(key));
  const moreDone = useSyncExternalStore(store.subscribe, () => store.moreDone(key));
  return useMemo((): LiveDisclosure => ({
    people: (requested: string) => (requested === key ? openPeople : store.openPeople(requested)),
    togglePerson: store.toggleLivePerson,
    rowStates: (requested: string) => (requested === key ? rowStates : store.rowStates(requested)),
    toggleReport: store.toggleLiveReport,
    moreDone: (requested: string) => (requested === key ? moreDone : store.moreDone(requested)),
    toggleMoreDone: store.toggleLiveMoreDone,
  }), [store, key, openPeople, rowStates, moreDone]);
}
