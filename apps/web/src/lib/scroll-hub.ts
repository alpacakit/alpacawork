/**
 * Single scroll observer per scroll source (`HTMLElement` or capturing `Document`).
 * Coalesces scroll events to one `scrollTop` read per target per animation frame,
 * notifying read-phase subscribers before write-phase subscribers so DOM writes
 * (such as hiding a phone header or bar) never force a synchronous layout in
 * sibling scroll listeners.
 */
export type ScrollPhase = "read" | "write";
export type ScrollSource = Document | HTMLElement;
export type ScrollListener = (target: HTMLElement, top: number) => void;

type Hub = {
  read: Set<ScrollListener>;
  write: Set<ScrollListener>;
  pending: Set<HTMLElement>;
  frame: number | null;
  capture: boolean;
  flush: () => void;
  onScroll: (event: Event) => void;
};

const hubs = new WeakMap<ScrollSource, Hub>();

export function subscribeScroll(
  source: ScrollSource,
  listener: ScrollListener,
  phase: ScrollPhase = "read",
): () => void {
  let hub = hubs.get(source);
  if (!hub) {
    const capture = source instanceof Document;
    const created: Hub = {
      read: new Set(),
      write: new Set(),
      pending: new Set(),
      frame: null,
      capture,
      flush: () => {
        if (created.pending.size === 0) return;
        if (created.frame !== null) cancelAnimationFrame(created.frame);
        created.frame = null;
        const targets = [...created.pending];
        created.pending.clear();
        const samples = targets.map(target => [target, target.scrollTop] as const);
        for (const fn of [...created.read]) {
          for (const [target, top] of samples) fn(target, top);
        }
        for (const fn of [...created.write]) {
          for (const [target, top] of samples) fn(target, top);
        }
      },
      onScroll: (event: Event) => {
        const target = capture ? event.target : source;
        if (!(target instanceof HTMLElement)) return;
        const first = created.pending.size === 0;
        created.pending.add(target);
        if (!first) return;
        const id = requestAnimationFrame(() => created.flush());
        if (created.pending.size > 0) created.frame = id;
      },
    };
    source.addEventListener("scroll", created.onScroll, capture ? { capture: true, passive: true } : { passive: true });
    hubs.set(source, created);
    hub = created;
  }
  const bucket = hub[phase];
  bucket.add(listener);
  return () => {
    bucket.delete(listener);
    if (hub.read.size === 0 && hub.write.size === 0) {
      if (hub.frame !== null) cancelAnimationFrame(hub.frame);
      hub.pending.clear();
      hub.frame = null;
      source.removeEventListener("scroll", hub.onScroll, hub.capture ? { capture: true } : undefined);
      hubs.delete(source);
    }
  };
}

/** Synchronously flushes any scroll events queued for the current animation frame on `source`. */
export function flushScroll(source: ScrollSource): void {
  hubs.get(source)?.flush();
}
