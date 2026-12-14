import { duration, easing, reducedMotion } from "@/lib/motion";
import { scheduleFrame } from "@/lib/scroll-hub";

/** Viewport-aligned box geometry matching the shared FLIP contract (`lib/motion.ts` `BoxRect`). */
export type FoldRect = { left: number; top: number; width: number; height: number };

const FOLD_CLIP_ID = "fold-clip";
const FOLD_HELD_ID = "fold-held";
const FOLD_SIBLING_ID = "fold-sibling";
const FOLD_SURFACE_ID = "fold-surface";

const SHORT = 160;
const LONG = 640;
const VIEW_MARGIN = 200;

type FoldRecord = { from: number; to: number; at: number; time: number; curve: string };
type FoldSession = {
  body: HTMLElement;
  clip: HTMLElement;
  held: HTMLElement;
  animations: Animation[];
  clipAnimation: Animation;
  from: number;
  to: number;
  finalHeight: string;
  onFinish?: () => void;
  closing: boolean;
  finished: boolean;
  cancel: () => void;
};

const activeFolds = new WeakMap<HTMLElement, FoldSession>();
const lastRecord = new WeakMap<HTMLElement, FoldRecord>();
type FoldSettledListener = (body: HTMLElement) => void;
const settledListeners = new Set<FoldSettledListener>();

/** How long a disclosure takes to move `distance` px: up to SHORT px, `base`; LONG px or more, `slow`; between, in proportion. */
export function unfoldTime(distance: number, base: number, slow: number) {
  const span = Math.min(1, Math.max(0, (distance - SHORT) / (LONG - SHORT)));
  return Math.round(base + (slow - base) * span);
}

/** Whether `move` is an active compositor fold animation owned by `fold-motion`. */
export function isFoldAnimation(move: Animation): boolean {
  return move.playState === "running" && move.id === FOLD_CLIP_ID;
}

/** Active compositor fold animations inside `scope` (itself and descendants). */
export function foldMoves(scope: Element | null | undefined): Animation[] {
  return (scope?.getAnimations?.({ subtree: true }) ?? []).filter(isFoldAnimation);
}

/** Whether a disclosure inside `scope` is currently folding or unfolding. */
export function isDisclosureMoving(scope: Element | null | undefined): boolean {
  return foldMoves(scope).length > 0;
}

/**
 * Runs `then` once no disclosure moves in `scope` (itself and those inside it), on the next frame when none moves: how
 * long one moves depends on how far it goes, so what waits for one waits for this rather than for a length of time. A
 * move cut short or taken over by another (turned back, its words changed on the way) is waited out too. Returns a way
 * to call it off.
 */
export function onArrival(scope: Element | null | undefined, then: () => void) {
  let live = true;
  let cancelFrame: (() => void) | null = null;
  const frameKey = {};
  const wait = () => {
    cancelFrame = null;
    if (!live) return;
    const moves = foldMoves(scope);
    if (!moves.length) { then(); return; }
    void Promise.allSettled(moves.map(move => move.finished)).then(wait);
  };
  cancelFrame = scheduleFrame(frameKey, "read", wait);
  return () => { live = false; cancelFrame?.(); cancelFrame = null; };
}

/**
 * Subscribes to completed fold transitions inside `scope` (itself and descendants), invoked right after `fold-motion`
 * cancels its compositor animations and commits the final height. Returns an unsubscribe function.
 */
export function onFoldSettled(scope: Element | null | undefined, listener: (body: HTMLElement) => void): () => void {
  if (!scope) return () => {};
  const entry: FoldSettledListener = body => {
    if (scope === body || scope.contains(body)) listener(body);
  };
  settledListeners.add(entry);
  return () => { settledListeners.delete(entry); };
}

/**
 * Current drawn visible height of a disclosure body in px, accounting for an in-flight compositor clip.
 * When idle, reads the laid-out height of `body`.
 */
export function currentFoldHeight(body: HTMLElement, clip: HTMLElement | null): number {
  const session = activeFolds.get(body);
  if (session && !session.finished && clip) {
    const bodyRect = body.getBoundingClientRect();
    const clipRect = clip.getBoundingClientRect();
    return Math.max(0, Math.min(bodyRect.height, clipRect.bottom - bodyRect.top));
  }
  return body.getBoundingClientRect().height;
}

/** Cancels any active fold session on `body` and removes its in-flight compositor animations. */
export function cancelFold(body: HTMLElement): void {
  activeFolds.get(body)?.cancel();
}

