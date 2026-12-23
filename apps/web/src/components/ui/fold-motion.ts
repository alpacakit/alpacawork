import {
  duration,
  easing,
  findScrollContainer,
  firstFlowInView,
  flowView,
  FOLD_CLIP_ID,
  glideFlowAround,
  reducedMotion,
  syncStartTimes,
  trackOwnHeight,
  type FlowSiblingGlide,
} from "@/lib/motion";
import { scheduleFrame } from "@/lib/scroll-hub";

const FOLD_HELD_ID = "fold-held";
const FOLD_SIBLING_ID = "fold-sibling";
const FOLD_SURFACE_ID = "fold-surface";

const SHORT = 160;
const LONG = 640;

export type FoldAnchorHost = {
  /** The row currently held stationary in this scrollport, if any. */
  pinnedRow: () => HTMLElement | null;
  /** Holds `row` where it stands on the screen through the next height commits, as a row a person pressed. */
  keepRow: (row: HTMLElement) => void;
  /**
   * Whether a fold here moves only what is seen of the scrollport: a close starts its edge no lower than the
   * scrollport's bottom and, when that edge would end above its top, lands at once with the first row seen below it
   * held by `keepRow`. Otherwise a fold moves its whole height.
   */
  foldsWhereSeen: boolean;
  /** Synchronously settles scrollTop right after a fold commits a layout height change. */
  onHeightCommit: () => void;
  /**
   * For a close the scrollport cannot stand through: `lost` is how far back from where it stands it will have to go
   * once `body` is `shrink` shorter, asked on each frame of the move, and `moveTo` takes it along, so the fold carries
   * it on its own curve rather than it going at the end. Without it, as far as the browser's clamp takes it.
   */
  footScroll?: { lost: (body: HTMLElement, shrink: number) => number; moveTo: (top: number) => void };
};

