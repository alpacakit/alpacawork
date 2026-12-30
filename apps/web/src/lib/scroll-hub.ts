/**
 * Shared scroll observer and animation-frame read/write coordinator.
 * Coalesces scroll events to one `scrollTop` read per target per animation frame
 * and runs every scheduled read-phase task before any write-phase task in the same
 * frame, so DOM writes never force a synchronous layout in sibling readers.
 */
export type ScrollPhase = "read" | "write";
export type ScrollSource = Document | HTMLElement;
export type ScrollListener = (target: HTMLElement, top: number) => void;

type Hub = {
  source: ScrollSource;
  read: Set<ScrollListener>;
  write: Set<ScrollListener>;
  pending: Set<HTMLElement>;
  capture: boolean;
  retiring: boolean;
  sample: () => ReadonlyArray<readonly [HTMLElement, number]>;
  runRead: (samples: ReadonlyArray<readonly [HTMLElement, number]>) => void;
  runWrite: (samples: ReadonlyArray<readonly [HTMLElement, number]>) => void;
  flush: () => void;
  onScroll: (event: Event) => void;
};

const hubs = new WeakMap<ScrollSource, Hub>();
const pendingScrollHubs = new Set<Hub>();
const frameTasks: Record<ScrollPhase, Map<object, () => void>> = {
  read: new Map(),
  write: new Map(),
};
let frameId: number | null = null;
let phaseNow: ScrollPhase | null = null;

function hasQueuedWork(): boolean {
  return pendingScrollHubs.size > 0 || frameTasks.read.size > 0 || frameTasks.write.size > 0;
}

function ensureFrame(): void {
  if (frameId !== null) return;
  const id = requestAnimationFrame(() => {
    frameId = null;
    flushFrame();
  });
  if (hasQueuedWork()) frameId = id;
}

function cancelFrameIfIdle(): void {
  if (frameId === null || hasQueuedWork()) return;
  cancelAnimationFrame(frameId);
  frameId = null;
}

function reportFrameError(error: unknown): void {
  if (typeof reportError === "function") reportError(error);
  else queueMicrotask(() => { throw error; });
}

function runSafely(fn: () => void): void {
  try {
    fn();
  } catch (error) {
    reportFrameError(error);
  }
}

/** Runs all queued scroll listeners and shared-frame tasks: every read before every write. */
export function flushFrame(): void {
  if (frameId !== null) {
    cancelAnimationFrame(frameId);
    frameId = null;
  }
  if (!hasQueuedWork()) return;

  try {
    phaseNow = "read";
    const sampled: Array<{ hub: Hub; samples: ReadonlyArray<readonly [HTMLElement, number]> }> = [];
    if (pendingScrollHubs.size > 0) {
      const activeHubs = [...pendingScrollHubs];
      pendingScrollHubs.clear();
      for (const hub of activeHubs) {
        const samples = hub.sample();
        if (samples.length > 0) sampled.push({ hub, samples });
      }
      for (const { hub, samples } of sampled) hub.runRead(samples);
    }
    if (frameTasks.read.size > 0) {
      const tasks = [...frameTasks.read.values()];
      frameTasks.read.clear();
      for (const task of tasks) runSafely(task);
    }

    phaseNow = "write";
    for (const { hub, samples } of sampled) hub.runWrite(samples);
    if (frameTasks.write.size > 0) {
      const tasks = [...frameTasks.write.values()];
      frameTasks.write.clear();
      for (const task of tasks) runSafely(task);
    }
  } finally {
    phaseNow = null;
    if (hasQueuedWork()) ensureFrame();
  }
}

/**
 * Schedules a single deduplicated callback (`key`) in the shared animation frame's
 * `read` or `write` phase. A `write` task scheduled during the `read` phase executes
 * in the same frame's `write` phase without waiting for a second frame.
 */
export function scheduleFrame(key: object, phase: ScrollPhase, task: () => void): () => void {
  frameTasks[phase].set(key, task);
  if (!(phaseNow === "read" && phase === "write")) ensureFrame();
  return () => {
    if (frameTasks[phase].get(key) === task) {
      frameTasks[phase].delete(key);
      cancelFrameIfIdle();
    }
  };
}

/**
 * The least time, in ms, a move that takes over from another goes on along that one before it leaves it. The compositor
 * carries the last move on until the new one is on the screen: starting from where the last one was read would step back.
 * It leaves from rest, so a few frames more are not seen.
 */
export const TAKE_OVER_MS = 100;

/** When each move was asked for. From then to its start is how long a move of the same things takes to show here. */
const askedAt = new WeakMap<Animation, number>();

/** Notes that work on `moves` began at `since`, for a move that takes over from them (`afterDrawn`). */
export function askedFor(moves: readonly Animation[], since: number): void {
  for (const move of moves) askedAt.set(move, since);
}