/**
 * Runs a single compositor-only fold/unfold transition on `body` (`[data-disclosure-body]`) using:
 * - Two-layer pure `translate3d` clipping (`clip` + counter-translated `held`) so text stays stationary and never distorts.
 * - Pure `translate3d` FLIP on visible following siblings so surrounding layout shifts move without per-frame layout.
 * - Synchronized `clip-path: inset(...)` on an ancestor card surface with an opaque background (if any) so its bottom
 *   edge and rounded corners follow the fold without bleeding behind moving siblings.
 *
 * Returns the started `FoldSession`, or `null` if no animation ran (sub-pixel distance, reduced motion, or unsupported
 * environment such as unmocked jsdom).
 */
export function startFold({
  body,
  clip,
  held,
  from,
  to,
  contentShift = 0,
  finalHeight,
  preserveVelocity = true,
  onFinish,
}: {
  body: HTMLElement;
  clip: HTMLElement;
  held: HTMLElement;
  from: number;
  to: number;
  /** Vertical offset in px already covered by a restored preview line above `body` when closing. */
  contentShift?: number;
  /** Inline `style.height` to apply once the fold completes (`""` for open/auto, `"0px"` or `"<least>px"` for closed). */
  finalHeight: string;
  /** Whether to carry velocity from an in-flight fold; false when retargeting before first paint. */
  preserveVelocity?: boolean;
  onFinish?: () => void;
}): FoldSession | null {
  const prevSession = activeFolds.get(body);
  const prevRecord = lastRecord.get(body);
  const prevAnim = preserveVelocity !== false && prevSession && !prevSession.finished ? prevSession.clipAnimation : null;
  const speed = prevRecord && prevAnim
    ? (prevRecord.to - prevRecord.from)
      * slope(prevRecord.curve, Number(prevAnim.currentTime ?? performance.now() - prevRecord.at) / prevRecord.time)
      / prevRecord.time
    : 0;

  prevSession?.cancel();

  const distance = Math.abs(to - from);
  if (distance < 1 || reducedMotion() || typeof clip.animate !== "function" || typeof held.animate !== "function" || body.ownerDocument.hidden) {
    body.style.height = finalHeight;
    return null;
  }

  const opening = to > from;
  const time = unfoldTime(distance, duration("base"), duration("slow"));
  const unfold = easing("unfold");
  const [x1, , x2, y2] = bezier(unfold) ?? [];
  const startSlope = Math.max(0, speed * Math.sign(to - from)) * time / distance;
  const curve = startSlope > 0 && x1 !== undefined
    ? `cubic-bezier(${x1}, ${Math.min(1, x1 * startSlope).toFixed(3)}, ${x2}, ${y2})`
    : unfold;

  const { siblings, surfaces } = collectAffected(body, opening);

  // Layout once: opening lays out at the final height immediately; closing holds `from` until finish so content stays
  // painted while folding and collapses in one layout pass when the animation ends.
  body.style.height = opening ? finalHeight : `${from}px`;

  const delta = distance;
  const clipFrames: Keyframe[] = opening
    ? [{ transform: `translate3d(0px, ${-delta}px, 0px)` }, { transform: "translate3d(0px, 0px, 0px)" }]
    : [{ transform: "translate3d(0px, 0px, 0px)" }, { transform: `translate3d(0px, ${-delta}px, 0px)` }];
  const heldFrames: Keyframe[] = opening
    ? [{ transform: `translate3d(0px, ${delta}px, 0px)` }, { transform: "translate3d(0px, 0px, 0px)" }]
    : [{ transform: `translate3d(0px, ${-contentShift}px, 0px)` }, { transform: `translate3d(0px, ${delta - contentShift}px, 0px)` }];

  const fill: FillMode = opening ? "none" : "forwards";
  const options: KeyframeAnimationOptions = { duration: time, easing: curve, fill };

  const clipAnimation = clip.animate(clipFrames, { ...options, id: FOLD_CLIP_ID });
  const heldAnimation = held.animate(heldFrames, { ...options, id: FOLD_HELD_ID });
  const animations: Animation[] = [clipAnimation, heldAnimation];

  const siblingFrames: Keyframe[] = opening
    ? [{ transform: `translate3d(0px, ${-delta}px, 0px)` }, { transform: "translate3d(0px, 0px, 0px)" }]
    : [{ transform: "translate3d(0px, 0px, 0px)" }, { transform: `translate3d(0px, ${-delta}px, 0px)` }];

  for (const sibling of siblings) {
    if (typeof sibling.animate !== "function") continue;
    animations.push(sibling.animate(siblingFrames, { ...options, id: FOLD_SIBLING_ID, composite: "add" }));
  }

  for (const { element, radius } of surfaces) {
    if (typeof element.animate !== "function") continue;
    const round = radius ? ` round ${radius}` : "";
    const surfaceFrames: Keyframe[] = opening
      ? [{ clipPath: `inset(0px 0px ${delta}px 0px${round})` }, { clipPath: `inset(0px 0px 0px 0px${round})` }]
      : [{ clipPath: `inset(0px 0px 0px 0px${round})` }, { clipPath: `inset(0px 0px ${delta}px 0px${round})` }];
    animations.push(element.animate(surfaceFrames, { ...options, id: FOLD_SURFACE_ID }));
  }

  const baseStart = clipAnimation.startTime;
  if (baseStart !== null && baseStart !== undefined) {
    for (let index = 1; index < animations.length; index++) {
      try {
        animations[index]!.startTime = baseStart;
      } catch {
        // Ignore timeline sync errors in mocked environments.
      }
    }
  }

  lastRecord.set(body, { from, to, at: performance.now(), time, curve });

  const session: FoldSession = {
    body,
    clip,
    held,
    animations,
    clipAnimation,
    from,
    to,
    finalHeight,
    onFinish,
    closing: !opening,
    finished: false,
    cancel() {
      if (session.finished) return;
      session.finished = true;
      if (activeFolds.get(body) === session) activeFolds.delete(body);
      for (const anim of animations) {
        try { anim.cancel(); } catch { /* ignore already-finished animations */ }
      }
    },
  };
  activeFolds.set(body, session);

  const settle = () => {
    if (session.finished) return;
    session.finished = true;
    if (activeFolds.get(body) === session) activeFolds.delete(body);
    // Cancel forwards-filled closing animations in the same turn as setting the collapsed height so siblings never jump.
    for (const anim of animations) {
      try { anim.cancel(); } catch { /* ignore */ }
    }
    body.style.height = finalHeight;
    onFinish?.();
    for (const listener of [...settledListeners]) listener(body);
  };

  void clipAnimation.finished.then(settle, () => {
    if (activeFolds.get(body) === session) activeFolds.delete(body);
    session.finished = true;
  });

  return session;
}

