import { useSyncExternalStore } from "react";
import type { PressedAt, Slot } from "@/features/inbox/tab-kinds";

/**
 * The browser's history has one writer and one order: every change of what the URL shows is an intent given
 * here (`navigate`), and only this module writes a step (`pushStep`, `replaceStep`), moves to one (`traverse`, `goBack`)
 * or tells a person's Back from the page's own move. The screen that shows the URL attaches itself (`attachScreen`,
 * state/bootstrap.ts): it makes an intent's changes into the URL (`change`) and shows the URL where the browser is
 * (`show`). One rule for every intent:
 * - Settled, it applies at once, and the URL and the screen are one when it returns.
 * - While the page's own move is under way (a surface's ×, `traverse`), intents wait in the order they came, each with
 *   what it was given, and apply once the browser is there, to what is shown there.
 * - One that acts on what the reader shows (`bound`: its ×, a tab, a row, the move on after an answer) does nothing
 *   when the reader shows another task by then; one naming where to go (a row, a reference, a link, a search, a setting)
 *   always applies.
 * - What it changes is a step of its own or written over the current one as the screen decides (`change`), unless the
 *   intent specifies how to write it (`write`).
 * - The move is there at the popstate that finds the browser on its entry (its key, by the Navigation API), whether
 *   the move's `finished` came before it or not; `finished` only says when the browser gave the move up. A popstate
 *   anywhere else is a person's own Back or Forward: where it went stands, the move and the intents waiting on it are
 *   dropped, and what is open for a moment closes (`onPersonMove`).
 */

/**
 * The part of the browser's Navigation API the page uses: the entry it stands on and those of this page it keeps, each
 * by its key, and a move to one by its key. Missing it (an old browser), the page has none of that to go by.
 */
type NavigationEntry = { key: string; url: string | null };
type Navigation = EventTarget & {
  canGoBack: boolean;
  canGoForward: boolean;
  currentEntry: NavigationEntry | null;
  entries: () => NavigationEntry[];
  traverseTo: (key: string) => { finished: Promise<unknown> };
};
const navigationApi = (): Navigation | null => {
  const navigation = (globalThis as { navigation?: Partial<Navigation> }).navigation;
  return navigation && typeof navigation.entries === "function" && typeof navigation.traverseTo === "function" ? navigation as Navigation : null;
};

/** The key of the step the page stands on, or null without the Navigation API. */
export const currentStepKey = () => navigationApi()?.currentEntry?.key ?? null;

/** The address of the step `key`, while the browser keeps it. */
export const stepAddress = (key: string) => navigationApi()?.entries().find(entry => entry.key === key)?.url ?? null;

/** An address without its value `name`, which a tab's address within it can hold too. */
const addressWithout = (address: string | URL, name: string) => {
  const { pathname, searchParams } = new URL(address);
  return JSON.stringify([pathname, ...[...searchParams].filter(([key]) => key !== name).map(([key, value]) => {
    const [path, query] = value.split("?", 2);
    return [key, path, [...new URLSearchParams(query)].filter(([inner]) => inner !== name)];
  })]);
};

/** How many values `name` an address holds, those of its tabs among them. */
const holding = (address: string | URL, name: string) =>
  [...new URL(address).searchParams].filter(([key, value]) => key === name || new URLSearchParams(value.split("?", 2)[1]).has(name)).length;

/**
 * The step a close goes back to: the one before at `url`, or, given what it `closes`, the one it was opened from, whatever
 * else was opened over it meanwhile. Opened together with its surroundings, it was opened from none. Closed in a tab beside
 * the one the address names (`view`), it was opened in the same place.
 */
export function stepBefore(url: URL, closes?: string): string | undefined {
  const navigation = navigationApi();
  if (!navigation) return;
  const entries = navigation.entries();
  const here = entries.findIndex(({ key }) => key === navigation.currentEntry?.key);
  let at = here;
  if (!closes) return entries[at - 1]?.url === url.href ? entries[at - 1]!.key : undefined;
  const open = (step: NavigationEntry | undefined) => !!step?.url && holding(step.url, closes) > holding(url, closes);
  while (open(entries[at - 1])) at--;
  const opened = entries[at]?.url, from = entries[at - 1];
  if (!opened || !from?.url || addressWithout(from.url, closes) !== addressWithout(opened, closes)) return;
  return open(entries[here]) || at < here && addressWithout(from.url, "view") === addressWithout(url, "view") ? from.key : undefined;
}
function subscribeReach(notify: () => void) {
  const navigation = navigationApi();
  navigation?.addEventListener("currententrychange", notify);
  return () => navigation?.removeEventListener("currententrychange", notify);
}