/**
 * Runs `task` on the frame after what is being drawn now is on the screen, and once `moves`, which it takes over from,
 * are too: how far one has gone is known only from when the compositor started it, some frames after it was asked for.
 * `lead`: how long what the task starts goes on along them, which is how long they took to show themselves
 * (`TAKE_OVER_MS` at least): longer under a long body and on a slow device. Returns a way to call it off.
 */
export function afterDrawn(task: (lead: number) => void, moves: readonly Animation[]): () => void {
  const key = {};
  // Told in the read phase, so that all that turn in one frame are given the same time.
  const next = () => {
    if (moves.some(move => move.playState === "running" && move.startTime === null)) { cancel = scheduleFrame(key, "read", next); return; }
    const lead = Math.max(TAKE_OVER_MS, ...moves.map(move => Number(move.startTime) - (askedAt.get(move) ?? Infinity)));
    cancel = scheduleFrame(key, "write", () => task(lead));
  };
  let cancel = scheduleFrame(key, "write", () => { cancel = scheduleFrame(key, "read", next); });
  return () => cancel();
}

/** How far each scroller scrolls on height lent to the list it holds, past what that list needs by itself. */
const lent = new WeakMap<Element, { list: HTMLElement; to: number; unwatch: () => void }>();

function lendTo(scroller: HTMLElement, list: HTMLElement, to: number): void {
  const was = lent.get(scroller);
  const now = was?.list === list ? was : { list, to: 0, unwatch: () => {} };
  if (was !== now) was?.unwatch();
  if (now.to !== to) {
    now.to = to;
    if (to) list.style.setProperty("--scroll-lent", `calc(100% + ${to}px)`);
    else list.style.removeProperty("--scroll-lent");
  }
  if (to) { lent.set(scroller, now); return; }
  now.unwatch();
  lent.delete(scroller);
}

/**
 * Lends `list`, all that `scroller` holds, the height to scroll down to `top`, however little stands there. Its sheet
 * takes it as `min-height: var(--scroll-lent, 0)`. It only grows, until `returnScroll`:
 * giving it back on the way of a scroll would lay the list out on every frame.
 */
export function lendScroll(scroller: HTMLElement, list: HTMLElement, top: number): void {
  const was = lent.get(scroller);
  was?.unwatch();
  lendTo(scroller, list, Math.max(was?.list === list ? was.to : 0, Math.ceil(top)));
}

/** Gives back what was lent to `scroller` past where it stands, now and as the hand scrolls back up. */
export function returnScroll(scroller: HTMLElement): void {
  const now = lent.get(scroller);
  if (!now) return;
  const { list } = now, end = list.isConnected ? list.lastElementChild : null;
  const inSight = !!end && end.getBoundingClientRect().bottom < scroller.getBoundingClientRect().bottom;
  lendTo(scroller, list, inSight ? Math.min(now.to, Math.ceil(scroller.scrollTop)) : 0);
  if (!lent.has(scroller)) return;
  now.unwatch();
  now.unwatch = subscribeScroll(scroller, () => returnScroll(scroller), "write");
}

/** How far back `scroller` has to go from where it stands once what it holds is `shrink` px shorter. */
export function scrollLost(scroller: Element, shrink: number): number {
  const room = lent.get(scroller);
  return scroller.scrollTop - Math.max(0, room?.list.isConnected ? room.to : 0, scroller.scrollHeight - shrink - scroller.clientHeight);
}

/** The carries under way on each scroller. */
const carries = new WeakMap<Element, Set<{ shrink: number; done: number; live: () => boolean }>>();
/** Where each watched scroller was left: where it stood as the watch began, or where a carry or a hand has it since. */
const carriedTo = new WeakMap<Element, number>();

/** How far scripts have scrolled each scroller by moves that are no reading (`keepScroll`), in all. */
const keptBy = new WeakMap<Element, number>();
export const keptScroll = (scroller: Element): number => keptBy.get(scroller) ?? 0;

/**
 * Scrolls `scroller` to `top` by a move the reader did not make: what is read stays where it stands, or what has just
 * arrived is put where it is read from. It is no step of reading (`followReading` leaves it out) and no hand's scroll
 * (`onHandScroll`). `from` is where it was seen to stand, when that is not where it stands now.
 */
export function keepScroll(scroller: HTMLElement, top: number, from = scroller.scrollTop): void {
  scroller.scrollTop = top;
  keptBy.set(scroller, keptScroll(scroller) + scroller.scrollTop - from);
  carriedTo.set(scroller, scroller.scrollTop);
}

/**
 * Calls `moved` each time `scroller` is scrolled by other than a carry (`carryScroll`, `keepScroll`), as by hand, with
 * how far back (up) all that has taken it since now. Returns a way to stop watching.
 */
