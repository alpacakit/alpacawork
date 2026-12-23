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
/** When the work of the frame under way began. */
let frameAt = 0;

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

  frameAt = performance.now();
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
 * carries the last move on until the new one is on the screen, which under a long body took 60 to 130 ms where measured:
 * starting from where the last one was read would step back. It leaves from rest, so a few frames more are not seen.
 */
export const TAKE_OVER_MS = 100;
/** How much of a turn, in ms, may go by before it is on the screen. */
const UNSEEN_MS = 50;

/**
 * Runs `task` on the frame after what is being drawn now is on the screen, and once `moves`, which it takes over from,
 * are too: how far one has gone is known only from when the compositor started it, some frames after it was asked for.
 * `lead`: how long what the task starts goes on along them (`TAKE_OVER_MS`). On a slow or busy device what it draws
 * takes longer to show, by about twice what this frame took to come. Returns a way to call it off.
 */
export function afterDrawn(task: (lead: number) => void, moves: readonly Animation[]): () => void {
  const key = {}, asked = performance.now();
  // Told in the read phase, so that all that turn in one frame are given the same time.
  const next = () => {
    if (moves.some(move => move.playState === "running" && move.startTime === null)) { cancel = scheduleFrame(key, "read", next); return; }
    const lead = Math.max(TAKE_OVER_MS, 2 * (performance.now() - asked));
    cancel = scheduleFrame(key, "write", () => task(lead));
  };
  let cancel = scheduleFrame(key, "write", () => { cancel = scheduleFrame(key, "read", next); });
  return () => cancel();
}

/**
 * Starts `moves`, which first draw what they take over from for `lead` ms, at `now`, where that one stands. On a slow
 * device putting the frame together alone may take longer than that: that one is at its end by the time they show, and
 * they start there, at `lead`, once they do. A turn whose time ran out unseen would be a jump to its end.
 */
export function takeOver(moves: readonly Animation[], now: number, lead: number): void {
  for (const move of moves) move.startTime = now;
  const began = phaseNow ? frameAt : now;
  // Once all that turns in this frame is under way, so that all of it starts alike.
  queueMicrotask(() => {
    if (performance.now() - began < lead + UNSEEN_MS) return;
    for (const move of moves) {
      if (move.playState !== "running") continue;
      move.startTime = null;
      move.currentTime = lead;
      move.play();
    }
  });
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