/**
 * Adjusts a fold started in the current commit when a paired preview line (`useHandOver`) above `body` unmounts on
 * open or mounts on close. Called synchronously before paint from `useHandOver`'s layout effect so the first line of
 * the body seamlessly continues the preview's height without animating the preview's `height` or `marginTop`.
 */
export function adjustFoldForHandOver(body: HTMLElement, previewHeight: number, opening: boolean): void {
  if (previewHeight < 1) return;
  const session = activeFolds.get(body);
  if (!session || session.finished) return;
  if (opening && session.closing) return;
  if (!opening && !session.closing) return;
  const { clip, held, from, to, finalHeight, onFinish } = session;
  if (opening) {
    const nextFrom = Math.min(to, Math.max(from, previewHeight));
    startFold({ body, clip, held, from: nextFrom, to, finalHeight, preserveVelocity: false, onFinish });
    return;
  }
  const nextFrom = Math.max(to, from - previewHeight);
  startFold({ body, clip, held, from: nextFrom, to, contentShift: previewHeight, finalHeight, preserveVelocity: false, onFinish });
}

type SurfaceTarget = { element: HTMLElement; radius: string };

/**
 * Walks ancestors from `body` up to the nearest scroll container (or viewport root) to collect:
 * 1. Visible following siblings that should glide via compositor FLIP (`translate3d`).
 * 2. Opaque-background ancestor cards whose bottom edge should clip in sync so background fills do not bleed past
 *    moving siblings.
 *
 * Ownership boundary with `useListMotion`:
 * - Opening (`opening === true`): stops sibling/surface collection at `[data-motion-key]` and `[data-motion-content]`
 *   because `useListMotion` owns outer layout-change FLIP (`list-reveal` / `moveContent`) at those boundaries.
 * - Closing (`opening === false`): layout height is held until completion so `useListMotion` stays idle; siblings at
 *   and above `[data-motion-key]` glide cleanly unless a pressed anchor (`[data-history-keep]`) sits below the closing
 *   disclosure (in which case the anchor must stay stationary).
 */