export function onHandScroll(scroller: HTMLElement, moved: (back: number) => void): () => void {
  carriedTo.set(scroller, scroller.scrollTop);
  let back = 0;
  return subscribeScroll(scroller, (_target, top) => {
    const by = carriedTo.get(scroller)! - top;
    if (Math.abs(by) < 1) return;
    carriedTo.set(scroller, top);
    moved(back += by);
  });
}

/**
 * Carries `scroller` back along a move that shortens what it holds by `shrink` px, leaving it less to scroll than where
 * it stands: on each frame, by its share of what is still left that the move has gone (`progress`, 0 to 1) since the
 * frame before. What is left (`left`, how far back to go once all is `shorter` px shorter) is asked each time, from
 * where the scroller stands then: what it holds may be laid out or let go while the move goes, and it may be scrolled by
 * hand. Moves under way together on one scroller take back one sum between them, each by its own part of it: each keeps
 * its height until it is no longer `live`, so it counts until then. Goes on while `live` says so, up to the move's end.
 */
export function carryScroll(key: object, scroller: Element, { shrink, progress, left, moveTo, live }: {
  shrink: number; progress: () => number; left: (shorter: number) => number; moveTo: (top: number) => void;
  live: () => boolean;
}): void {
  const all = carries.get(scroller) ?? new Set();
  carries.set(scroller, all);
  const own = { shrink, done: progress(), live };
  all.add(own);
  const follow = () => {
    if (!live()) return;
    const gone = progress();
    if (gone > own.done) {
      let shorter = 0, owed = 0;
      for (const each of all) {
        if (!each.live()) { all.delete(each); continue; }
        shorter += each.shrink;
        owed += each.shrink * (1 - each.done);
      }
      const rest = left(shorter);
      if (rest >= 1 && owed > 0) {
        moveTo(scroller.scrollTop - rest * Math.min(1, own.shrink * (gone - own.done) / owed));
        carriedTo.set(scroller, scroller.scrollTop);
      }
      own.done = gone;
    }
    if (gone < 1) scheduleFrame(key, "write", follow);
  };
  scheduleFrame(key, "write", follow);
}

/** Starts `moves`, which first draw what they take over from for `lead` ms, at `now`, where that one stands. */
export function takeOver(moves: readonly Animation[], now: number, lead: number): void {
  for (const move of moves) move.startTime = now;
  // They are given `lead` to show; one that takes over from them in turn is given no less.
  askedFor(moves, now - lead);
}

export function subscribeScroll(
  source: ScrollSource,
  listener: ScrollListener,
  phase: ScrollPhase = "read",
): () => void {
  let hub = hubs.get(source);
  if (!hub) {
    const capture = source instanceof Document;
    const created: Hub = {
      source,
      read: new Set(),
      write: new Set(),
      pending: new Set(),
      capture,
      retiring: false,
      sample: () => {
        if (created.pending.size === 0) return [];
        const targets = [...created.pending];
        created.pending.clear();
        return targets.map(target => [target, target.scrollTop] as const);
      },
      runRead: (samples) => {
        for (const fn of [...created.read]) {
          for (const [target, top] of samples) runSafely(() => fn(target, top));
        }
      },
      runWrite: (samples) => {
        for (const fn of [...created.write]) {
          for (const [target, top] of samples) runSafely(() => fn(target, top));
        }
      },
      flush: () => {
        pendingScrollHubs.delete(created);
        cancelFrameIfIdle();
        const samples = created.sample();
        if (samples.length === 0) return;
        created.runRead(samples);
        created.runWrite(samples);
      },
      onScroll: (event: Event) => {
        const target = capture ? event.target : source;
        if (!(target instanceof HTMLElement)) return;
        created.pending.add(target);
        pendingScrollHubs.add(created);
        ensureFrame();
      },
    };
    source.addEventListener("scroll", created.onScroll, capture ? { capture: true, passive: true } : { passive: true });
    hubs.set(source, created);
    hub = created;
  }
  hub.retiring = false;
  const bucket = hub[phase];
  bucket.add(listener);
  return () => {
    bucket.delete(listener);
    if (hub.read.size === 0 && hub.write.size === 0 && !hub.retiring) {
      hub.retiring = true;
      queueMicrotask(() => {
        if (!hub.retiring || hub.read.size > 0 || hub.write.size > 0) return;
        hub.retiring = false;
        pendingScrollHubs.delete(hub);
        hub.pending.clear();
        cancelFrameIfIdle();
        source.removeEventListener("scroll", hub.onScroll, hub.capture ? { capture: true } : undefined);
        if (hubs.get(source) === hub) hubs.delete(source);
      });
    }
  };
}

/** True when `source` has an un-flushed scroll event queued for `target`. */
export function hasPendingScroll(source: ScrollSource, target: HTMLElement): boolean {
  return hubs.get(source)?.pending.has(target) ?? false;
}

/** Synchronously flushes any scroll events queued for the current animation frame on `source`. */
export function flushScroll(source: ScrollSource): void {
  hubs.get(source)?.flush();
}