export const canGoBack = () => navigationApi()?.canGoBack ?? true;
export const canGoForward = () => navigationApi()?.canGoForward ?? true;

/** The same-origin back and forward entries the browser exposes to this page. */
export function useHistoryReach() {
  const back = useSyncExternalStore(subscribeReach, canGoBack, canGoBack);
  const forward = useSyncExternalStore(subscribeReach, canGoForward, canGoForward);
  return { back, forward };
}

export type DeskIntent = {
  fromSlot?: PressedAt | null;
  /** An explicit opening must also be applied when the address already names it. */
  opening?: { maximize: boolean; at?: Slot };
};

export type Screen = {
  /** Runs an intent's changes of the screen and writes what it then shows into the URL (as `write` says, if it says). */
  change: (run: () => void, write?: Write, desk?: DeskIntent) => void;
  /** The workspace slot an intent starts from, captured before the intent can be queued. */
  sourceSlot?: () => PressedAt | null;
  /** Shows the browser's URL, with the source when the person moved Back or Forward. */
  show: (source?: "history") => void;
  /**
   * What the reader shows (its task, or the address it waits for): until the browser's move there is shown (its
   * popstate), still what it stood on.
   */
  shown: () => string | null;
};
let screen: Screen | null = null;
/** The screen showing the URL, while it is up. */
export function attachScreen(next: Screen) {
  screen = next;
  listen();
  // Gone, it has nothing to show a move under way or the intents waiting on it.
  return () => { if (screen !== next) return; screen = null; move = null; waiting.length = 0; };
}

/** Shows the URL where the browser is, on the screen showing it. */
export const showScreen = () => screen?.show();

/**
 * How an intent is recorded: a new step, an update, or a close that can return to the previous step. An `open` leads
 * to something that may already be in view, and is a step where it changes what is seen. A close that names
 * the address's value it takes away (`closes`) returns to the step it was opened from.
 */
export type Write = "step" | "open" | "over" | "close" | { closes: string };
type Intent = { run: () => void; on?: string | null; write?: Write; desk?: DeskIntent; over?: Over | null };
type Move = { target: string; source: string | null; landed?: () => void; failed?: () => void;
  /** It goes back to the step the screen still shows: nothing is shown again there. */
  returns?: boolean };
/** The page's own move under way, one at a time, and the intents given meanwhile. */
let move: Move | null = null;
const waiting: Intent[] = [];
/** An intent applying: what it calls of the others is part of it. */
let depth = 0;

/** What lay over the app, which no address names: a page of How to use, or, with none, its own next one. */
export type Over = { page: string | null };
/**
 * Where the step's place was opened from: the step `key`, with `over` lying over it. Kept with the step and those that
 * follow it, so going back from any of them to that step says what to show over it again, on this browser tab alone.
 */
type Origin = { key: string; over: Over };
const ORIGIN = "alpacaworkOrigin";
const originHere = () => (history.state?.[ORIGIN] as Origin | undefined) ?? null;
/** The origin of the step the screen shows. */
let shownOrigin: Origin | null = null;
/** What lay over the step the browser just went back to, until the screen takes it. */
let uncovered: Over | null = null;
export const takeUncovered = () => { const over = uncovered; uncovered = null; return over; };

/** What the intents given now are given from (`givenOver`). */
let givenFrom: Over | null = null;
/** Runs `give`, whose intents open a place from what lies over the app: it is come back to with the step they leave. */
export function givenOver(over: Over | null, give: () => void) {
  const was = givenFrom;
  givenFrom = over;
  try { give(); } finally { givenFrom = was; }
}
/** `give`, to run later (once a draft is let go) as if run now. */
export const givenLater = (give: () => void) => { const over = givenFrom; return () => givenOver(over, give); };

