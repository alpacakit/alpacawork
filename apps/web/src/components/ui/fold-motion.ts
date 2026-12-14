import { clipGrowingSurface, duration, easing, FOLD_CLIP_ID, reducedMotion, stopSurfaceFrame, trackOwnHeight } from "@/lib/motion";
import { scheduleFrame } from "@/lib/scroll-hub";

const FOLD_HELD_ID = "fold-held";
const FOLD_SIBLING_ID = "fold-sibling";
const FOLD_SURFACE_ID = "fold-surface";

const SHORT = 160;
const LONG = 640;
const VIEW_MARGIN = 200;

export type FoldAnchorHost = {
  /** The row currently held stationary in this scrollport, if any. */
  pinnedRow: () => HTMLElement | null;
  /** Synchronously settles scrollTop right after a fold commits a layout height change. */
  onHeightCommit: () => void;
};

type SiblingGlide = {
  element: HTMLElement;
  animation: Animation;
  fromY: number;
  toY: number;
};

type FoldRecord = { from: number; to: number; at: number; time: number; curve: string };
type FoldSession = {
  body: HTMLElement;
  clip: HTMLElement;
  held: HTMLElement;
  animations: Animation[];
  siblingGlides: SiblingGlide[];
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
const runningFolds = new Set<FoldSession>();
const lastRecord = new WeakMap<HTMLElement, FoldRecord>();
const foldAnchors = new WeakMap<HTMLElement, FoldAnchorHost>();
type FoldSettledListener = (body: HTMLElement) => void;
const settledListeners = new Set<FoldSettledListener>();

/** Registers the scrollport's single reading-position owner so folds query the pinned row and commit height symmetrically. */
export function registerFoldAnchor(scope: HTMLElement, host: FoldAnchorHost): () => void {
  foldAnchors.set(scope, host);
  return () => {
    if (foldAnchors.get(scope) === host) foldAnchors.delete(scope);
  };
}

/**
 * Cancels in-flight sibling glides on folds above `pinned` inside `scope` when `pinned` becomes the newly held row.
 * Returns the vertical transform offset (in px) just removed from `pinned` (or an ancestor inside `scope`) so the
 * reading-position owner can anchor `pinned` at the exact visual position where the user pressed it.
 */
export function syncFoldsToPinnedRow(scope: HTMLElement, pinned: HTMLElement): number {
  let removedShiftY = 0;
  for (const session of runningFolds) {
    if (session.finished || !scope.contains(session.body) || !isBelow(session.body, pinned)) continue;
    if (!session.siblingGlides.length) continue;
    for (const glide of session.siblingGlides) {
      if (glide.element === pinned || (scope.contains(glide.element) && glide.element.contains(pinned))) {
        removedShiftY += currentGlideY(glide);
      }
      glide.animation.cancel();
      const index = session.animations.indexOf(glide.animation);
      if (index !== -1) session.animations.splice(index, 1);
    }
    session.siblingGlides = [];
  }
  return removedShiftY;
}

function currentGlideY(glide: SiblingGlide): number {
  if (glide.animation.playState !== "running") return 0;
  const progress = glide.animation.effect?.getComputedTiming().progress;
  const t = typeof progress === "number" && Number.isFinite(progress) ? progress : 0;
  return glide.fromY + (glide.toY - glide.fromY) * t;
}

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
 * - Pure `translate3d` FLIP on visible following siblings so surrounding layout shifts move without per-frame layout,
 *   unless the scrollport's reading-position owner holds a pinned row below `body` (in which case siblings stay still
 *   and the owner compensates `scrollTop` symmetrically when height commits).
 * - Synchronized `clip-path: inset(...)` on ancestor surfaces explicitly marked with `data-fold-surface` so card
 *   bottom edges and rounded corners follow the fold without bleeding behind moving siblings.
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

  const anchor = findFoldAnchor(body);
  const distance = Math.abs(to - from);
  if (distance < 1 || reducedMotion() || typeof clip.animate !== "function" || typeof held.animate !== "function" || body.ownerDocument.hidden) {
    body.style.height = finalHeight;
    anchor?.host.onHeightCommit();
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

  const pinned = anchor?.host.pinnedRow() ?? null;
  const pinnedBelow = !!pinned && isBelow(body, pinned);
  const { siblings, surfaces } = collectAffected(body, pinned, pinnedBelow);

  // Layout once: opening lays out at the final height immediately and settles any pinned row in the same turn;
  // closing holds `from` until finish so content stays painted while folding and collapses in one layout pass at the end.
  body.style.height = opening ? finalHeight : `${from}px`;
  trackOwnHeight(body, from);
  if (opening) anchor?.host.onHeightCommit();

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

  const siblingFromY = opening ? -delta : 0;
  const siblingToY = opening ? 0 : -delta;
  const siblingFrames: Keyframe[] = [
    { transform: `translate3d(0px, ${siblingFromY}px, 0px)` },
    { transform: `translate3d(0px, ${siblingToY}px, 0px)` },
  ];

  const siblingGlides: SiblingGlide[] = [];
  for (const sibling of siblings) {
    if (typeof sibling.animate !== "function") continue;
    const animation = sibling.animate(siblingFrames, { ...options, id: FOLD_SIBLING_ID, composite: "add" });
    animations.push(animation);
    siblingGlides.push({ element: sibling, animation, fromY: siblingFromY, toY: siblingToY });
  }

  const surfaceCleanups: (() => void)[] = [];
  for (const { element, radius } of surfaces) {
    if (typeof element.animate !== "function") continue;
    if (opening) {
      const surfaceFrame = clipGrowingSurface(element, delta, radius, { ...options, id: FOLD_SURFACE_ID });
      if (surfaceFrame) {
        animations.push(surfaceFrame.animation);
        surfaceCleanups.push(surfaceFrame.cleanup);
      }
    } else {
      stopSurfaceFrame(element);
      const round = radius ? ` round ${radius}` : "";
      const surfaceFrames: Keyframe[] = [
        { clipPath: `inset(0px 0px 0px 0px${round})` },
        { clipPath: `inset(0px 0px ${delta}px 0px${round})` },
      ];
      animations.push(element.animate(surfaceFrames, { ...options, id: FOLD_SURFACE_ID }));
    }
  }
  const cleanupSurfaces = () => {
    for (const stop of surfaceCleanups) stop();
  };

  const baseStart = clipAnimation.startTime;
  if (baseStart !== null && baseStart !== undefined) {
    for (let index = 1; index < animations.length; index++) {
      animations[index]!.startTime = baseStart;
    }
  }

  lastRecord.set(body, { from, to, at: performance.now(), time, curve });

  const session: FoldSession = {
    body,
    clip,
    held,
    animations,
    siblingGlides,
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
      runningFolds.delete(session);
      if (activeFolds.get(body) === session) activeFolds.delete(body);
      trackOwnHeight(body, null);
      for (const anim of session.animations) {
        anim.cancel();
      }
      cleanupSurfaces();
      session.siblingGlides = [];
    },
  };
  activeFolds.set(body, session);
  runningFolds.add(session);

  const settle = () => {
    if (session.finished) return;
    session.finished = true;
    runningFolds.delete(session);
    if (activeFolds.get(body) === session) activeFolds.delete(body);
    trackOwnHeight(body, null);
    // Cancel forwards-filled closing animations in the same turn as setting the collapsed height so siblings never jump.
    for (const anim of session.animations) {
      anim.cancel();
    }
    cleanupSurfaces();
    session.siblingGlides = [];
    body.style.height = finalHeight;
    findFoldAnchor(body)?.host.onHeightCommit();
    onFinish?.();
    for (const listener of [...settledListeners]) listener(body);
  };

  void clipAnimation.finished.then(settle, () => {
    runningFolds.delete(session);
    if (activeFolds.get(body) === session) activeFolds.delete(body);
    trackOwnHeight(body, null);
    cleanupSurfaces();
    session.finished = true;
    session.siblingGlides = [];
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
 * Walks ancestors from `body` up to the nearest scroll container (or registered fold-anchor scope) to collect:
 * 1. Visible following siblings that should glide via compositor FLIP (`translate3d`), omitted symmetrically on both
 *    open and close when the scrollport's pinned row sits below `body`.
 * 2. Ancestor surfaces explicitly marked with `data-fold-surface` whose bottom edge should clip in sync so card
 *    backgrounds and rounded corners follow the fold without bleeding behind moving siblings.
 */
function collectAffected(body: HTMLElement, pinned: HTMLElement | null, pinnedBelow: boolean): {
  siblings: HTMLElement[];
  surfaces: SurfaceTarget[];
} {
  const siblings: HTMLElement[] = [];
  const surfaces: SurfaceTarget[] = [];
  const viewHeight = body.ownerDocument.defaultView?.innerHeight ?? 900;
  const minTop = -VIEW_MARGIN;
  const maxBottom = viewHeight + VIEW_MARGIN;

  const scrollRoot = findScrollContainer(body);

  let current: HTMLElement | null = body;
  while (current && current !== scrollRoot && current !== body.ownerDocument.body) {
    const parent: HTMLElement | null = current.parentElement;
    if (!parent) break;

    if (current !== body && current.hasAttribute("data-fold-surface") && (!pinnedBelow || !pinned?.contains(current) && !current.contains(pinned))) {
      surfaces.push({ element: current, radius: nonZeroRadius(getComputedStyle(current)) });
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

function findFoldAnchor(element: HTMLElement): { scope: HTMLElement; host: FoldAnchorHost } | null {
  let node = element.parentElement;
  while (node) {
    const host = foldAnchors.get(node);
    if (host) return { scope: node, host };
    node = node.parentElement;
  }
  return null;
}

function findScrollContainer(element: HTMLElement): HTMLElement | null {
  let node = element.parentElement;
  while (node && node !== element.ownerDocument.body) {
    if (foldAnchors.has(node)) return node;
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return node;
    node = node.parentElement;
  }
  return element.ownerDocument.body;
}

function isBelow(body: HTMLElement, target: HTMLElement): boolean {
  if (target === body || target.contains(body) || body.contains(target)) return false;
  return !!(body.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function isFlowSibling(element: HTMLElement): boolean {
  const style = getComputedStyle(element);
  return style.display !== "none" && style.position !== "absolute" && style.position !== "fixed" && style.position !== "sticky";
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
