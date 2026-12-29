import {
  duration,
  easing,
  findScrollContainer,
  firstFlowInView,
  flowView,
  FOLD_CLIP_ID,
  FOLD_HELD_ID,
  elapsed,
  glideFlowAround,
  listPace,
  type Step,
  reducedMotion,
  syncStartTimes,
  trackOwnHeight,
  type FlowSiblingGlide,
} from "@/lib/motion";
import { forgetReading, readingKeeper } from "@/lib/keep-reading";
import { askedFor, carryScroll, scheduleFrame, scrollLost, TAKE_OVER_MS, takeOver } from "@/lib/scroll-hub";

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
  /** Synchronously settles scrollTop right after folds commit a layout height change; `closed`: the bodies that closed in it. */
  onHeightCommit: (closed: readonly HTMLElement[]) => void;
  /**
   * For a close the scrollport cannot stand through: `lost` is how far back from where it stands it will have to go
   * once `body` is `shrink` shorter, asked on each frame of the move, and `moveTo` takes it along, so the fold carries
   * it on its own curve rather than it going at the end. `starts` tells it first of one that was turned, to
   * settle where it will stand from what is read then. Without it, as far as the browser's clamp takes it.
   */
  footScroll?: {
    starts: (body: HTMLElement, shrink: number) => void;
    lost: (body: HTMLElement, shrink: number) => number;
    moveTo: (top: number) => void;
  };
};