/** Notes on the step an intent left the page on what it was opened from; `was`: the step and address it was given on. */
function noteOrigin(over: Over, was: { key: string | null; url: string }) {
  const here = currentStepKey(), origin = originHere();
  // Written over the step it was given on, that step is left by the way it was come to.
  const key = here !== was.key ? was.key
    : origin?.key ?? (location.href !== was.url ? navigationApi()?.entries().find((_, at, all) => all[at + 1]?.key === here)?.key : null);
  if (key) writeOrigin({ key, over });
}
function writeOrigin(origin: Origin | null) {
  const { [ORIGIN]: _, ...entry } = history.state ?? {};
  history.replaceState(origin ? { ...entry, [ORIGIN]: origin } : entry, "");
  shownOrigin = origin;
}
/** What the place was opened from is not come back to: it is left for something else in the app. */
export const forgetOrigin = () => { if (originHere()) writeOrigin(null); };

/** What the reader shows: what a `bound` intent acts on. Without a screen, the task the URL names. */
const shownTask = () => screen ? screen.shown() : new URLSearchParams(location.search).get("task");

/**
 * What the reader shows now, for an action on it that ends later (a page of results still to come): given as its
 * `from`, the intent then acts on the reader as it was when the action began.
 */
export const readerNow = () => ({ from: shownTask() });

/** Gives an intent: now, or once the page's own move under way is there. */
export function navigate(run: () => void, { bound = false, from, write, fromSlot, opening }: { bound?: boolean; from?: string | null; write?: Write } & DeskIntent = {}) {
  if (depth) { run(); return; }
  const on = from !== undefined ? from : bound ? shownTask() : undefined;
  const intent: Intent = { run, on, write, over: givenFrom, desk: { fromSlot: fromSlot === undefined ? screen?.sourceSlot?.() : fromSlot, opening } };
  if (move) waiting.push(intent);
  else apply(intent);
}

function apply({ run, on, write, desk, over }: Intent) {
  if (on !== undefined && shownTask() !== on) return;
  const was = { key: currentStepKey(), url: location.href };
  depth++;
  try { if (screen) screen.change(run, write, desk); else run(); } finally { depth--; }
  if (over) noteOrigin(over, was);
}

function drain() {
  while (!move && waiting.length) apply(waiting.shift()!);
}

const LOCAL_STEP = "alpacaworkLocalStep";
type LocalStep = { id: string; from: string | null; value?: unknown };
let localStep: LocalStep | null = null;
let shownAddress: string | undefined;
/** The step the screen shows. */
let shownKey: string | null = null;
let closingLocalStep = false;
const localStepListeners = new Set<() => void>();

export const currentLocalStep = () => localStep?.id ?? null;
export function subscribeLocalStep(listener: () => void) {
  localStepListeners.add(listener);
  return () => { localStepListeners.delete(listener); };
}
function showLocalStep() {
  shownAddress = location.href;
  shownKey = currentStepKey();
  shownOrigin = originHere();
  const next = (history.state?.[LOCAL_STEP] as LocalStep | undefined) ?? null;
  if (next?.id === localStep?.id) return;
  localStep = next;
  closingLocalStep = false;
  localStepListeners.forEach(listener => listener());
}

/** An overlay held by the current page occupies one browser entry at the same address. */
export function openLocalStep(show: (id: string) => void, value?: unknown) {
  navigate(() => {
    listen();
    const step = { id: crypto.randomUUID(), from: currentStepKey(), value };
    pushStep({ ...history.state, [LOCAL_STEP]: step }, location.href);
    show(step.id);
  }, { bound: true });
}
export function closeLocalStep(id: string) {
  navigate(() => {
    if (localStep?.id !== id || closingLocalStep) return;
    const back = () => { closingLocalStep = true; goBack(); };
    if (localStep.from) traverse(localStep.from, undefined, back);
    else back();
  }, { bound: true });
}

const withOrigin = (state: unknown) => { const origin = originHere(); return origin ? { ...state as object, [ORIGIN]: origin } : state; };