type FoldRecord = { from: number; to: number; at: number; time: number; curve: string };
type FoldSession = {
  body: HTMLElement;
  clip: HTMLElement;
  held: HTMLElement;
  animations: Animation[];
  siblingGlides: FlowSiblingGlide[];
  clipAnimation: Animation;
  from: number;
  to: number;
  time: number;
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
type FoldListener = (body: HTMLElement) => void;
const settledListeners = new Set<FoldListener>();
const frameListeners = new Set<FoldListener>();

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

function currentGlideY(glide: FlowSiblingGlide): number {
  if (glide.animation.playState !== "running") return 0;
  const progress = glide.animation.effect?.getComputedTiming().progress;
  const t = typeof progress === "number" && Number.isFinite(progress) ? progress : 0;
  return glide.fromY + (glide.toY - glide.fromY) * t;
}

/** How long a disclosure takes to move `distance` px: up to SHORT px, `short`; LONG px or more, `long`; between, in proportion. */
export function unfoldTime(distance: number, short: number, long: number) {
  const span = Math.min(1, Math.max(0, (distance - SHORT) / (LONG - SHORT)));
  return Math.round(short + (long - short) * span);
}

/** Whether `move` is an active compositor fold animation owned by `fold-motion`. */
export function isFoldAnimation(move: Animation): boolean {
  return move.playState === "running" && move.id === FOLD_CLIP_ID;
}

/** Active compositor fold animations inside `scope` (itself and descendants). */
export function foldMoves(scope: Element | null | undefined): Animation[] {
  return (scope?.getAnimations?.({ subtree: true }) ?? []).filter(isFoldAnimation);
}

/** Whether `body`'s own fold is under way: not one of the disclosures it holds, which move inside it on their own. */
export function isFolding(body: HTMLElement): boolean {
  const session = activeFolds.get(body);
  return !!session && !session.finished;
}

/** Whether a disclosure inside `scope` is closing. */
export function isDisclosureClosing(scope: HTMLElement): boolean {
  return [...runningFolds].some(session => session.closing && !session.finished && scope.contains(session.body));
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

function subscribe(listeners: Set<FoldListener>, scope: Element | null | undefined, listener: FoldListener): () => void {
  if (!scope) return () => {};
  const entry: FoldListener = body => {
    if (scope === body || scope.contains(body)) listener(body);
  };
  listeners.add(entry);
  return () => { listeners.delete(entry); };
}

/**
 * Subscribes to completed fold transitions inside `scope` (itself and descendants), invoked right after `fold-motion`
 * cancels its compositor animations and commits the final height. Returns an unsubscribe function.
 */
export function onFoldSettled(scope: Element | null | undefined, listener: FoldListener): () => void {
  return subscribe(settledListeners, scope, listener);
}

/**
 * Subscribes to the frames of folds under way inside `scope`, for what draws itself from where things stand: a move
 * changes no size, so nothing else tells of it. Their end is `onFoldSettled`'s. Returns an unsubscribe function.
 */
export function onFoldFrame(scope: Element | null | undefined, listener: FoldListener): () => void {
  return subscribe(frameListeners, scope, listener);
}

/**
 * Height in px a disclosure body is drawn at: where its move has got, from the move's own time, while one is under way;
 * otherwise its laid-out height. The move is read from its time, not from where its clip is laid out: what the body holds
 * may have grown or shrunk since the last frame was drawn, and a move the compositor has started is drawn on before the
 * page is told when it started.
 */
export function currentFoldHeight(body: HTMLElement): number {
  const session = activeFolds.get(body);
  const record = lastRecord.get(body);
  if (!session || session.finished || !record) return body.getBoundingClientRect().height;
  return Math.max(0, record.from + (record.to - record.from) * eased(record.curve, elapsed(session, record) / record.time));
}

/**
 * How long a fold has been moving, in ms, up to now. The page's own reading stops at its last frame, while the compositor
 * goes on drawing when the page is busy; a move whose start the compositor has not yet reported is taken from when it
 * was asked for.
 */
function elapsed(session: FoldSession, record: FoldRecord): number {
  const start = session.clipAnimation.startTime;
  return performance.now() - (start === null ? record.at : Number(start));
}

/** Cancels any active fold session on `body` and removes its in-flight compositor animations. */
export function cancelFold(body: HTMLElement): void {
  activeFolds.get(body)?.cancel();
}

/** Finish a surface's disclosures at their committed heights when it leaves view. */
export function settleFolds(scope: HTMLElement): void {
  commitFolds([...runningFolds].filter(session => scope.contains(session.body)));
}

function commitFolds(sessions: FoldSession[]): void {
  const hosts = new Set<FoldAnchorHost>();
  // Folds can finish in the same frame. Clear their transforms and commit all of their heights before any host
  // reads layout to restore the reading position, so each scrollport settles against the complete change.
  for (const session of sessions) {
    const { body, finalHeight } = session;
    session.cancel();
    body.style.height = finalHeight;
    const anchor = findFoldAnchor(body);
    if (anchor) hosts.add(anchor.host);
  }
  for (const host of hosts) host.onHeightCommit();
  for (const session of sessions) {
    session.onFinish?.();
    for (const listener of [...settledListeners]) listener(session.body);
  }
}

/**
 * Total height (px) currently being folded away by closing descendant disclosures inside `scope`, together with the
 * longest duration (ms) among them. Reads in-memory fold sessions with zero forced layout.
 */
export function closingFoldSummary(scope: HTMLElement | null | undefined): { height: number; duration: number } {
  if (!scope) return { height: 0, duration: 0 };
  let height = 0;
  let maxDuration = 0;
  for (const body of scope.querySelectorAll<HTMLElement>("[data-disclosure-body]")) {
    const session = activeFolds.get(body);
    if (!session || session.finished || !session.closing) continue;
    height += Math.max(0, session.from - session.to);
    maxDuration = Math.max(maxDuration, session.time);
  }
  return { height, duration: maxDuration };
}

/**
 * Runs a single compositor-only fold/unfold transition on `body` (`[data-disclosure-body]`) using:
 * - Two-layer pure `translate3d` clipping (`clip` + counter-translated `held`) so text stays stationary and never distorts.
 * - Where the scrollport's reading-position owner asks for it (`foldsWhereSeen`), a close moves only where it is seen:
 *   its edge starts no lower than the scrollport's bottom, and a close whose edge would end above its top lands at
 *   once, the owner holding the first row seen below it where it stands.
 * - Pure `translate3d` FLIP on following siblings drawn in sight during the move so surrounding layout shifts move
 *   without per-frame layout, unless the scrollport's reading-position owner holds a pinned row below `body` (in which
 *   case siblings stay still and the owner compensates `scrollTop` symmetrically when height commits).
 * - Synchronized surface edges on ancestor surfaces explicitly marked with `data-fold-surface` via `glideFlowAround`
 *   (`glideSurfaceEdge`, by `transform` both ways) so card fills and rounded corners keep pace with the gliding siblings
 *   without clipping hit-testing.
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
  const moving = preserveVelocity !== false && prevSession && !prevSession.finished ? prevSession : null;
  const speed = prevRecord && moving
    ? (prevRecord.to - prevRecord.from) * slope(prevRecord.curve, elapsed(moving, prevRecord) / prevRecord.time) / prevRecord.time
    : 0;

  prevSession?.cancel();

  const anchor = findFoldAnchor(body);
  const opening = to > from;
  const scrollRoot = findScrollContainer(body, anchor?.scope);
  // The part of the screen this fold keeps to, when its scrollport's owner asks for one.
  const seen = anchor?.host.foldsWhereSeen ? flowView(body, anchor.scope, scrollRoot) : null;
  // A close whose edge ends above the screen would carry what is seen out of sight: it lands at once instead, and the
  // owner holds the first row seen below it where it stands.
  const landsOutOfView = !!seen && !opening && body.getBoundingClientRect().top + to < seen.top;
  const kept = seen && landsOutOfView ? firstFlowInView(body, seen, anchor?.scope) : null;
  if (kept) anchor?.host.keepRow(kept);
  if (Math.abs(to - from) < 1 || landsOutOfView || reducedMotion() || typeof clip.animate !== "function" || typeof held.animate !== "function" || body.ownerDocument.hidden) {
    body.style.height = finalHeight;
    anchor?.host.onHeightCommit();
    return null;
  }

  const pinned = anchor?.host.pinnedRow() ?? null;
  const pinnedBelow = !!pinned && isBelow(body, pinned);

  // Keep layout at the height this move was measured against. The content can resize before its observer retargets
  // the fold, but the clip, surface and following rows must keep the same reference height until then.
  const laidOut = opening ? to : from;
  body.style.height = `${laidOut}px`;
  trackOwnHeight(body, from);
  if (opening) anchor?.host.onHeightCommit();
  // Where the body's edge is drawn against its laid-out bottom, at the start and at the end. A close kept to what is
  // seen starts there: the part of its move below the screen is not drawn, so its edge starts at the screen's bottom.
  const below = seen ? Math.min(0, seen.bottom - body.getBoundingClientRect().bottom) : 0;
  const edge = opening ? { from: from - to, to: 0 } : { from: Math.max(to - from, below), to: to - from };
  const distance = Math.abs(edge.to - edge.from);
  if (distance < 1) {
    trackOwnHeight(body, null);
    body.style.height = finalHeight;
    anchor?.host.onHeightCommit();
    return null;
  }
  const time = unfoldTime(distance, duration("unfold"), duration("slow"));
  const unfold = easing("unfold");
  const [x1, , x2, y2] = bezier(unfold) ?? [];
  const startSlope = Math.max(0, speed * Math.sign(to - from)) * time / distance;
  const curve = startSlope > 0 && x1 !== undefined
    ? `cubic-bezier(${x1}, ${Math.min(1, x1 * startSlope).toFixed(3)}, ${x2}, ${y2})`
    : unfold;

  const clipFrames: Keyframe[] = [edge.from, edge.to].map(y => ({ transform: `translate3d(0px, ${y}px, 0px)` }));
  const heldFrames: Keyframe[] = [edge.from, edge.to].map(y => ({ transform: `translate3d(0px, ${-y - contentShift}px, 0px)` }));

  const fill: FillMode = opening ? "none" : "forwards";
  const options: KeyframeAnimationOptions = { duration: time, easing: curve, fill };

  const clipAnimation = clip.animate(clipFrames, { ...options, id: FOLD_CLIP_ID });
  const heldAnimation = held.animate(heldFrames, { ...options, id: FOLD_HELD_ID });
  const flow = glideFlowAround(body, edge, {
    duration: time,
    easing: curve,
    fill,
    pinned,
    pinnedBelow,
    scope: anchor?.scope,
    scrollRoot,
    siblingId: FOLD_SIBLING_ID,
    surfaceId: FOLD_SURFACE_ID,
    startTime: clipAnimation.startTime,
  });
  const animations: Animation[] = [clipAnimation, heldAnimation, ...flow.animations];
  const siblingGlides = flow.siblingGlides;
  syncStartTimes(animations, clipAnimation.startTime);

  const record = { from: laidOut + edge.from, to: laidOut + edge.to, at: performance.now(), time, curve };
  lastRecord.set(body, record);

  const session: FoldSession = {
    body,
    clip,
    held,
    animations,
    siblingGlides,
    clipAnimation,
    from,
    to,
    time,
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
      flow.cleanup();
      session.siblingGlides = [];
    },
  };
  activeFolds.set(body, session);
  runningFolds.add(session);

  // A close near the foot of its scroller leaves it less to scroll than where it stands, so what is above comes down:
  // carried back along the fold's own curve, rather than at once as the height goes.
  const scroller = !opening && scrollRoot && scrollRoot !== body.ownerDocument.body ? scrollRoot : null;
  if (scroller && scroller.scrollTop > 0) {
    const owner = anchor && scroller === anchor.scope ? anchor.host.footScroll : undefined;
    const shrink = from - to;
    let done = 0;
    const follow = () => {
      if (session.finished) return;
      // The animation's own time: nothing has moved on screen while it waits to start.
      const progress = eased(curve, Number(session.clipAnimation.currentTime ?? 0) / time);
      // Asked on every frame, and from where it stands then: what the scroller holds may be laid out or let go while
      // the fold moves, and it may be scrolled by hand.
      const left = owner?.lost(body, shrink)
        ?? scroller.scrollTop - Math.max(0, scroller.scrollHeight - shrink - scroller.clientHeight);
      if (left >= 1 && progress > done) {
        const at = scroller.scrollTop - left * Math.min(1, (progress - done) / (1 - done));
        if (owner) owner.moveTo(at);
        else scroller.scrollTop = at;
      }
      done = progress;
      if (progress < 1) scheduleFrame(session, "write", follow);
    };
    scheduleFrame(session, "write", follow);
  }

  // Told after the scroll above has moved, so what draws from the frame reads where things stand in it.
  const tell = () => {
    if (session.finished) return;
    for (const listener of [...frameListeners]) listener(body);
    scheduleFrame(tell, "write", tell);
  };
  if (frameListeners.size) scheduleFrame(tell, "write", tell);

  void clipAnimation.finished.then(() => {
    if (session.finished) return;
    commitFolds([...runningFolds].filter(each => each.clipAnimation.playState === "finished"));
  }, () => {
    if (session.finished) return;
    runningFolds.delete(session);
    if (activeFolds.get(body) === session) activeFolds.delete(body);
    trackOwnHeight(body, null);
    flow.cleanup();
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

function findFoldAnchor(element: HTMLElement): { scope: HTMLElement; host: FoldAnchorHost } | null {
  let node = element.parentElement;
  while (node) {
    const host = foldAnchors.get(node);
    if (host) return { scope: node, host };
    node = node.parentElement;
  }
  return null;
}

function isBelow(body: HTMLElement, target: HTMLElement): boolean {
  if (target === body || target.contains(body) || body.contains(target)) return false;
  return !!(body.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING);
}
/** The four numbers of a cubic-bezier() curve, if it is one. */
const bezier = (curve: string) => /^cubic-bezier\(([^)]+)\)$/.exec(curve.trim())?.[1]!.split(",").map(Number);

const along = (a: number, b: number, t: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
const rate = (a: number, b: number, t: number) => 3 * (1 - t) ** 2 * a + 6 * (1 - t) * t * (b - a) + 3 * t ** 2 * (1 - b);
/** Where on a curve with control points `x1` and `x2` along its time it stands `x` of the way through that time. */
function solve(x1: number, x2: number, x: number) {
  let low = 0, high = 1, t = Math.max(0, x);
  for (let step = 0; step < 24; step++) { t = (low + high) / 2; if (along(x1, x2, t) < x) low = t; else high = t; }
  return t;
}

/** How far through its move `curve` has carried it, `x` of the way through its time (at one speed when not a curve). */
function eased(curve: string, x: number) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const [x1, y1, x2, y2] = bezier(curve) ?? [];
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) return x;
  return along(y1, y2, solve(x1, x2, x));
}

/** How steep `curve` is `x` of the way through its time: 1 is the pace of a move at one speed. */
function slope(curve: string, x: number) {
  const [x1, y1, x2, y2] = bezier(curve) ?? [];
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined || x >= 1) return 0;
  const t = solve(x1, x2, x);
  const dx = rate(x1, x2, t);
  return dx > 1e-6 ? rate(y1, y2, t) / dx : 0;
}