function collectAffected(body: HTMLElement, opening: boolean): { siblings: HTMLElement[]; surfaces: SurfaceTarget[] } {
  const siblings: HTMLElement[] = [];
  const surfaces: SurfaceTarget[] = [];
  const viewHeight = body.ownerDocument.defaultView?.innerHeight ?? 900;
  const minTop = -VIEW_MARGIN;
  const maxBottom = viewHeight + VIEW_MARGIN;

  // If a pressed reading anchor sits below a closing disclosure in the same scrollport, the reading-position owner
  // keeps that anchor stationary on screen rather than pulling it upward toward the closing row.
  const scrollRoot = findScrollContainer(body);
  const pinnedBelow = !opening && hasPinnedAnchorBelow(body, scrollRoot);

  let current: HTMLElement | null = body;
  while (current && current !== scrollRoot && current !== body.ownerDocument.body) {
    const parent: HTMLElement | null = current.parentElement;
    if (!parent) break;

    const isMotionItem = current.hasAttribute("data-motion-key");
    const isMotionContent = current.hasAttribute("data-motion-content");
    if (opening && (isMotionItem || isMotionContent)) {
      // `useListMotion` owns sibling FLIP and outer card reveal at `[data-motion-key]` / `[data-motion-content]` when opening.
      break;
    }

    const style = getComputedStyle(current);
    if (current !== body && hasVisibleSurface(style) && !isMotionItem) {
      surfaces.push({ element: current, radius: nonZeroRadius(style) });
    }

    if (!pinnedBelow) {
      let next = current.nextElementSibling;
      while (next) {
        if (next instanceof HTMLElement && isFlowSibling(next)) {
          const rect = next.getBoundingClientRect();
          // Include zero-height sibling disclosures because a paired disclosure (e.g. collapsed/expanded list swap)
          // can open in the same commit right after this one closes.
          if ((rect.height > 0 || next.hasAttribute("data-disclosure-body")) && rect.bottom >= minTop && rect.top <= maxBottom) {
            siblings.push(next);
          } else if (rect.top > maxBottom) {
            break;
          }
        }
        next = next.nextElementSibling;
      }
    }

    current = parent;
  }

  return { siblings, surfaces };
}

function findScrollContainer(element: HTMLElement): HTMLElement | null {
  let node = element.parentElement;
  while (node && node !== element.ownerDocument.body) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return node;
    node = node.parentElement;
  }
  return element.ownerDocument.body;
}

function hasPinnedAnchorBelow(body: HTMLElement, scope: HTMLElement | null): boolean {
  if (!scope) return false;
  const pinned = scope.querySelector<HTMLElement>("[data-history-keep]");
  if (!pinned || pinned.contains(body)) return false;
  return !!(body.compareDocumentPosition(pinned) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function isFlowSibling(element: HTMLElement): boolean {
  const style = getComputedStyle(element);
  return style.display !== "none" && style.position !== "absolute" && style.position !== "fixed" && style.position !== "sticky";
}

function hasVisibleSurface(style: CSSStyleDeclaration): boolean {
  const bg = style.backgroundColor;
  return !!bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)";
}

function nonZeroRadius(style: CSSStyleDeclaration): string {
  const radius = style.borderRadius?.trim();
  if (!radius || radius === "0px") return "";
  return radius;
}

/** The four numbers of a cubic-bezier() curve, if it is one. */
const bezier = (curve: string) => /^cubic-bezier\(([^)]+)\)$/.exec(curve.trim())?.[1]!.split(",").map(Number);

/** How steep `curve` is `x` of the way through its time: 1 is the pace of a move at one speed. */
function slope(curve: string, x: number) {
  const [x1, y1, x2, y2] = bezier(curve) ?? [];
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined || x >= 1) return 0;
  const at = (a: number, b: number, t: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
  const rate = (a: number, b: number, t: number) => 3 * (1 - t) ** 2 * a + 6 * (1 - t) * t * (b - a) + 3 * t ** 2 * (1 - b);
  let low = 0, high = 1, t = Math.max(0, x);
  for (let step = 0; step < 24; step++) { t = (low + high) / 2; if (at(x1, x2, t) < x) low = t; else high = t; }
  const dx = rate(x1, x2, t);
  return dx > 1e-6 ? rate(y1, y2, t) / dx : 0;
}