/** Writes a step of its own over the current one, or writes over the current one. */
export function pushStep(state: unknown, url: string | URL) {
  history.pushState(withOrigin(state), "", url);
  showLocalStep();
}
export function replaceStep(state: unknown, url: string | URL) {
  const sameAddress = new URL(url, location.href).href === location.href;
  const fields = state as Record<string, unknown> | null;
  if (localStep && sameAddress) state = { ...fields, [LOCAL_STEP]: localStep };
  else if (fields?.[LOCAL_STEP]) {
    const entry = { ...fields };
    delete entry[LOCAL_STEP];
    state = entry;
  }
  history.replaceState(withOrigin(state), "", url);
  showLocalStep();
}
/** The browser's native traversal, requested by the page. */
export function goBack() { history.back(); }
export function goForward() { history.forward(); }

/**
 * Goes to the step `key` as the page's own move (a surface closing), then `landed` applies there: what is open for a
 * moment stays. When the browser cannot (no Navigation API, that step no longer kept, the move given up while the page
 * still stands where it was), `failed` applies where the page is instead.
 */
export function traverse(key: string, landed?: () => void, failed?: () => void, returns = false) {
  const navigation = navigationApi();
  if (move || !navigation?.entries().some((entry) => entry.key === key)) { failed?.(); return; }
  const current: Move = move = { target: key, source: currentStepKey(), landed, failed, returns };
  listen();
  navigation.traverseTo(key).finished.catch(() => {
    // Given up. Moved on meanwhile, the popstate says where to (a person's own move); still here, `failed` applies.
    if (move !== current || currentStepKey() !== current.source) return;
    move = null;
    // Not yet back where the screen stands: writing what it shows would name this step after the other.
    if (current.returns) current.failed?.();
    else if (current.failed) apply({ run: current.failed, write: "over" });
    drain();
  });
}

function arrive(done: Move, pageMoved: boolean) {
  move = null;
  if (pageMoved) screen?.show();
  // The move's own outcome first (a URL opened straight on the surface written without it), then the intents given
  // meanwhile, in turn.
  if (done.landed) apply({ run: done.landed, write: "over" });
  drain();
}

const personMoves = new Set<() => void>();
/** Calls `listener` on every move of a person's own (Back, Forward), not on the page's own. */
export function onPersonMove(listener: () => void) {
  listen();
  personMoves.add(listener);
  return () => { personMoves.delete(listener); };
}

/** Asked before a person's move is shown; calls `move` at once, later, or never. */
let personMoveGuard: (move: () => void) => void = (move) => move();
export function guardPersonMove(guard: (move: () => void) => void) { personMoveGuard = guard; }

const stays = new Set<object>();
/** Until the returned release, a person's move is not shown: the browser goes back to the step the screen shows. */
export function stayOnStep() {
  listen();
  const stay = {};
  stays.add(stay);
  return () => { stays.delete(stay); };
}

/** Without the Navigation API, the browser is on its way back to the step the screen still shows. */
let returning = false;

/**
 * Shows where a person's Back or Forward went, once the guard lets it. While the guard asks, the browser stands on the
 * step the screen still shows (`left`), so the URL and the screen stay one; let go later, it moves there again.
 */
function showPersonMove(left: string | null) {
  const to = currentStepKey();
  let shown = false, held = false;
  const guard = stays.size ? () => {} : personMoveGuard;
  guard(() => {
    if (held) { if (to) traverse(to, undefined, goBack); else goBack(); return; }
    shown = true;
    screen?.show("history");
  });
  if (!shown) {
    held = true;
    const forward = () => { returning = true; goForward(); };
    if (left) traverse(left, undefined, forward, true); else forward();
  }
  for (const listener of [...personMoves]) listener();
}

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  showLocalStep();
  addEventListener("popstate", () => {
    if (returning) { returning = false; showLocalStep(); return; }
    const previous = localStep, left = shownKey;
    uncovered = shownOrigin && shownOrigin.key === currentStepKey() ? shownOrigin.over : null;
    const sameAddress = shownAddress === location.href;
    showLocalStep();
    const local = sameAddress && previous?.id !== localStep?.id;
    const done = move;
    if (done && currentStepKey() === done.target) { arrive(done, !local && !done.returns); return; }
    move = null;
    waiting.length = 0;
    if (local) return;
    showPersonMove(left);
  });
}