type Ease = (x: number) => number;
type FoldRecord = { from: number; to: number; time: number; ease: Ease };
type FoldSession = {
  body: HTMLElement;
  animations: Animation[];
  siblingGlides: FlowSiblingGlide[];
  clipAnimation: Animation;
  from: number;
  to: number;
  time: number;
  finalHeight: string;
  shrinks: boolean;
  /** A person turned it, rather than what it holds having changed. */
  turned: boolean;
  /** It is about to be turned or sent on (`holdFold`): it draws on, and stands at its end until then. */
  held: boolean;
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

const closingIn = (scope: HTMLElement): FoldSession[] =>
  [...runningFolds].filter(session => session.shrinks && scope.contains(session.body));

/** Whether a disclosure inside `scope` is closing: its height is on the way down. */
export const isDisclosureClosing = (scope: HTMLElement): boolean => closingIn(scope).length > 0;

/** Whether one of them was turned: not one that only follows what it holds as that gets shorter (`swapped`). */
export const isTurnClosing = (scope: HTMLElement): boolean => closingIn(scope).some(session => session.turned);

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
 * may have grown or shrunk since the last frame was drawn.
 */
export function currentFoldHeight(body: HTMLElement): number {
  const session = activeFolds.get(body);
  const record = lastRecord.get(body);
  if (!session || session.finished || !record) return body.getBoundingClientRect().height;
  return heightAt(record, elapsed(session.clipAnimation));
}

/** The height `record`'s move draws `ms` into it. */
const heightAt = ({ from, to, time, ease }: FoldRecord, ms: number) => Math.max(0, from + (to - from) * ease(ms / time));

/** Cancels any active fold session on `body` and removes its in-flight compositor animations. */
export function cancelFold(body: HTMLElement): void {
  activeFolds.get(body)?.cancel();
}

/**
 * Keeps `body`'s fold from settling until the next one takes over from it or `letFoldGo`. The press that turns it is drawn
 * first (`afterDrawn`), and it may reach its end by then. `over`: the room of the line the press brings back above `body`.
 */
export function holdFold(body: HTMLElement, over = 0): void {
  const session = activeFolds.get(body);
  if (!session) return;
  session.held = true;
  body.style.marginTop = over ? `${-over}px` : "";
}

/** The held fold is wanted after all: it goes on to its end, or settles now when it is there. */
export function letFoldGo(body: HTMLElement, over = 0): void {
  const session = activeFolds.get(body);
  if (!session) return;
  session.held = false;
  body.style.marginTop = over ? `${-over}px` : "";
  if (session.clipAnimation.playState === "finished") commitFolds([session]);
}

/** Finish a surface's disclosures at their committed heights when it leaves view. */
export function settleFolds(scope: HTMLElement): void {
  commitFolds([...runningFolds].filter(session => scope.contains(session.body)));
}

function commitFolds(sessions: FoldSession[]): void {
  const hosts = new Map<FoldAnchorHost, HTMLElement[]>();
  // Folds can finish in the same frame. Clear their transforms and commit all of their heights before any host
  // reads layout to restore the reading position, so each scrollport settles against the complete change.
  for (const session of sessions) {
    const { body, finalHeight } = session;
    session.cancel();
    body.style.height = finalHeight;
    // What a person opens or closes goes where the fold takes it: a kept column is read as it then stands.
    if (session.turned) forgetReading(body);
    const anchor = findFoldAnchor(body);
    if (!anchor) continue;
    const closed = hosts.get(anchor.host) ?? [];
    hosts.set(anchor.host, closed);
    if (session.shrinks && session.turned) closed.push(body);
  }
  for (const [host, closed] of hosts) host.onHeightCommit(closed);
  for (const session of sessions) {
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
    if (!session || session.finished || !session.shrinks) continue;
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
  from: drawn,
  to,
  contentShift = 0,
  over = 0,
  lead = TAKE_OVER_MS,
  carries = false,
  since = performance.now(),
  swapped = false,
  swapStep,
  taken = 0,
  finalHeight,
}: {
  body: HTMLElement;
  clip: HTMLElement;
  held: HTMLElement;
  from: number;
  to: number;
  /** How long, in ms, it goes on along the move it takes over from (`afterDrawn`). */
  lead?: number;
  /** When the work on it began, for a caller that measured for it first. */
  since?: number;
  /** What an open body holds changed (`swap`), with no press: it grows or shrinks as a list's items move (`listPace`). */
  swapped?: boolean;
  /** The step of time a `swapped` body moves over, when what it holds moves over another than a list's (`listPace`). */
  swapStep?: Step;
  /** How far in px the scroller went back as a close started, taken off its content's place (`scrollBack`). */
  contentShift?: number;
  /** While it moves, how far in px `body` is drawn up over what stands above it (a line it folds back into, `useHandOver`). */
  over?: number;
  /** Whether something fades along with it, so it runs its time even where the height stays the same. */
  carries?: boolean;
  /** How far in px layout has already taken the scroller back for this close: given back before the frame is drawn. */
  taken?: number;
  /** Inline `style.height` to apply once the fold completes (`""` for open/auto, `"0px"` or `"<least>px"` for closed). */
  finalHeight: string;
}): FoldSession | null {
  const prevSession = activeFolds.get(body);
  const prevRecord = lastRecord.get(body);
  const moving = prevSession && !prevSession.finished ? prevSession : null;
  const now = performance.now();
  const last = moving && prevRecord ? drawOn(prevRecord, elapsed(moving.clipAnimation), drawn, to, lead) : null;
  // The height it has furthest from `to`: turned back, the move it takes over from still goes a little further.
  const from = last ? last.start : drawn;

  prevSession?.cancel();

  const anchor = findFoldAnchor(body);
  // Which way the height goes, not which way the row turns: a heading that gives way to a taller line grows as it closes.
  const grows = to > from;
  const scrollRoot = findScrollContainer(body, anchor?.scope);
  // The part of the screen this fold keeps to, when its scrollport's owner asks for one.
  const seen = anchor?.host.foldsWhereSeen ? flowView(body, anchor.scope, scrollRoot) : null;
  // A close whose edge ends above the screen would carry what is seen out of sight: it lands at once instead, and the
  // owner holds the first row seen below it where it stands.
  const landsOutOfView = !!seen && !grows && body.getBoundingClientRect().top + to < seen.top;
  const kept = seen && landsOutOfView ? firstFlowInView(body, seen, anchor?.scope) : null;
  if (kept) anchor?.host.keepRow(kept);
  // What changes by itself above what a kept column is read from is not drawn moving: it lands at once, and the column's
  // keeper holds what is read below it.
  const read = swapped && !anchor && scrollRoot ? readingKeeper(scrollRoot)?.first() : null;
  const landsAbove = !!read && isBelow(body, read);
  if (!carries && Math.abs(to - from) < 1 || landsOutOfView || landsAbove || reducedMotion() || typeof clip.animate !== "function" || typeof held.animate !== "function" || body.ownerDocument.hidden || !body.isConnected) {
    body.style.height = finalHeight;
    if (!swapped) forgetReading(body);
    anchor?.host.onHeightCommit(from - to >= 1 && !swapped ? [body] : []);
    return null;
  }

  const pinned = anchor?.host.pinnedRow() ?? null;
  const pinnedBelow = !!pinned && isBelow(body, pinned);

  // Keep layout at the height this move was measured against. The content can resize before its observer retargets
  // the fold, but the clip, surface and following rows must keep the same reference height until then.
  const laidOut = grows ? to : from;
  const scroller = !grows && scrollRoot && scrollRoot !== body.ownerDocument.body ? scrollRoot : null;
  const owner = anchor && scroller === anchor.scope ? anchor.host.footScroll : undefined;
  const moveTo = (top: number) => { if (owner) owner.moveTo(top); else scroller!.scrollTop = top; };
  const scrolled = scroller && taken ? scroller.scrollTop + taken : null;
  body.style.height = `${laidOut}px`;
  if (over) body.style.marginTop = `${-over}px`;
  trackOwnHeight(body, drawn);
  if (grows) {
    // Laid out at its new height from the start, what follows gliding there from where it was.
    if (!swapped) forgetReading(body);
    anchor?.host.onHeightCommit([]);
  }
  // Where the body's edge is drawn against its laid-out bottom, at the start and at the end. A close kept to what is
  // seen starts there: the part of its move below the screen is not drawn, so its edge starts at the screen's bottom.
  const below = seen ? Math.min(0, seen.bottom - body.getBoundingClientRect().bottom) : 0;
  const edge = grows ? { from: from - to, to: 0 } : { from: Math.max(to - from, below), to: to - from };
  const distance = Math.abs(edge.to - edge.from);
  if (!carries && distance < 1) {
    trackOwnHeight(body, null);
    body.style.marginTop = "";
    body.style.height = finalHeight;
    anchor?.host.onHeightCommit(!grows && !swapped ? [body] : []);
    return null;
  }
  // With the height it had laid out again, the scroller stands where it was seen.
  if (scrolled !== null) moveTo(scrolled);
  const shrink = from - to;
  if (!swapped) owner?.starts(body, shrink);
  // Content that swaps alongside a disclosure (a title above a folding preview) follows the same curve.
  const pace = swapped && swapStep !== "unfold" ? listPace(swapStep) : { duration: unfoldTime(distance, duration("unfold"), duration("slow")), easing: easing("unfold") };
  const { time, curve, ease } = last ? goOn(last, laidOut + edge.from, laidOut + edge.to)
    : { time: pace.duration, curve: pace.easing, ease: easeOf(pace.easing) };

  const clipFrames: Keyframe[] = [edge.from, edge.to].map(y => ({ transform: `translate3d(0px, ${y}px, 0px)` }));
  const heldFrames: Keyframe[] = [edge.from, edge.to].map(y => ({ transform: `translate3d(0px, ${-y - contentShift}px, 0px)` }));

  const fill: FillMode = grows ? "backwards" : "both";
  const options: KeyframeAnimationOptions = { duration: time, easing: curve, fill };

  const clipAnimation = clip.animate(clipFrames, { ...options, id: FOLD_CLIP_ID });
  const heldAnimation = held.animate(heldFrames, { ...options, id: FOLD_HELD_ID });
  // With a row held below the body, its owner takes the whole height back as it goes: nothing is carried meanwhile.
  const back = (shorter: number) => owner?.lost(body, shorter) ?? (pinnedBelow ? 0 : scrollLost(scroller!, shorter));
  const flow = glideFlowAround(body, edge, {
    scrolls: scroller ? Math.max(0, back(shrink)) : 0,
    duration: time,
    easing: curve,
    fill,
    pinned,
    pinnedBelow,
    scope: anchor?.scope,
    scrollRoot,
    siblingId: FOLD_SIBLING_ID,
    surfaceId: FOLD_SURFACE_ID,
    adds: true,
  });
  const animations: Animation[] = [clipAnimation, heldAnimation, ...flow.animations];
  const siblingGlides = flow.siblingGlides;
  if (last?.path.length) takeOver(animations, now, lead);
  else {
    syncStartTimes(animations);
    askedFor(animations, since);
  }

  const record = { from: laidOut + edge.from, to: laidOut + edge.to, time, ease };
  lastRecord.set(body, record);

  const session: FoldSession = {
    body,
    animations,
    siblingGlides,
    clipAnimation,
    from,
    to,
    time,
    finalHeight,
    shrinks: !grows,
    turned: !swapped,
    held: false,
    finished: false,
    cancel() {
      if (session.finished) return;
      session.finished = true;
      runningFolds.delete(session);
      if (activeFolds.get(body) === session) activeFolds.delete(body);
      trackOwnHeight(body, null);
      body.style.marginTop = "";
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
  if (scroller && scroller.scrollTop > 0) {
    carryScroll(session, scroller, {
      shrink,
      // The animation's own time: nothing has moved on screen while it waits to start.
      progress: () => ease(Number(session.clipAnimation.currentTime ?? 0) / time),
      left: back,
      moveTo,
      live: () => !session.finished,
    });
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
    commitFolds([...runningFolds].filter(each => !each.held && each.clipAnimation.playState === "finished"));
  }, () => session.cancel());

  return session;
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
/** Where on a curve with control points `x1` and `x2` along its time it stands `x` of the way through that time. */
function solve(x1: number, x2: number, x: number) {
  let low = 0, high = 1, t = Math.max(0, x);
  for (let step = 0; step < 24; step++) { t = (low + high) / 2; if (along(x1, x2, t) < x) low = t; else high = t; }
  return t;
}

/** How far through its move `curve` has carried it, `x` of the way through its time (at one speed when not a curve). */
function easeOf(curve: string): Ease {
  const [x1, y1, x2, y2] = bezier(curve) ?? [];
  return x => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) return x;
    return along(y1, y2, solve(x1, x2, x));
  };
}

/** How often, in ms, a move that takes over from another is drawn from its heights rather than a curve. */
const STEP = 8;

/** A move taken over: the heights it goes on to draw, one a STEP, where it is `turn`ed from, and its speed there in px a ms. */
type DrawnOn = { path: number[]; start: number; turn: number; speed: number };

/**
 * What `last`, `ms` into its move and drawn at `drawn`, goes on to draw for `lead` ms, no further than `to`. One
 * that has ended draws nothing more. `start`: the height of these furthest from `to`.
 */
function drawOn(last: FoldRecord, ms: number, drawn: number, to: number, lead: number): DrawnOn {
  const shift = drawn - heightAt(last, ms), side = Math.sign(to - drawn);
  const at = (later: number) => {
    const height = heightAt(last, ms + later) + shift;
    return side * height > side * to ? to : height;
  };
  const steps = ms < last.time ? Math.round(lead / STEP) : 0;
  const path = Array.from({ length: steps }, (_, n) => at(n * STEP)), turn = at(steps * STEP);
  const way = side || Math.sign(drawn - turn);
  return { path, turn, speed: at(steps * STEP + 1) - turn, start: way * Math.min(way * drawn, way * turn, ...path.map(height => way * height)) };
}

/** The move from `from` to `to` along `last`, then on to `to` from where that one is turned: at the speed it has there if it goes that way, else from rest. */
function goOn(last: DrawnOn, from: number, to: number): { time: number; curve: string; ease: Ease } {
  // How far along from `from` to `to`; a close kept to what is seen (`below`) stands at `from` until its edge comes there.
  const along = (height: number) => from === to ? 0 : Math.min(1, Math.max(0, (height - from) / (to - from)));
  const turned = along(last.turn), left = (1 - turned) * Math.abs(to - from);
  const rest = unfoldTime(left, duration("unfold"), duration("slow"));
  const unfold = easing("unfold"), [x1, , x2, y2] = bezier(unfold) ?? [];
  const slope = left ? last.speed * Math.sign(to - from) * rest / left : 0;
  const after = easeOf(x1 !== undefined ? `cubic-bezier(${x1}, ${Math.min(1, Math.max(0, x1 * slope))}, ${x2}, ${y2})` : unfold);
  const steps = Math.ceil(rest / STEP);
  const points = [...last.path.map(along), ...Array.from({ length: steps + 1 }, (_, n) => turned + (1 - turned) * after(n / steps))];
  return {
    time: (points.length - 1) * STEP,
    curve: `linear(${points.map(point => point.toFixed(4)).join(", ")})`,
    ease: x => {
      const at = Math.min(1, Math.max(0, x)) * (points.length - 1), n = Math.min(points.length - 2, Math.floor(at));
      return points[n]! + (points[n + 1]! - points[n]!) * (at - n);
    },
  };
}
