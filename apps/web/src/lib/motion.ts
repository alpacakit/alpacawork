import { useEffect, useLayoutEffect, useRef, useState, type DependencyList, type RefObject } from "react";
import { STYLE_ATTRIBUTES_META, extractStyleAttributes } from "./style-attributes";
import { drawnNow, pickVisibleCandidates } from "./visible-rows";
import { layoutTop } from "./reading-scroll";
import { afterDrawn, carryScroll, keptScroll, onHandScroll, scrollLost } from "./scroll-hub";
import { keepReading, type ReadingKeeper } from "./keep-reading";

/**
 * The motion rules for what script moves: the same steps and curves styles.css names, read from it, so a Web
 * Animation and a class are timed alike and reduced motion changes both in one place.
 */
export type Step = "fast" | "base" | "sweep" | "slow" | "unfold" | "tint" | "flash" | "travel" | "read" | "stamp" | "fling" | "rise" | "beat" | "notice";
type Curve = "out" | "sweep" | "in" | "in-out" | "pop" | "fling" | "rise" | "move" | "unfold";

/**
 * The sheet's values, each read once until reduced motion is switched: reading one works out the page's style, and an
 * element animated in a commit that has just changed the page would otherwise pay for that once per element.
 */
const tokens = new Map<string, string>();
let reduceQuery: MediaQueryList | undefined;
function token(name: string) {
  if (!reduceQuery) {
    reduceQuery = matchMedia("(prefers-reduced-motion: reduce)");
    reduceQuery.addEventListener?.("change", () => tokens.clear());
  }
  let value = tokens.get(name);
  if (value === undefined) {
    value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    // Not yet in the sheet (it has not loaded): read again next time.
    if (value) tokens.set(name, value);
  }
  return value;
}
/** A step's length in ms (reduced motion has already shortened it); the built sheet may say it in seconds (".2s"). */
export function duration(step: Step) {
  const value = token(`--motion-${step}`);
  const amount = Number.parseFloat(value) || 0;
  return value.endsWith("ms") || !value.endsWith("s") ? amount : amount * 1000;
}
export const easing = (curve: Curve) => token(`--ease-${curve}`) || "ease";
/** Items of a list changing places, and the room they stand in growing or shrinking with them: one length and curve.
 *  A list whose items travel most of its height in one move takes a longer step. */
export const listPace = (step: Step = "base") => ({ duration: duration(step), easing: easing("move") });
/** Something coming into its place or going from it, as it fades: one length and curve. */
export const appearPace = () => ({ duration: duration("base"), easing: easing("out") });
/** A distance things travel, none under reduced motion (said here too: a script cannot wait for the sheet's rule). */
export const distance = (name: "shift" | "shift-far") => reducedMotion() ? 0 : Number.parseFloat(token(`--motion-${name}`)) || 0;
export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** How a jump scrolls: glides, or goes at once under reduced motion (a script's smooth scroll ignores the CSS rule). */
export const scrollMotion = (): ScrollBehavior => reducedMotion() ? "auto" : "smooth";

/**
 * The page's frames as the motions drawn on them have seen them: the last frame's stamp, the last three gaps, and the
 * usual gap (their middle one, eased; a 60 Hz display until a motion has run). It learns once per frame, however many
 * motions share that frame and in whatever order they are called.
 */
const frames = { stamp: Number.NEGATIVE_INFINITY, gaps: [1000 / 60, 1000 / 60, 1000 / 60], usual: 1000 / 60 };
/**
 * Learns from the gap before the frame at `stamp`, measured from the page's last frame or the motion's own (`since`),
 * whichever is later. A gap under 4 ms (a frame with no time before it) teaches nothing, and one counts no longer than
 * 1.5 usual gaps: a page held up for a few frames is not a slower display, while a display that is slower is learnt within frames.
 */
function seeFrame(stamp: number, since: number) {
  if (stamp === frames.stamp) return;
  const gap = stamp - Math.max(frames.stamp, since);
  frames.stamp = stamp;
  if (gap < 4) return;
  frames.gaps = [...frames.gaps.slice(1), Math.min(gap, 1.5 * frames.usual)];
  frames.usual += ([...frames.gaps].sort((a, b) => a - b)[1]! - frames.usual) * 0.2;
}
/** The page's usual gap between frames, in ms: how far on something already moving is at the first frame it is drawn. */
export const usualFrame = () => frames.usual;
/**
 * A motion's own time, for one drawn frame by frame from requestAnimationFrame's stamps. WebKit (Safari) stamps a frame
 * with when its rendering update ran, rounded to the millisecond and later while the page is busy, rather than with the
 * display's even beat, so a position taken straight from its stamps steps unevenly on screen. This clock steps by the
 * page's usual gap between frames, and closes a tenth of its distance to the stamps each frame, counting no more than two
 * usual gaps of it: a page held up longer pauses the motion instead of jumping it. Every frame so moves 0.8 to 1.2 usual
 * gaps. Call it with each frame's stamp after the one it starts from.
 */
export function frameClock(start: number) {
  let at = start, last = start, dropped = 0;
  return (stamp: number) => {
    seeFrame(stamp, last);
    last = stamp;
    const usual = frames.usual, off = stamp - dropped - (at + usual), kept = Math.max(-2 * usual, Math.min(2 * usual, off));
    dropped += off - kept;
    at += usual + kept * 0.1;
    return at;
  };
}

/** The settling spring (styles/motion.css, Swipe): its stiffness as an angular frequency per ms, and its damping ratio. */
const SPRING = { frequency: 0.03, damping: 0.8 };
const FRAME = 1000 / 60;
/**
 * Where something let go `from` px away from its place, moving at `velocity` px/ms, is at each 60th of a second as it
 * springs back: from `from` to 0, one value per frame, the last one 0. Still at its place, it has nowhere to go ([0]).
 */
export function settle(from: number, velocity = 0) {
  const { frequency: w, damping: z } = SPRING;
  const wd = w * Math.sqrt(1 - z * z), b = (velocity + z * w * from) / wd;
  const at = (t: number) => Math.exp(-z * w * t) * (from * Math.cos(wd * t) + b * Math.sin(wd * t));
  const path = [];
  // Done once it stays within half a pixel: the bound of the spring's swing from here on.
  for (let t = 0; Math.exp(-z * w * t) * Math.hypot(from, b) >= 0.5; t += FRAME) path.push(at(t));
  path.push(0);
  return path;
}
/** How long a settle() path takes, in ms. */
export const settleTime = (path: readonly number[]) => (path.length - 1) * FRAME;

/** Something on its way: where it is, and how far it goes in a ms. */
export type Moving = { at: number; speed: number };
/**
 * Where something gliding to `to` is `ms` after it was at `from`. A spring damped just enough not to swing: it sets off
 * and settles gently, and is nine tenths of the way there after `pace` ms. Sent to another place on its way, it
 * goes on from the speed it has, so one move grows out of the other instead of starting anew.
 */
export function glide(from: Moving, to: number, ms: number, pace = duration("rise")): Moving {
  const rate = 3.9 / pace, off = from.at - to, pull = from.speed + rate * off, left = Math.exp(-rate * ms);
  return { at: to + (off + pull * ms) * left, speed: (from.speed - rate * pull * ms) * left };
}
/** How long a glide takes until nothing of it is seen any more, in ms, and its keyframes: `frame` for each 60th of a second. */
export function glideFrames(frame: (ms: number) => Keyframe) {
  const time = 2.5 * duration("rise"), count = Math.ceil(time / FRAME);
  return { time, frames: Array.from({ length: count + 1 }, (_, at) => frame(at / count * time)) };
}

/** Whether a Web Animation would be seen on this element: it is there and the page is shown. */
export const canAnimate = (element: Element | null): element is HTMLElement | SVGElement =>
  !!element && typeof element.animate === "function" && !element.ownerDocument.hidden;

/** A viewport-aligned box geometry used for FLIP (First-Last-Invert-Play) and clip-bounds transitions. */
export type BoxRect = { left: number; top: number; width: number; height: number };

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpRect = (a: BoxRect, b: BoxRect, t: number): BoxRect => ({
  left: lerp(a.left, b.left, t),
  top: lerp(a.top, b.top, t),
  width: lerp(a.width, b.width, t),
  height: lerp(a.height, b.height, t),
});
const unionRect = (a: BoxRect, b: BoxRect): BoxRect => {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  const right = Math.max(a.left + a.width, b.left + b.width);
  const bottom = Math.max(a.top + a.height, b.top + b.height);
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
};
const insetRect = (rect: BoxRect, by: number): BoxRect => ({
  left: rect.left + by,
  top: rect.top + by,
  width: Math.max(0, rect.width - by * 2),
  height: Math.max(0, rect.height - by * 2),
});

/** Maps a box laid out at `base` onto `target` via compositor `transform` anchored at `transform-origin: 0 0`. */
function rectToRectTransform(target: BoxRect, base: BoxRect): string {
  const dx = target.left - base.left;
  const dy = target.top - base.top;
  const sx = base.width > 0 ? target.width / base.width : 1;
  const sy = base.height > 0 ? target.height / base.height : 1;
  return `translate3d(${dx}px, ${dy}px, 0px) scale(${sx}, ${sy})`;
}

/** Synchronizes `startTime` across a batch of concurrent animations so compositor layers advance on one clock. */
export function syncStartTimes(animations: readonly Animation[], baseStart?: CSSNumberish | null): void {
  const start = baseStart !== undefined ? baseStart : animations[0]?.startTime;
  if (start === null || start === undefined) return;
  for (const animation of animations) {
    if (animation.startTime === start) continue;
    animation.startTime = start;
  }
}

/** How long `move` has been drawn, in ms, up to now. The page's own reading stops at its last frame, while the compositor goes on. */
export const elapsed = ({ startTime, currentTime }: Animation) => startTime === null ? Number(currentTime ?? 0) : performance.now() - Number(startTime);

/** What `read` finds with `animations` where they are drawn now (`elapsed`): each with a clock is read there and left on it. */
function asDrawnNow<T>(animations: readonly Animation[], read: () => T): T {
  const running = animations.flatMap(animation => animation.startTime !== null && animation.playState === "running" ? [[animation, animation.startTime] as const] : []);
  for (const [animation] of running) animation.currentTime = elapsed(animation);
  const found = read();
  for (const [animation, startTime] of running) animation.startTime = startTime;
  return found;
}
/** How far through its curve a place read from the page finds `animation`: what to take off such a place. */
const readProgress = (animation: Animation) =>
  animation.playState === "finished" ? 1 : animation.effect?.getComputedTiming().progress ?? 0;
/** How far through its curve `animation` is drawn now: where an item stopped there is seen. */
const drawnProgress = (animation: Animation) => asDrawnNow([animation], () => readProgress(animation));

/**
 * Single compositor-FLIP primitive for 1D vertical glides (shared by list motion, folds, framed boxes, and content
 * rooms). Defaults to animating from `translateY(fromY)` back to `"none"`, or to `translateY(to)` when provided.
 * `composite: "add"` asks for a glide that stacks on whatever else moves `element`. Chromium runs an additive effect on
 * the main thread, a frame or more behind the compositor clips it goes along with, so the glide takes whichever of
 * `transform` and `translate` nothing else moves `element` by, both the compositor's, and adds only when both are taken.
 */
export function flipTranslateY(
  element: HTMLElement,
  fromY: number,
  timing: KeyframeAnimationOptions,
  options: { to?: number; startTime?: CSSNumberish | null; taken?: Movers } = {},
): Animation {
  const toY = options.to ?? 0;
  const taken = timing.composite === "add" ? options.taken ?? moversOf(element) : { transform: false, translate: false };
  const by = taken.transform && !taken.translate ? "translate" : "transform";
  const composite = taken[by] ? "add" : "replace";
  const at = (y: number) => by === "translate" ? `0px ${y}px` : `translateY(${y}px)`;
  const animation = element.animate([{ [by]: at(fromY) }, { [by]: toY === 0 && composite === "replace" ? "none" : at(toY) }], { ...timing, composite });
  if (options.startTime !== undefined && options.startTime !== null) syncStartTimes([animation], options.startTime);
  return animation;
}

type Movers = { transform: boolean; translate: boolean };

/** Which of the two properties `animations` move what they are on by. */
const movedBy = (animations: readonly Animation[]): Movers => {
  const frames = animations.flatMap(animation => (animation.effect as KeyframeEffect | null)?.getKeyframes?.() ?? []);
  return { transform: frames.some(frame => "transform" in frame), translate: frames.some(frame => "translate" in frame) };
};
/** Which of the two properties a style of its own or an animation in effect already moves `element` by. */
function moversOf(element: HTMLElement): Movers {
  const style = getComputedStyle(element);
  const moved = movedBy(element.getAnimations?.() ?? []);
  // An engine that does not know a property reports it empty: nothing set there moves it.
  const taken = (by: keyof Movers) => (!!style[by] && style[by] !== "none") || moved[by];
  return { transform: taken("transform"), translate: taken("translate") };
}

type FourRadii = [number, number, number, number];
const parseRadii = (radius: string): FourRadii => {
  const parts = radius.split("/")[0]!.trim().split(/\s+/).map(part => Number.parseFloat(part) || 0);
  const tl = parts[0] ?? 0;
  const tr = parts[1] ?? tl;
  const br = parts[2] ?? tl;
  const bl = parts[3] ?? tr;
  return [tl, tr, br, bl];
};
const formatRadii = (radii: FourRadii) => {
  const [tl, tr, br, bl] = radii.map(value => Math.max(0, value));
  return tl === tr && tr === br && br === bl ? `${tl}px` : `${tl}px ${tr}px ${br}px ${bl}px`;
};
const lerpRadii = (a: FourRadii, b: FourRadii, t: number): FourRadii => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
  lerp(a[3], b[3], t),
];
const shrinkRadii = (radii: FourRadii, by: number): FourRadii => [
  Math.max(0, radii[0] - by),
  Math.max(0, radii[1] - by),
  Math.max(0, radii[2] - by),
  Math.max(0, radii[3] - by),
];

/** Single primitive for bottom-edge `clip-path: inset(...)` glides (0 per-frame layout, optional rounded corners). */
function clipBottom(
  element: HTMLElement,
  fromInset: number,
  toInset: number,
  timing: KeyframeAnimationOptions,
  options: { radius?: string } = {},
): Animation {
  const round = options.radius ? ` round ${options.radius}` : "";
  return element.animate(
    [
      { clipPath: `inset(0px 0px ${fromInset}px 0px${round})` },
      { clipPath: `inset(0px 0px ${toInset}px 0px${round})` },
    ],
    timing,
  );
}

const FLOW_VIEW_MARGIN = 200;

export type FlowSiblingGlide = {
  element: HTMLElement;
  animation: Animation;
  fromY: number;
  toY: number;
};

export function findScrollContainer(element: HTMLElement, stopAtScope?: HTMLElement | null): HTMLElement | null {
  let node = element.parentElement;
  while (node && node !== element.ownerDocument.body) {
    if (stopAtScope && node === stopAtScope) return node;
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return node;
    node = node.parentElement;
  }
  return element.ownerDocument.body;
}

/** Resolves the scroll container listening target for `root` (itself when scrollable, else scroll ancestor or `window`). */
function scrollHostOf(root: HTMLElement): HTMLElement | Window {
  const own = getComputedStyle(root).overflowY;
  if (own === "auto" || own === "scroll" || own === "overlay") return root;
  const scroller = findScrollContainer(root);
  return scroller && scroller !== root.ownerDocument.body && scroller !== root.ownerDocument.documentElement
    ? scroller
    : window;
}

/** Where the list's scroll host is scrolled to now. */
function scrollPosition(root: HTMLElement): number {
  const host = scrollHostOf(root);
  return host instanceof HTMLElement ? host.scrollTop : host.scrollY;
}

/** The greatest position the list's scroll host can be scrolled to now. */
function scrollLimit(root: HTMLElement): number {
  const host = scrollHostOf(root);
  const scroller = host instanceof HTMLElement ? host : root.ownerDocument.scrollingElement ?? root.ownerDocument.documentElement;
  return Math.max(0, scroller.scrollHeight - scroller.clientHeight);
}

function isFlowSibling(element: HTMLElement): boolean {
  const style = getComputedStyle(element);
  return style.display !== "none" && style.position !== "absolute" && style.position !== "fixed" && style.position !== "sticky";
}

function isBelowInFlow(elementBottom: number, siblingRect: DOMRect): boolean {
  return siblingRect.top >= elementBottom - 1;
}

function isVerticalBlockFlow(parent: HTMLElement): boolean {
  const style = getComputedStyle(parent);
  if (style.display === "grid" || style.display === "inline-grid") return false;
  if (style.display === "flex" || style.display === "inline-flex") return style.flexDirection.startsWith("column");
  return true;
}

function hasVisibleSurface(style: CSSStyleDeclaration): boolean {
  const bg = style.backgroundColor;
  return !!bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)";
}

/** A computed colour without its transparency, and how much of it there is. */
function solidOf(color: string): { color: string; share: number } {
  const [, before, share] = /^(rgba\(.*,|.*\/)\s*([\d.]+)\)$/.exec(color) ?? [];
  return before ? { color: `${before} 1)`, share: Number(share) } : { color, share: 1 };
}

/** The part of the screen where `element` scrolls into sight: its scroll container's box, within the window. */
export function flowView(element: HTMLElement, scope?: HTMLElement | null, scrollRoot?: HTMLElement | null): { top: number; bottom: number } {
  const height = element.ownerDocument.defaultView?.innerHeight ?? 900;
  const root = scrollRoot === undefined ? findScrollContainer(element, scope) : scrollRoot;
  const rect = root && root !== element.ownerDocument.body ? root.getBoundingClientRect() : null;
  if (!rect || rect.height <= 0) return { top: 0, bottom: height };
  return { top: Math.max(0, rect.top), bottom: Math.min(height, rect.bottom) };
}

/** The first box of the flow after `element` (its following siblings, then its ancestors', up to the scroller) that shows in `view`, if any. */
export function firstFlowInView(element: HTMLElement, view: { top: number; bottom: number }, scope?: HTMLElement | null): HTMLElement | null {
  const scrollRoot = findScrollContainer(element, scope);
  const elementBottom = element.getBoundingClientRect().bottom;
  for (let current: HTMLElement | null = element; current && current !== scrollRoot && current !== element.ownerDocument.body; current = current.parentElement) {
    const parent = current.parentElement;
    const verticalBlock = !!parent && isVerticalBlockFlow(parent);
    for (let next = current.nextElementSibling; next; next = next.nextElementSibling) {
      if (!(next instanceof HTMLElement) || !isFlowSibling(next)) continue;
      const rect = next.getBoundingClientRect();
      if ((!verticalBlock && !isBelowInFlow(elementBottom, rect)) || rect.height <= 0 || rect.bottom <= view.top) continue;
      return rect.top < view.bottom ? next : null;
    }
  }
  return null;
}

/** Each glide of what stands after a box (`glideFlowAround`): the frame it was made in (a change made in that frame goes with it) and its way. */
const flowGlides = new WeakMap<Animation, { made: number; order: number; from: number; to: number }>();
/** How many of those glides have been made, so a list tells the ones made since it last read its places. */
let glidesMade = 0;
/** When the frame being drawn began: the page's timeline time, which holds until the next frame. */
const frameNow = () => Number(document.timeline?.currentTime ?? performance.now());

/**
 * Single owner for gliding surrounding flow around a height-changing element (`element`) without per-frame layout.
 * `shift` is where the flow after `element` is drawn, against where it is laid out, at the start and at the end:
 * - Following siblings drawn near the screen at any point of the glide move via a stacking `flipTranslateY`, omitted
 *   symmetrically on both open and close when `pinnedBelow` indicates the scrollport's reading-position owner holds a
 *   pinned row below `element`. Siblings placed on the same row or above `element` (such as grid row-1 controls) are
 *   never moved. One laid out far off the screen is still drawn into it by the glide (what follows a tall body comes
 *   up as it closes, and stands in its old place as it opens), so it glides too rather than jump.
 * - Ancestor surfaces explicitly marked with `data-fold-surface` move their bottom edge with the flow, opening and
 *   closing alike (`glideSurfaceEdge`).
 */
export function glideFlowAround(
  element: HTMLElement,
  shift: { from: number; to: number },
  options: {
    duration: number;
    easing: string;
    fill?: FillMode;
    pinned?: HTMLElement | null;
    pinnedBelow?: boolean;
    scope?: HTMLElement | null;
    scrollRoot?: HTMLElement | null;
    siblingId?: string;
    surfaceId?: string;
    /** The move is one of several a surface may hold at once, laid out at their ends together: its edge goes to the sum. */
    adds?: boolean;
    /** Glides by `translate`, so a list moving the same siblings by `transform` in the same change adds to it. */
    besideTransform?: boolean;
    /** How far the scroller goes back along the move (`glideSurfaceEdge`). */
    scrolls?: number;
  },
): { animations: Animation[]; siblingGlides: FlowSiblingGlide[]; cleanup: () => void } {
  const { from: fromY, to: toY } = shift;
  if (Math.abs(toY - fromY) < 0.5) return { animations: [], siblingGlides: [], cleanup: () => {} };
  const { pinned = null, pinnedBelow = false, scope = null } = options;
  const viewHeight = element.ownerDocument.defaultView?.innerHeight ?? 900;
  const minTop = -FLOW_VIEW_MARGIN;
  const maxBottom = viewHeight + FLOW_VIEW_MARGIN;
  const scrollRoot = options.scrollRoot === undefined ? findScrollContainer(element, scope) : options.scrollRoot;
  const elementBottom = element.getBoundingClientRect().bottom;
  // How far above and below where it is laid out a sibling is drawn during the glide.
  const highest = Math.min(fromY, toY);
  const lowest = Math.max(fromY, toY);

  const siblings: HTMLElement[] = [];
  const surfaces: { element: HTMLElement }[] = [];

  let current: HTMLElement | null = element;
  while (current && current !== scrollRoot && current !== element.ownerDocument.body) {
    const parent: HTMLElement | null = current.parentElement;
    if (!parent) break;

    if (
      current !== element
      && current.hasAttribute("data-fold-surface")
      && (!pinnedBelow || (!pinned?.contains(current) && !current.contains(pinned)))
    ) {
      // An inset ground moves with its band, keeping the press itself edge to edge.
      const ground = current.firstElementChild;
      surfaces.push({ element: ground instanceof HTMLElement && ground.hasAttribute("data-fold-ground") ? ground : current });
    }

    if (!pinnedBelow) {
      const verticalBlock = isVerticalBlockFlow(parent);
      let next = current.nextElementSibling;
      while (next) {
        if (next instanceof HTMLElement && isFlowSibling(next)) {
          const rect = next.getBoundingClientRect();
          const below = verticalBlock || isBelowInFlow(elementBottom, rect);
          if (below && (rect.height > 0 || next.hasAttribute("data-disclosure-body")) && rect.bottom + lowest >= minTop && rect.top + highest <= maxBottom) {
            siblings.push(next);
          } else if (verticalBlock && rect.top + highest > maxBottom) {
            break;
          }
        }
        next = next.nextElementSibling;
      }
    }

    current = parent;
  }

  const baseTiming: KeyframeAnimationOptions = { duration: options.duration, easing: options.easing, fill: options.fill };
  const animations: Animation[] = [];
  const siblingGlides: FlowSiblingGlide[] = [];
  const surfaceCleanups: (() => void)[] = [];
  const siblingTiming: KeyframeAnimationOptions = {
    ...baseTiming,
    ...(options.siblingId ? { id: options.siblingId } : {}),
    composite: "add",
  };
  // What a sibling is already moved by is read for the whole set before any glide starts, so the checks do not
  // each flush style after the previous sibling's animation was added.
  const movers = (sibling: HTMLElement) => ({ ...moversOf(sibling), ...options.besideTransform && { transform: true } });
  const taken = new Map(siblings.map(sibling => [sibling, movers(sibling)]));
  const glide = (sibling: HTMLElement) => {
    if (typeof sibling.animate !== "function") return null;
    const animation = flipTranslateY(sibling, fromY, siblingTiming, { to: toY, taken: taken.get(sibling) });
    flowGlides.set(animation, { made: frameNow(), order: ++glidesMade, from: fromY, to: toY });
    siblingGlides.push({ element: sibling, animation, fromY, toY });
    return animation;
  };
  for (const sibling of siblings) {
    const animation = glide(sibling);
    if (animation) animations.push(animation);
  }

  const take = (sibling: HTMLElement) => {
    if (pinnedBelow || siblingGlides.some(each => each.element === sibling) || !(element.compareDocumentPosition(sibling) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    const animation = glide(sibling);
    if (!animation) return;
    const { startTime } = animations[0] ?? {};
    if (startTime !== undefined && startTime !== null) syncStartTimes([animation], startTime);
    surfaceCleanups.push(() => animation.cancel());
  };
  const surfaceTiming: KeyframeAnimationOptions = {
    ...baseTiming,
    ...(options.surfaceId ? { id: options.surfaceId } : {}),
  };
  for (const { element: surface } of surfaces) {
    const moves = surfaceMoves.get(surface) ?? new Map<HTMLElement, SurfaceMove>();
    // A row one of them draws into sight goes the way of them all, also where another alone would leave it unseen.
    for (const [holder, move] of moves) {
      if (holder === element) continue;
      for (const { element: row } of move.glides) take(row);
      for (const row of siblings) move.take(row);
    }
    if (options.adds) {
      surfaceMoves.set(surface, moves.set(element, { end: toY, glides: siblingGlides, take }));
      surfaceCleanups.push(() => moves.delete(element));
    }
    const others = [...moves].reduce((sum, [holder, move]) => holder === element ? sum : sum + move.end, 0);
    const edge = glideSurfaceEdge(surface, fromY, toY + others, surfaceTiming, options.scrolls);
    if (!edge) continue;
    animations.push(...edge.animations);
    surfaceCleanups.push(edge.stop);
  }

  const cleanup = () => {
    for (const stop of surfaceCleanups) stop();
  };
  return { animations, siblingGlides, cleanup };
}

/**
 * Moves a fold surface's drawn bottom edge from `fromY` to `toY` (px against its laid-out bottom, never below it) on the
 * compositor, so the edge keeps pace with the flow gliding by `transform` even while the main thread is busy; a
 * `clip-path` edge runs on the main thread and lags behind the rows it encloses. The surface's ground (fill and border)
 * is handed to a frame behind its content and drawn in two parts that only translate: the box revealed by a sliding
 * clip down to the bottom corners, and a cap with the bottom corners that rides the edge. Content is not clipped; what
 * the surface holds below the edge is the folding body, which clips itself, and the rows gliding up with the edge.
 * A surface may also paint parts of its inside that must keep the edge's shape, on a lining: an element marked
 * `data-surface-lining` that reaches the surface's inner bottom and clips to its bottom corners, around one child that
 * does the drawing. The box rides the edge and its child rides back, so the drawing stays put while the corners cut it.
 * The surface isolates while it moves, so that the frame (z -2) lies behind the content and the lining. A lining the content
 * passes over is at z -1, one that covers the content passing under it is above.
 * What sticks inside the surface (`data-fold-stuck`, a heading over its rows) is pushed off by the edge coming up to it,
 * as it is by hand scrolling. `scrolls` is how far the scroller goes back along the move, which brings the edge down.
 * A hand scrolling on the way moves the edge too: the push is worked out again for where it leaves things.
 * A move that takes over a running one starts where that one draws the edge now. The ground is drawn as a flat fill and
 * per-side borders without shadow, inside the surface's border box (a surface that clips its overflow would cut a
 * border drawn there): what every fold surface has. An outline drawn inside that box is drawn the same way by a second
 * frame over the content, where the outline itself lies.
 */
function glideSurfaceEdge(
  surface: HTMLElement,
  fromY: number,
  toY: number,
  timing: KeyframeAnimationOptions,
  scrolls = 0,
): { animations: Animation[]; stop: () => void } | null {
  const running = activeSurfaceEdges.get(surface);
  if (running) {
    fromY = running.drawnBottom() - surface.getBoundingClientRect().bottom;
    running.stop();
  }
  stopClipBox(surface);
  if (typeof surface.animate !== "function") return null;
  const computed = getComputedStyle(surface);
  const top = Number.parseFloat(computed.borderTopWidth) || 0;
  const right = Number.parseFloat(computed.borderRightWidth) || 0;
  const bottom = Number.parseFloat(computed.borderBottomWidth) || 0;
  const left = Number.parseFloat(computed.borderLeftWidth) || 0;
  const visible = hasVisibleSurface(computed);
  // An outline drawn inside the surface is its line as a border is, but lies over what the surface holds.
  const outlined = computed.outlineStyle && computed.outlineStyle !== "none" ? Number.parseFloat(computed.outlineWidth) || 0 : 0;
  const rim = Number.parseFloat(computed.outlineOffset) <= -outlined ? outlined : 0;
  // A transparent element with only a top rule has no moving bottom or side edge to glide.
  if (!visible && right <= 0 && bottom <= 0 && left <= 0 && rim <= 0) return null;
  const { width, height } = surface.getBoundingClientRect();
  const [, , br, bl] = parseRadii(computed.borderRadius);
  const cap = Math.max(br, bl, bottom, rim);
  if (width <= 0 || height + Math.min(fromY, toY) < cap) return null;

  // How far past its foot each stuck part stands at the start and at the end, on the screen: negative, it is pushed.
  const foot = surface.getBoundingClientRect().bottom - bottom;
  const stuck = [...surface.querySelectorAll<HTMLElement>("[data-fold-stuck]")]
    .filter(part => part.closest("[data-fold-surface]") === surface)
    .map(part => {
      const room = foot - part.getBoundingClientRect().bottom;
      return { part, from: room + fromY, to: room + toY + scrolls };
    });
  // Read before the hand-over: the computed style is live and turns transparent with it.
  const ground: Partial<CSSStyleDeclaration> = {
    position: "absolute",
    left: "0px",
    width: `${width}px`,
    boxSizing: "border-box",
    background: computed.backgroundColor,
    borderTopStyle: top > 0 ? computed.borderTopStyle : "none",
    borderRightStyle: right > 0 ? computed.borderRightStyle : "none",
    borderBottomStyle: bottom > 0 ? computed.borderBottomStyle : "none",
    borderLeftStyle: left > 0 ? computed.borderLeftStyle : "none",
    borderTopWidth: `${top}px`,
    borderRightWidth: `${right}px`,
    borderBottomWidth: `${bottom}px`,
    borderLeftWidth: `${left}px`,
    borderTopColor: computed.borderTopColor,
    borderRightColor: computed.borderRightColor,
    borderBottomColor: computed.borderBottomColor,
    borderLeftColor: computed.borderLeftColor,
  };
  const rimLine: Partial<CSSStyleDeclaration> | null = rim > 0 ? {
    ...ground,
    background: "transparent",
    borderStyle: computed.outlineStyle,
    borderWidth: `${rim}px`,
    borderColor: computed.outlineColor,
  } : null;
  const radius = computed.borderRadius;
  const restorePaint = handPaintToFrame(surface, computed.position === "static");
  const outlineColor = surface.style.outlineColor;
  if (rimLine) surface.style.outlineColor = "transparent";
  const doc = surface.ownerDocument;
  const glide = (element: HTMLElement, sign: number) => element.animate(
    [fromY, toY].map(y => ({ transform: `translate3d(0px, ${sign * y}px, 0px)` })),
    timing,
  );
  const animations: Animation[] = [];
  const draw = (style: Partial<CSSStyleDeclaration>, zIndex: string, opacity = 1) => {
    const paint = (element: HTMLElement, styles: Partial<CSSStyleDeclaration>) => Object.assign(element.style, style, styles);
    const frame = doc.createElement("div");
    frame.setAttribute("aria-hidden", "true");
    frame.dataset.surfaceEdge = "";
    Object.assign(frame.style, {
      position: "absolute", left: `${-left}px`, top: `${-top}px`, width: `${width}px`, height: `${height}px`,
      zIndex, opacity: `${opacity}`, pointerEvents: "none", contain: "layout style",
    });
    const reveal = doc.createElement("div");
    Object.assign(reveal.style, {
      position: "absolute", left: "0px", top: "0px", width: `${width}px`, height: `${height - cap}px`, overflow: "hidden",
    });
    const box = doc.createElement("div");
    paint(box, { top: "0px", height: `${height}px`, borderRadius: radius });
    const corners = doc.createElement("div");
    paint(corners, {
      top: `${height - cap}px`, height: `${cap}px`, borderTopWidth: "0px", borderRadius: `0px 0px ${br}px ${bl}px`,
    });
    reveal.append(box);
    frame.append(reveal, corners);
    surface.append(frame);
    animations.push(glide(reveal, 1), glide(box, -1), glide(corners, 1));
    return { frame, corners };
  };
  // A see-through fill is drawn solid and seen through as a whole, so that its two parts show no line where they meet.
  const fill = solidOf(ground.background as string), seeThrough = visible && fill.share < 1;
  const behind = seeThrough ? draw({ ...ground, background: fill.color, borderColor: "transparent" }, "-2", fill.share) : draw(ground, "-2");
  const lines = seeThrough && top + right + bottom + left > 0 ? draw({ ...ground, background: "transparent" }, "-2") : null;
  const over = rimLine ? draw(rimLine, "1") : null;
  for (const lining of surface.querySelectorAll<HTMLElement>("[data-surface-lining]")) {
    // One inside a surface within this one is moved by that surface.
    if (lining.closest("[data-fold-surface]") !== surface) continue;
    animations.push(glide(lining, 1), glide(lining.firstElementChild as HTMLElement, -1));
  }
  const pushFrames = (from: number, to: number) => {
    const at = (room: number, offset: number) => ({ translate: `0px ${Math.min(0, room)}px`, offset });
    // Pushed from where the edge reaches it (or until the edge lets it go), not over the whole way.
    const meets = from * to < 0 ? [at(0, from / (from - to))] : [];
    return [at(from, 0), ...meets, at(to, 1)];
  };
  const pushes = stuck.filter(({ from, to }) => Math.min(from, to) <= -0.5)
    .map(each => ({ ...each, push: each.part.animate(pushFrames(each.from, each.to), timing) }));
  animations.push(...pushes.map(({ push }) => push));
  const scroller = pushes.length ? findScrollContainer(surface) : null;
  const unwatch = scroller && onHandScroll(scroller, back => {
    // What a hand has scrolled back brings the edge down as far; the move's own scroll back (`scrolls`) then goes only
    // as far as is still left of it.
    const end = scrolls ? Math.max(0, back - scrolls) : back;
    for (const { push, from, to } of pushes) (push.effect as KeyframeEffect).setKeyframes(pushFrames(from + back, to + end));
  });
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (activeSurfaceEdges.get(surface)?.stop === stop) activeSurfaceEdges.delete(surface);
    unwatch?.();
    for (const animation of animations) animation.cancel();
    behind.frame.remove();
    lines?.frame.remove();
    over?.frame.remove();
    if (rimLine) surface.style.outlineColor = outlineColor;
    restorePaint();
  };
  activeSurfaceEdges.set(surface, { stop, drawnBottom: () => behind.corners.getBoundingClientRect().bottom });
  const keepFill = timing.fill === "both" || timing.fill === "forwards";
  void animations[0]!.finished.then(() => { if (!keepFill) stop(); }, stop);
  return { animations, stop };
}
/**
 * A move under way in a surface: where it leaves the surface's bottom edge, against where it is laid out until the move
 * ends, the rows it glides, and how a row below it that it left out as unseen is taken along.
 */
type SurfaceMove = { end: number; glides: readonly FlowSiblingGlide[]; take: (sibling: HTMLElement) => void };
const surfaceMoves = new WeakMap<HTMLElement, Map<HTMLElement, SurfaceMove>>();
const activeSurfaceEdges = new WeakMap<HTMLElement, { stop: () => void; drawnBottom: () => number }>();

/** `rect` cut out of `box`: a clip-path inset that shows only `rect` with its rounded corners (0 layout per frame). */
const cutOut = (rect: BoxRect, box: BoxRect, radius: string) =>
  `inset(${rect.top - box.top}px ${box.left + box.width - (rect.left + rect.width)}px ${box.top + box.height - (rect.top + rect.height)}px ${rect.left - box.left}px round ${radius})`;

const BEZIER_K = 0.55228475;
const round2 = (n: number) => Math.round(n * 100) / 100;

function adjustRadii(radii: FourRadii, outset: number): FourRadii {
  return [
    outset >= 0 ? (radii[0] > 0 ? radii[0] + outset : 0) : Math.max(0, radii[0] + outset),
    outset >= 0 ? (radii[1] > 0 ? radii[1] + outset : 0) : Math.max(0, radii[1] + outset),
    outset >= 0 ? (radii[2] > 0 ? radii[2] + outset : 0) : Math.max(0, radii[2] + outset),
    outset >= 0 ? (radii[3] > 0 ? radii[3] + outset : 0) : Math.max(0, radii[3] + outset),
  ];
}

/**
 * Fixed-command-count rounded-rect subpath (`M` + four `L`/`C` corners + `Z`) so Chromium WAAPI interpolates
 * `clip-path: path(evenodd, ...)` cleanly between any two boxes and corner radii without stroke scaling.
 */
function roundedRectSubpath(x: number, y: number, w: number, h: number, radii: FourRadii): string {
  const width = Math.max(0, w);
  const height = Math.max(0, h);
  let [tl, tr, br, bl] = radii.map(r => Math.max(0, r)) as FourRadii;
  const scale = Math.min(
    1,
    tl + tr > 0 ? width / (tl + tr) : 1,
    bl + br > 0 ? width / (bl + br) : 1,
    tl + bl > 0 ? height / (tl + bl) : 1,
    tr + br > 0 ? height / (tr + br) : 1,
  );
  tl *= scale;
  tr *= scale;
  br *= scale;
  bl *= scale;
  const x2 = x + width;
  const y2 = y + height;
  const k = BEZIER_K;
  return [
    `M ${round2(x + tl)} ${round2(y)}`,
    `L ${round2(x2 - tr)} ${round2(y)}`,
    `C ${round2(x2 - tr * (1 - k))} ${round2(y)} ${round2(x2)} ${round2(y + tr * (1 - k))} ${round2(x2)} ${round2(y + tr)}`,
    `L ${round2(x2)} ${round2(y2 - br)}`,
    `C ${round2(x2)} ${round2(y2 - br * (1 - k))} ${round2(x2 - br * (1 - k))} ${round2(y2)} ${round2(x2 - br)} ${round2(y2)}`,
    `L ${round2(x + bl)} ${round2(y2)}`,
    `C ${round2(x + bl * (1 - k))} ${round2(y2)} ${round2(x)} ${round2(y2 - bl * (1 - k))} ${round2(x)} ${round2(y2 - bl)}`,
    `L ${round2(x)} ${round2(y + tl)}`,
    `C ${round2(x)} ${round2(y + tl * (1 - k))} ${round2(x + tl * (1 - k))} ${round2(y)} ${round2(x + tl)} ${round2(y)}`,
    "Z",
  ].join(" ");
}

/** Hollow ring band between `innerOutset` and `outerOutset` around `rect`, in `box`-local coordinates. */
function evenoddRingPath(rect: BoxRect, box: BoxRect, radii: FourRadii, innerOutset: number, outerOutset: number): string {
  const outer = insetRect(rect, -outerOutset);
  const inner = insetRect(rect, -innerOutset);
  const outerSub = roundedRectSubpath(outer.left - box.left, outer.top - box.top, outer.width, outer.height, adjustRadii(radii, outerOutset));
  const innerSub = roundedRectSubpath(inner.left - box.left, inner.top - box.top, inner.width, inner.height, adjustRadii(radii, innerOutset));
  return `path(evenodd, "${outerSub} ${innerSub}")`;
}

function splitTopLevel(value: string, delimiter: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === delimiter && depth === 0) {
      parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = value.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function splitShadowTokens(layer: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < layer.length; i++) {
    const ch = layer[i]!;
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && /\s/.test(ch)) {
      if (start !== -1) {
        tokens.push(layer.slice(start, i));
        start = -1;
      }
    } else if (start === -1) {
      start = i;
    }
  }
  if (start !== -1) tokens.push(layer.slice(start));
  return tokens;
}

function isTransparentColor(color: string): boolean {
  const c = color.trim().toLowerCase();
  return c === "transparent"
    || /^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(c)
    || /\/\s*0(?:\.0+)?\s*\)$/.test(c)
    || /^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/.test(c);
}

/** Splits computed `box-shadow` into non-inset spread-only rings (sorted by spread) and blurred/offset drop shadows. */
function parseBoxShadows(shadow: string): { rings: { color: string; spread: number }[]; shadows: string[] } {
  const rings: { color: string; spread: number }[] = [];
  const shadows: string[] = [];
  if (!shadow || shadow === "none") return { rings, shadows };
  for (const raw of splitTopLevel(shadow, ",")) {
    const tokens = splitShadowTokens(raw);
    if (!tokens.length || tokens.some(t => t.toLowerCase() === "inset")) continue;
    const lengths: number[] = [];
    let color = "";
    for (const tok of tokens) {
      if (/^-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em)?$/i.test(tok)) lengths.push(Number.parseFloat(tok));
      else color = tok;
    }
    if (lengths.length < 2 || (color && isTransparentColor(color))) continue;
    const [x = 0, y = 0, blur = 0, spread = 0] = lengths;
    if (Math.abs(x) < 0.01 && Math.abs(y) < 0.01 && blur <= 0.01 && spread <= 0.01) continue;
    if (Math.abs(x) < 0.01 && Math.abs(y) < 0.01 && blur <= 0.01 && spread > 0) {
      rings.push({ color: color || "currentcolor", spread });
    } else {
      shadows.push(raw);
    }
  }
  rings.sort((a, b) => a.spread - b.spread);
  return { rings, shadows };
}

type ActiveClipBox = {
  animation: Animation;
  from: BoxRect;
  to: BoxRect;
  fromRadii: FourRadii;
  toRadii: FourRadii;
  stop: () => void;
};
const activeClipBoxes = new WeakMap<Element, ActiveClipBox>();

/** Returns the current painted rect and border-radius of an element running `clipFramedBox`, or `null` when idle. */
function visualClipShape(element: Element): { rect: DOMRect; radius: string } | null {
  const active = activeClipBoxes.get(element);
  if (!active || active.animation.playState === "finished" || active.animation.playState === "idle") return null;
  const p = Number(active.animation.effect?.getComputedTiming().progress ?? 1);
  const progress = Number.isFinite(p) ? Math.max(0, Math.min(1, p)) : 1;
  const rect = lerpRect(active.from, active.to, progress);
  return {
    rect: new DOMRect(rect.left, rect.top, rect.width, rect.height),
    radius: formatRadii(lerpRadii(active.fromRadii, active.toRadii, progress)),
  };
}

/**
 * Hands `element`'s own fill, border and shadow to the frame `clipFramedBox` paints behind its content, and returns the
 * way to take them back. Both hand-overs are instant: a surface whose ground eases between states (`transition-colors`)
 * would otherwise fade its ground out under the frame and, once the frame is gone, fade it back in over the page. Taken
 * back, its transitions wait until it has been drawn so, rather than have the page style everything at once for it.
 */
function handPaintToFrame(element: HTMLElement, positioned: boolean): () => void {
  const { style } = element, waiting = heldTransitions.get(element);
  waiting?.cancel();
  heldTransitions.delete(element);
  const saved = { transition: waiting?.transition ?? style.transition, backgroundColor: style.backgroundColor, borderColor: style.borderColor,
    boxShadow: style.boxShadow, isolation: style.isolation, position: style.position };
  style.transition = "none";
  style.backgroundColor = "transparent";
  style.borderColor = "transparent";
  style.boxShadow = "none";
  style.isolation = "isolate";
  if (positioned) style.position = "relative";
  return () => {
    style.backgroundColor = saved.backgroundColor;
    style.borderColor = saved.borderColor;
    style.boxShadow = saved.boxShadow;
    style.isolation = saved.isolation;
    style.position = saved.position;
    heldTransitions.set(element, { transition: saved.transition, cancel: afterDrawn(() => {
      heldTransitions.delete(element);
      style.transition = saved.transition;
    }, []) });
  };
}

/** The transitions of what has its paint back but has not been drawn with it. */
const heldTransitions = new WeakMap<HTMLElement, { transition: string; cancel: () => void }>();

/** Stops and cleans up any active `clipFramedBox` overlay on `element`, restoring its static styles. */
function stopClipBox(element: Element) {
  activeClipBoxes.get(element)?.stop();
}

/**
 * Single compositor-only Owner for animating a bordered, rounded, ringed, or shadowed box between `from` and `to`
 * without per-frame layout or stroke/corner `scale()` distortion:
 * - Opaque surfaces animate crisp border and fill contours via `clip-path: inset(...) round ...`.
 * - Hollow rings (`box-shadow` spread rings such as focus/guide rings, or transparent bordered outlines) animate exact
 *   uniform-width contours via `clip-path: path(evenodd, ...)`.
 * - Soft drop shadows rasterize once as a static `box-shadow` layer behind the clipped contour and glide via GPU
 *   `transform`, avoiding per-frame `filter: drop-shadow(...)` blur repaints.
 * - Retargeting mid-flight automatically continues from the current interpolated visual rect and corner radii.
 * - Reduced motion: only a wait is kept (`step-end`: the box stands at `from`, then at `to`), since nothing is seen to move.
 */
export function clipFramedBox(
  element: HTMLElement | null,
  from: BoxRect,
  to: BoxRect,
  options: {
    fromRadius: string;
    toRadius: string;
    duration: number;
    delay?: number;
    easing: string;
    fill?: FillMode;
    id?: string;
    startTime?: CSSNumberish | null;
  },
): Animation | null {
  if (!canAnimate(element) || reducedMotion() && options.easing !== "step-end") return null;
  const live = visualClipShape(element);
  activeSurfaceEdges.get(element)?.stop();
  const effectiveFrom: BoxRect = live?.rect ?? from;
  const fromRadii = live ? parseRadii(live.radius) : parseRadii(options.fromRadius);
  const toRadii = parseRadii(options.toRadius);
  stopClipBox(element);

  if (effectiveFrom.width <= 0 || effectiveFrom.height <= 0 || to.width <= 0 || to.height <= 0) return null;
  const sameRect = Math.abs(effectiveFrom.left - to.left) < 0.5
    && Math.abs(effectiveFrom.top - to.top) < 0.5
    && Math.abs(effectiveFrom.width - to.width) < 0.5
    && Math.abs(effectiveFrom.height - to.height) < 0.5;
  const sameRadii = fromRadii.every((r, i) => Math.abs(r - toRadii[i]!) < 0.5);
  if (sameRect && sameRadii) return null;

  const computed = getComputedStyle(element);
  const bw = Number.parseFloat(computed.borderTopWidth) || 0;
  const borderColor = computed.borderTopColor;
  const bgColor = computed.backgroundColor;
  const hasFill = hasVisibleSurface(computed);
  const { rings, shadows } = parseBoxShadows(computed.boxShadow);
  if (!hasFill && bw <= 0 && rings.length === 0 && shadows.length === 0) return null;

  const maxSpread = rings.length ? rings[rings.length - 1]!.spread : 0;
  const hostRect = element.getBoundingClientRect();
  const baseUnion = unionRect(effectiveFrom, to);
  const union = maxSpread > 0 ? insetRect(baseUnion, -maxSpread) : baseUnion;
  const fromRadiusStr = formatRadii(fromRadii);
  const toRadiusStr = formatRadii(toRadii);

  const restorePaint = handPaintToFrame(element, computed.position === "static");

  const doc = element.ownerDocument;
  const frame = doc.createElement("div");
  frame.setAttribute("aria-hidden", "true");
  frame.dataset.clipFrame = "";
  Object.assign(frame.style, {
    position: "absolute",
    left: `${union.left - (hostRect.left + bw)}px`,
    top: `${union.top - (hostRect.top + bw)}px`,
    width: `${union.width}px`,
    height: `${union.height}px`,
    zIndex: "-1",
    pointerEvents: "none",
    contain: "layout style",
  });

  const timing: KeyframeAnimationOptions = {
    ...(options.id ? { id: options.id } : {}),
    duration: options.duration,
    delay: options.delay,
    easing: options.easing,
    fill: options.fill,
  };
  const animations: Animation[] = [];

  if (shadows.length > 0) {
    const fromLarger = effectiveFrom.width * effectiveFrom.height >= to.width * to.height;
    const base = fromLarger ? effectiveFrom : to;
    const baseRadius = fromLarger ? fromRadiusStr : toRadiusStr;
    const shadowLayer = doc.createElement("div");
    shadowLayer.dataset.clipShadow = "";
    Object.assign(shadowLayer.style, {
      position: "absolute",
      left: `${base.left - union.left}px`,
      top: `${base.top - union.top}px`,
      width: `${base.width}px`,
      height: `${base.height}px`,
      borderRadius: baseRadius,
      background: "transparent",
      boxShadow: shadows.join(", "),
      transformOrigin: "0 0",
      pointerEvents: "none",
    });
    frame.appendChild(shadowLayer);
    animations.push(shadowLayer.animate(
      [
        { transform: rectToRectTransform(effectiveFrom, base) },
        { transform: rectToRectTransform(to, base) },
      ],
      timing,
    ));
  }

  let prevSpread = 0;
  for (const ring of rings) {
    if (ring.spread <= prevSpread) continue;
    const band = doc.createElement("div");
    band.dataset.clipRing = "";
    Object.assign(band.style, { position: "absolute", inset: "0", background: ring.color });
    frame.appendChild(band);
    animations.push(band.animate(
      [
        { clipPath: evenoddRingPath(effectiveFrom, union, fromRadii, prevSpread, ring.spread) },
        { clipPath: evenoddRingPath(to, union, toRadii, prevSpread, ring.spread) },
      ],
      timing,
    ));
    prevSpread = ring.spread;
  }

  if (bw > 0) {
    const outer = doc.createElement("div");
    Object.assign(outer.style, { position: "absolute", inset: "0", background: borderColor });
    frame.appendChild(outer);
    animations.push(outer.animate(
      hasFill
        ? [{ clipPath: cutOut(effectiveFrom, union, fromRadiusStr) }, { clipPath: cutOut(to, union, toRadiusStr) }]
        : [
            { clipPath: evenoddRingPath(effectiveFrom, union, fromRadii, -bw, 0) },
            { clipPath: evenoddRingPath(to, union, toRadii, -bw, 0) },
          ],
      timing,
    ));
  }

  if (hasFill) {
    const inner = doc.createElement("div");
    Object.assign(inner.style, { position: "absolute", inset: "0", background: bgColor });
    frame.appendChild(inner);
    const innerFrom = bw > 0 ? insetRect(effectiveFrom, bw) : effectiveFrom;
    const innerTo = bw > 0 ? insetRect(to, bw) : to;
    const innerFromR = formatRadii(bw > 0 ? shrinkRadii(fromRadii, bw) : fromRadii);
    const innerToR = formatRadii(bw > 0 ? shrinkRadii(toRadii, bw) : toRadii);
    animations.push(inner.animate(
      [{ clipPath: cutOut(innerFrom, union, innerFromR) }, { clipPath: cutOut(innerTo, union, innerToR) }],
      timing,
    ));
  }

  const primary = animations[animations.length - 1];
  if (!primary) {
    restorePaint();
    return null;
  }

  syncStartTimes(animations, options.startTime ?? undefined);
  // Appending (with z-index: -1 inside `isolation: isolate`) paints behind content without shifting `:first-child`.
  element.append(frame);

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (activeClipBoxes.get(element)?.stop === stop) activeClipBoxes.delete(element);
    for (const anim of animations) anim.cancel();
    frame.remove();
    restorePaint();
  };
  activeClipBoxes.set(element, { animation: primary, from: effectiveFrom, to, fromRadii, toRadii, stop });
  const keepFill = options.fill === "both" || options.fill === "forwards";
  void primary.finished.then(() => { if (!keepFill) stop(); }, stop);
  return primary;
}

type ActiveFramedBox = {
  shell: HTMLElement;
  animation: Animation;
  from: number;
  to: number;
  currentHeight: () => number;
  stop: () => void;
};
const activeFramedBoxes = new WeakMap<HTMLElement, ActiveFramedBox>();
const activeFramedBoxSet = new Set<ActiveFramedBox>();

/** Whether `shell` currently has an active `glideFramedBox` transition. */
export function isFramedBoxMoving(shell: HTMLElement | null): boolean {
  if (!shell) return false;
  const active = activeFramedBoxes.get(shell);
  return !!active && active.animation.playState === "running";
}

/** Cancels any active `glideFramedBox` transition on `shell` and restores its static styles immediately. */
export function cancelFramedBox(shell: HTMLElement | null): void {
  if (!shell) return;
  activeFramedBoxes.get(shell)?.stop();
}

/**
 * Single compositor-only height-transition Owner for bordered, scrollable framed boxes (such as `RunSteps` `LogBox`).
 * Measures the natural target height once after clearing any active hold, then animates the box's 1px border and fill
 * (`clipFramedBox`), inner scrollable content (`clipBottom`), enclosing card surfaces, and following siblings
 * (`glideFlowAround`) on one clock with zero per-frame layout.
 *
 * On close (`to < from`), holds `shell`'s layout height at `from` until finish, moves `content.scrollTop` to the final
 * clamped position immediately, and glides the inner list from `-scrollShift` to `0` on the same clock so content
 * descends smoothly with zero end-of-animation scroll jump.
 */
export function glideFramedBox(
  shell: HTMLElement | null,
  content: HTMLElement | null,
  from: number,
  options: { duration?: number; easing?: string; scrollTop?: number; closingContentHeight?: number; onFinish?: () => void } = {},
): { height: number; animation: Animation | null } {
  if (!shell) return { height: from, animation: null };
  let start = from;
  const prev = activeFramedBoxes.get(shell);
  if (prev) {
    if (prev.animation.playState === "running") start = prev.currentHeight();
    prev.stop();
  }
  const computed = getComputedStyle(shell);
  const bwTop = Number.parseFloat(computed.borderTopWidth) || 0;
  const bwBottom = Number.parseFloat(computed.borderBottomWidth) || 0;
  const borderY = bwTop + bwBottom;
  const naturalTo = shell.offsetHeight;
  const closingDelta = options.closingContentHeight ?? 0;
  const finalScrollHeight = content ? Math.max(0, content.scrollHeight - closingDelta) : 0;
  const to = content && closingDelta > 0 ? Math.min(naturalTo, finalScrollHeight + borderY) : naturalTo;

  if (!canAnimate(shell) || reducedMotion() || Math.abs(to - start) < 1) {
    return { height: to, animation: null };
  }

  const opening = to > start;
  const delta = Math.abs(to - start);
  const dur = options.duration ?? duration("base");
  const ease = options.easing ?? easing("in-out");
  const fill: FillMode = opening ? "none" : "forwards";

  const savedHeight = shell.style.height;
  const savedMaxHeight = shell.style.maxHeight;
  const savedPosition = shell.style.position;
  if (computed.position === "static") shell.style.position = "relative";

  let scrollShift = 0;
  if (!opening) {
    shell.style.height = `${start}px`;
    shell.style.maxHeight = `${start}px`;
    if (content && options.scrollTop !== undefined) {
      const finalClientHeight = Math.max(0, to - borderY);
      const endScrollTop = Math.min(options.scrollTop, Math.max(0, finalScrollHeight - finalClientHeight));
      scrollShift = Math.max(0, options.scrollTop - endScrollTop);
      content.scrollTop = endScrollTop;
    }
  }

  const hostRect = shell.getBoundingClientRect();
  const fromRect: BoxRect = { left: hostRect.left, top: hostRect.top, width: hostRect.width, height: start };
  const toRect: BoxRect = { left: hostRect.left, top: hostRect.top, width: hostRect.width, height: to };
  const radii = parseRadii(computed.borderRadius);
  const outerRadius = formatRadii(radii);
  const innerRadii = bwTop > 0 ? shrinkRadii(radii, bwTop) : radii;
  const innerRadius = innerRadii.some(r => r > 0) ? formatRadii(innerRadii) : "";

  const frameAnim = clipFramedBox(shell, fromRect, toRect, {
    fromRadius: outerRadius,
    toRadius: outerRadius,
    duration: dur,
    easing: ease,
    fill,
  });
  if (!frameAnim) {
    shell.style.height = savedHeight;
    shell.style.maxHeight = savedMaxHeight;
    shell.style.position = savedPosition;
    return { height: to, animation: null };
  }

  const animations: Animation[] = [frameAnim];
  if (content && canAnimate(content)) {
    animations.push(clipBottom(
      content,
      opening ? delta : 0,
      opening ? 0 : delta,
      { duration: dur, easing: ease, fill, id: "framed-content" },
      { radius: innerRadius },
    ));
    if (!opening && scrollShift >= 0.5 && content.firstElementChild instanceof HTMLElement && canAnimate(content.firstElementChild)) {
      animations.push(flipTranslateY(
        content.firstElementChild,
        -scrollShift,
        { duration: dur, easing: ease, fill: "none", id: "framed-scroll" },
      ));
    }
  }
  const flow = glideFlowAround(shell, opening ? { from: -delta, to: 0 } : { from: 0, to: -delta }, {
    duration: dur,
    easing: ease,
    fill,
    siblingId: "framed-sibling",
    surfaceId: "framed-surface",
  });
  animations.push(...flow.animations);
  syncStartTimes(animations);

  let stopped = false;
  const finish = (completed: boolean) => {
    if (stopped) return;
    stopped = true;
    if (activeFramedBoxes.get(shell) === entry) activeFramedBoxes.delete(shell);
    activeFramedBoxSet.delete(entry);
    stopClipBox(shell);
    for (const anim of animations) anim.cancel();
    flow.cleanup();
    shell.style.height = savedHeight;
    shell.style.maxHeight = savedMaxHeight;
    shell.style.position = savedPosition;
    noteOwnHeightSettled(shell);
    if (completed) options.onFinish?.();
  };
  const entry: ActiveFramedBox = {
    shell,
    animation: frameAnim,
    from: start,
    to,
    currentHeight() {
      const p = Number(frameAnim.effect?.getComputedTiming().progress ?? 1);
      const progress = Number.isFinite(p) ? Math.max(0, Math.min(1, p)) : 1;
      return lerp(start, to, progress);
    },
    stop: () => finish(false),
  };
  activeFramedBoxes.set(shell, entry);
  activeFramedBoxSet.add(entry);
  void frameAnim.finished.then(() => finish(true), () => finish(false));
  return { height: to, animation: frameAnim };
}

/** What was read where a placeholder stood (or a wait too short to show one): it comes in over --motion-base where it lands, moving nothing. */
function fadeIn(element: Element | null) {
  if (canAnimate(element)) element.animate([{ opacity: 0 }, { opacity: 1 }], appearPace());
}
/** A box whose wait ends: what it then holds fades in (its own ground stays). One drawn with what it waits for already held just stands. */
export function useFadeIn(box: RefObject<HTMLElement | null>, waiting: boolean) {
  const waited = useRef(waiting);
  useLayoutEffect(() => {
    if (waited.current && !waiting) for (const child of box.current?.children ?? []) fadeIn(child);
    waited.current = waiting;
  }, [box, waiting]);
}

/** Counts from one number to another over --motion-slow, fast and then settling, saying each whole number on the way; returns how to stop it. Reduced motion: at once. */
export function riseNumber(element: Element, from: number, to: number, say: (now: number) => void) {
  if (reducedMotion() || !canAnimate(element)) { say(to); return () => {}; }
  const began = performance.now(), time = duration("slow");
  let frame = 0;
  const step = () => {
    const done = Math.min(1, (performance.now() - began) / time);
    say(done === 1 ? to : Math.round(from + (to - from) * (1 - (1 - done) ** 3)));
    if (done < 1) frame = requestAnimationFrame(step);
  };
  say(from);
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

/** A chart's first bar rising from its foot: the drawing itself is scaled, as a bar moved inside it would lay it out again on every frame. */
export function growChart(chart: Element | null) {
  if (!canAnimate(chart) || reducedMotion()) return;
  chart.animate([{ transform: "scaleY(.1)" }, { transform: "none" }], { duration: duration("slow"), easing: easing("pop") });
}

/**
 * A short list's rows (`data-moving-row`) when what it lists changes (`keys`): a new one fades in where it lands, coming
 * down the shift into it as a History row does (useListMotion), and the rest glide from where they were as its rows do.
 * Where they were is read as the change is drawn, so a row opened or folded since moves nothing. With `folds`, a row that has gone
 * stays drawn where it stood and folds away as the rows under it close up into its place, and a new one taking its
 * place is uncovered by that fold rather than faded in over it. That picture stands in the list (positioned), so it
 * goes where the list goes; what holds the list keeps its height meanwhile (`moveContentGroup`).
 */
export function useRowsMove(list: RefObject<HTMLElement | null>, keys: string, folds = false) {
  const drawn = useRef<string | null>(null), before = useRef<Map<string, RowSpot> | null>(null);
  // Within the list, which may move whole in the same change: that is not its rows' move. A row folded shut is not seen.
  const spots = () => {
    const root = list.current, top = root ? layoutTop(root) : 0;
    // One folded shut inside the list; the list itself standing in something inert still moves its rows.
    const shut = (row: Element) => { const inert = row.closest("[inert]"); return !!inert && root!.contains(inert); };
    return new Map([...root?.querySelectorAll<HTMLElement>("[data-moving-row]") ?? []].filter(row => !shut(row)).map(row => {
      const { height, width, left } = row.getBoundingClientRect();
      return [row.dataset.movingRow!, { row, top: layoutTop(row) - top, height, left: left - root!.getBoundingClientRect().left, width }];
    }));
  };
  if (drawn.current !== null && drawn.current !== keys && !before.current) before.current = spots();
  useLayoutEffect(() => {
    const was = before.current, root = list.current;
    drawn.current = root ? keys : null;
    before.current = null;
    if (!was || !root || !canAnimate(root) || !was.size && !folds) return;
    const pace = listPace(), still = reducedMotion(), rise = distance("shift");
    const now = spots();
    // Gone from the list, not merely folded shut.
    const gone = folds && !still ? [...was].filter(([, spot]) => !root.contains(spot.row) && !now.has(spot.row.dataset.movingRow!)) : [];
    for (const [, spot] of gone) foldRow(root, spot, pace);
    for (const [key, spot] of now) {
      const from = was.get(key), by = from === undefined ? 0 : from.top - spot.top;
      if (from !== undefined) {
        if (Math.abs(by) >= 1 && !still) flipTranslateY(spot.row, by, pace);
        continue;
      }
      const over = gone.find(([, each]) => each.top < spot.top + spot.height - 1 && each.top + each.height > spot.top + 1)?.[1];
      spot.row.animate(over ? [{ clipPath: `inset(${over.top + over.height - spot.top}px 0 0 0)` }, { clipPath: "inset(0 0 0 0)" }]
        : rise ? [{ opacity: 0, transform: `translateY(${-rise}px)` }, { opacity: 1, transform: "none" }] : [{ opacity: 0 }, { opacity: 1 }], folds ? pace : appearPace());
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);
}
type RowSpot = { row: HTMLElement; top: number; height: number; left: number; width: number };
/** A picture of a row that has gone, where it stood, folding away. */
function foldRow(list: HTMLElement, { row, top, height, left, width }: RowSpot, timing: KeyframeAnimationOptions) {
  const picture = pictureOf(row);
  for (const each of [picture, ...picture.querySelectorAll("*")]) {
    // Nothing that looks for the row, or its styles for one going on, finds the picture.
    for (const { name } of [...each.attributes]) if (/^data-(moving|working|child|turn|live|motion|open|task)/.test(name)) each.removeAttribute(name);
  }
  picture.inert = true;
  picture.setAttribute("aria-hidden", "true");
  Object.assign(picture.style, { position: "absolute", top: `${top}px`, left: `${left}px`, width: `${width}px`, margin: "0",
    listStyle: "none", pointerEvents: "none" });
  list.append(picture);
  foldAway(picture, height, timing, true).finished.then(() => picture.remove(), () => picture.remove());
}

/** How long, and by which curve, a line turns from one thing it says to the next (motion.css, Swap). */
const turnsOver = () => ({ duration: duration("sweep"), easing: easing("sweep") });
/** How far the edge of a sweep fades (px): about three letters, so no letter is cut through. */
const SOFT = 40;
/** How far the light trails behind that edge (px): brightest just behind it, so the words settle as it leaves them. */
const TRAIL = 180;
/**
 * Slides `image`, `width` px wide, over `element` from `from` to `to` px: the element is seen only where it is opaque.
 * A mask's place is painted, not composited: one short line, once for each thing it says, and nothing is laid out.
 */
const wipe = (element: HTMLElement, image: string, width: number, from: number, to: number) => element.animate(
  [from, to].map(at => ({ maskImage: image, maskRepeat: "no-repeat", maskSize: `${width}px 100%`, maskPosition: `${at}px 0` })), { ...turnsOver(), fill: "both" });
/**
 * One thing taking another's place in a line (components/ui/swap.tsx): one soft edge goes over the place from its start
 * to its end; `coming` is seen behind it and `going` ahead of it, and `light`, a brighter copy of what comes, where the
 * edge has just been. Any may be missing. Reduced motion: the two cross-fade where they stand.
 * Resolves once it is over; null when nothing is seen to move.
 */
export function sweep(going: HTMLElement | null, coming: HTMLElement | null, light: HTMLElement | null): Promise<unknown> | null {
  const out = canAnimate(going) ? going : null, into = canAnimate(coming) ? coming : null;
  if (!out && !into) return null;
  let moves: (Animation | undefined)[];
  if (reducedMotion()) {
    const fade = { duration: duration("fast"), easing: easing("in-out"), fill: "both" as const };
    moves = [out?.animate([{ opacity: 1 }, { opacity: 0 }], fade), into?.animate([{ opacity: 0 }, { opacity: 1 }], fade)];
  } else {
    const goes = out?.getBoundingClientRect().width ?? 0, comes = into?.getBoundingClientRect().width ?? 0, way = Math.max(goes, comes) + SOFT;
    moves = [
      out && wipe(out, `linear-gradient(90deg, transparent, black ${SOFT}px)`, SOFT + goes + way, -SOFT, way - SOFT),
      into && wipe(into, `linear-gradient(90deg, black calc(100% - ${SOFT}px), transparent)`, way + comes + SOFT, -way - comes - SOFT, -comes - SOFT),
      light && wipe(light, `linear-gradient(90deg, transparent, black ${TRAIL - SOFT}px, transparent)`, TRAIL, -TRAIL, way),
    ].map(move => move ?? undefined);
  }
  // What came is whole by then: it is left without a mask, free to grow.
  return Promise.all(moves.map(move => move?.finished)).then(() => { moves[1]?.cancel(); });
}
/**
 * What a line says, turned over one thing at a time: something new is said once it has stood a moment (fast) and the
 * line is done turning to what it says (a sweep), so what only passes by is never said and no two turns lie over each
 * other. While `name` stays, what is said updates at once.
 */
export function useOneAtATime<T>(said: T, name: string): T {
  const [drawn, draw] = useState(name), last = useRef(said), turned = useRef(Number.NEGATIVE_INFINITY);
  useLayoutEffect(() => { if (drawn === name) last.current = said; });
  useLayoutEffect(() => {
    if (drawn === name) return;
    // Nothing is seen to turn: nothing to wait for.
    if (reducedMotion() || !canAnimate(document.documentElement)) { draw(name); return; }
    const timer = setTimeout(() => { turned.current = performance.now(); draw(name); },
      Math.max(duration("fast"), turned.current + duration("sweep") - performance.now()));
    return () => clearTimeout(timer);
  }, [drawn, name]);
  return drawn === name ? said : last.current;
}
/** What stands after `box` in its line, one by one (a boxless holder's items as its own). */
const after = (box: Element | null) => {
  const line = [...box?.parentElement?.children ?? []];
  return line.slice(line.indexOf(box!) + 1)
    .flatMap(item => getComputedStyle(item).display === "contents" ? [...item.children] : [item]).filter(item => item instanceof HTMLElement);
};
/**
 * A box in a line whose words change (`words`), and so its width: its frame, when it has one, and what stands after it
 * glide from where they were: out as the words change (sweep), early to have room for longer ones; in only as the
 * sweep leaves the end of the longer ones, so nothing said is ever outside the frame.
 * The box is laid out once, at its new width; where things were is read as the change is drawn (as useRowsMove reads its
 * rows). Reduced motion: nothing glides; they stand in their new places at once, or once longer words have faded.
 */
export function useWidthMove(box: RefObject<HTMLElement | null>, words: string) {
  const drawn = useRef(words), before = useRef<{ box: DOMRect; items: Map<Element, DOMRect> } | null>(null);
  if (drawn.current !== words && !before.current && box.current) before.current = { box: box.current.getBoundingClientRect(),
    items: new Map(after(box.current).map(item => [item, item.getBoundingClientRect()])) };
  useLayoutEffect(() => {
    const was = before.current, element = box.current;
    drawn.current = words;
    before.current = null;
    if (!was?.box.width || !canAnimate(element)) return;
    const now = element.getBoundingClientRect();
    // A frame still on its way starts from as wide as it is seen, not from where it was going.
    const seen = visualClipShape(element)?.rect.width ?? was.box.width;
    if (!now.width || Math.abs(now.width - seen) < 1) return;
    const still = reducedMotion(), wider = now.width > seen;
    if (still && wider) { stopClipBox(element); return; }
    const timing = { fill: "backwards" as const, ...still ? { duration: duration("fast"), easing: "step-end" } : wider ? { duration: duration("sweep"), easing: easing("out") }
      : { delay: duration("sweep") - duration("fast"), duration: duration("unfold"), easing: easing("in-out") } };
    const radius = getComputedStyle(element).borderRadius;
    // Only its width is what changed here: a line on its way elsewhere is moved by what moves it.
    // A frame still on its way was measured where the line stood then, so only the width it was seen at is kept.
    stopClipBox(element);
    clipFramedBox(element, { left: now.left, top: now.top, width: seen, height: now.height }, now, { ...timing, fromRadius: radius, toRadius: radius });
    for (const item of after(element)) {
      const from = was.items.get(item), to = item.getBoundingClientRect(), by = from ? from.left - was.box.left - (to.left - now.left) : 0;
      if (from?.width && to.width && Math.abs(by) >= 1) item.animate([{ translate: `${by}px 0` }, { translate: "0 0" }], { ...timing, composite: "add" });
    }
  }, [box, words]);
}

/** How far into a move what gives way has made nearly all of the room. */
export const MADE_ROOM = 0.6;

/**
 * The items of a line (`box`'s own, then what stands after it, the line's end included: `data-line-info` marks what the end
 * stands after) when what they say changes (`words`): a new one fades in where it lands, once the others have made room,
 * and the rest glide there from where they were. Reduced motion: nothing glides.
 */
export function useLineMove(box: RefObject<HTMLElement | null>, words: string) {
  const drawn = useRef(words), before = useRef<Map<Element, DOMRect> | null>(null);
  const spots = (line: HTMLElement) => new Map([...line.children, ...after(line), ...after(line.closest("[data-line-info]"))].map(item => [item, item.getBoundingClientRect()]));
  if (drawn.current !== words && !before.current && box.current) before.current = spots(box.current);
  useLayoutEffect(() => {
    const was = before.current, line = box.current;
    drawn.current = words;
    before.current = null;
    if (!was || !canAnimate(line)) return;
    const still = reducedMotion(), pace = listPace(), come: Element[] = [];
    let glides = false;
    for (const [item, to] of spots(line)) {
      const from = was.get(item);
      if (!from) { if (to.width) come.push(item); continue; }
      const x = from.left - to.left, y = from.top - to.top;
      if (still || !from.width || !to.width || Math.abs(x) < 1 && Math.abs(y) < 1) continue;
      glides = true;
      item.animate([{ translate: `${x}px ${y}px` }, { translate: "0 0" }], pace);
    }
    for (const item of come) item.animate([{ opacity: 0 }, { opacity: 1 }], { ...appearPace(), delay: glides ? pace.duration * MADE_ROOM : 0, fill: "backwards" });
  }, [box, words]);
}

const tints = new WeakMap<Element, Animation>();
/**
 * "This is where you jumped to": the element's ground, and 3px round its outside, take a little of the turn's colour, hold
 * it, then let it go, over --motion-tint. The element has no shadow of its own. A second jump while it shows starts it
 * again.
 */
export function tint(element: Element | null) {
  if (!canAnimate(element)) return;
  tints.get(element)?.cancel();
  const ground = getComputedStyle(element).backgroundColor;
  const colour = `color-mix(in oklch, var(--turn) 22%, ${ground})`;
  const off: Keyframe = { backgroundColor: ground, boxShadow: "0 0 0 3px transparent" };
  const on: Keyframe = { backgroundColor: colour, boxShadow: `0 0 0 3px ${colour}` };
  const total = duration("tint");
  const animation = element.animate([off, { ...on, offset: Math.min(0.5, duration("fast") / total) }, { ...on, offset: 0.6 }, off],
    { duration: total, easing: "linear" });
  tints.set(element, animation);
  void animation.finished.then(() => tints.delete(element), () => {});
}

const flashes = new WeakMap<Element, Animation>();
/** The part of its time a `held` light stands lit for; the rest is its way out. */
export const LIT_UNTIL = 0.45;
/**
 * "This reached here": a frame in `colour` comes up round a positioned `element` and goes; only its opacity moves, so it
 * lays nothing out. `held`, it is an agent's, or a task's that goes completed: lit fully and held, over --motion-tint; else
 * it passes over --motion-flash. Lit again before it has gone, it starts again. Returns its light, for what follows on
 * from it.
 */
export function flash(element: HTMLElement, colour: string, held: boolean): Animation | undefined {
  if (!canAnimate(element)) return undefined;
  flashes.get(element)?.cancel();
  const frame = element.appendChild(document.createElement("i"));
  frame.dataset.signalRing = held ? "held" : "";
  frame.setAttribute("aria-hidden", "true");
  frame.style.color = colour;
  const animation = frame.animate(held ? [{ opacity: 0 }, { opacity: 1, offset: 0.08 }, { opacity: 1, offset: LIT_UNTIL }, { opacity: 0 }]
    : [{ opacity: 0 }, { opacity: 0.75, offset: 0.15 }, { opacity: 0 }], { duration: duration(held ? "tint" : "flash"), easing: easing("out") });
  flashes.set(element, animation);
  const out = () => frame.remove();
  void animation.finished.then(out, out);
  return animation;
}

/**
 * "Words are on their way": a dot of light in `colour` runs a line at `x`, head first, from the height `from` on the
 * screen to the height `to`, over --motion-travel, ease-move; only transform and opacity move. `landed` follows its
 * arrival. The function returned takes it away before.
 */
export function beam(x: number, from: number, to: number, colour: string, landed: () => void): () => void {
  const rail = document.createElement("i"), light = rail.appendChild(document.createElement("i"));
  if (!canAnimate(rail)) { landed(); return () => {}; }
  rail.dataset.signalRail = "";
  rail.setAttribute("aria-hidden", "true");
  const height = Math.abs(to - from);
  // The light is drawn running up: the line turned over, it runs down.
  Object.assign(rail.style, { left: `${x}px`, top: `${Math.min(from, to)}px`, height: `${height}px`, color: colour, scale: to > from ? "1 -1" : "" });
  document.body.append(rail);
  const timing = { duration: duration("travel"), easing: easing("move") };
  const line = rail.animate([{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.88 }, { opacity: 0 }], { ...timing, fill: "both" });
  // Shares of a short line, so it too is mostly run between the two.
  const setOff = Math.min(30, height / 5), slowFrom = Math.min(14, height / 10);
  const way = light.animate([{ transform: `translateY(${height}px) scaleY(.3)` }, { transform: `translateY(${height - setOff}px)`, offset: 0.12 },
    { transform: `translateY(${slowFrom}px)`, offset: 0.9 }, { transform: "scaleY(.25)" }], timing);
  void way.finished.then(() => { rail.remove(); landed(); }, () => {});
  return () => { line.cancel(); way.cancel(); rail.remove(); };
}

/**
 * A surface rising into place after `delay` ms (animate-rise, for what comes in later than it is drawn); reduced motion
 * only fades it in. Risen again before it has finished, it starts again (one rise at a time). Nothing is held once it
 * lands: it ends as the surface is drawn anyway.
 */
const rising = new WeakMap<Element, Animation>();
export function rise(element: Element | null, delay = 0) {
  if (!canAnimate(element)) return;
  rising.get(element)?.cancel();
  const shift = distance("shift");
  rising.set(element, element.animate(shift ? [{ opacity: 0, translate: `0 ${shift}px` }, { opacity: 1, translate: "0 0" }] : [{ opacity: 0 }, { opacity: 1 }],
    { duration: duration(shift ? "base" : "fast"), delay, easing: easing("out"), fill: "backwards" }));
}

/**
 * "This went there": a still copy of `from` lifts off it and shrinks into `mark` (a ✓ that has just been drawn where
 * the thing was taken), fading over the last part of the way as the mark grows into place under it. The way takes
 * --motion-slow ×1.5, in-out (it leaves a rest and comes to one); only transform and opacity move. Reduced motion:
 * nothing travels, the mark only fades in.
 */
export function carry(from: HTMLElement | null, mark: Element | null) {
  if (!canAnimate(from) || !canAnimate(mark)) return;
  if (reducedMotion()) { mark.animate([{ opacity: 0 }, { opacity: 1 }], { duration: duration("fast"), easing: easing("out") }); return; }
  const start = from.getBoundingClientRect(), end = mark.getBoundingClientRect();
  if (!start.width || !end.width) return;
  const { copy, place, remove } = stillCopy(from);
  Object.assign(copy.style, { position: "fixed", left: `${start.left}px`, top: `${start.top}px`, width: `${start.width}px`, height: `${start.height}px`,
    margin: "0", zIndex: "var(--layer-popover)", boxShadow: "var(--shadow-float)", willChange: "transform, opacity" });
  place();
  // It lands a little larger than the mark, so it is still a picture when it gets there.
  const scale = Math.max(end.width, CARRIED_PX) / start.width;
  const dx = end.left + end.width / 2 - (start.left + start.width / 2), dy = end.top + end.height / 2 - (start.top + start.height / 2);
  const total = duration("slow") * 1.5;
  const flight = copy.animate([{ transform: "translate(0, 0) scale(1)", opacity: 1 }, { opacity: 1, offset: 0.7 }, { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 0 }],
    { duration: total, easing: easing("in-out"), fill: "forwards" });
  void flight.finished.then(remove, remove);
  mark.animate([{ opacity: 0, scale: 0.75 }, { opacity: 1, scale: 1 }], { duration: duration("base"), delay: total * 0.8, easing: easing("pop"), fill: "backwards" });
}
/** The width a carried picture lands at, when the mark it lands on is smaller. */
const CARRIED_PX = 28;

/**
 * A still copy of `element` as it is drawn now, scrolled where it is, for what is gone from the page as it moves: a
 * picture of it. What is on its way somewhere (a fade, a move, a placeholder coming in, another copy fading) is held
 * where it is seen now, and nothing in it moves by the sheet's rules (styles.css). It keeps what draws it (its classes
 * and styles, the attributes the style sheets select on) and nothing that finds it (no ids, no other data-* marks, a
 * plain div at its root), so whatever looks for the original, a script or a check, finds the original alone. No
 * frames or players in it, nothing pressable, unseen by assistive technology. Around it stand shells of the ancestors
 * between it and its place (same tags and the attributes that draw them, each `display: contents`): they let the page's
 * selectors match and its inherited values pass as they did around the original, while making no box, so their
 * overflow, container, or transform rules neither clip nor move it. `place()` puts the outermost of them (the copy when
 * there are none) on the page, at the end of the body child that holds the element (the app's `#root`, a popup's
 * holder), or of `body` when there is none or that child is no longer attached; then it keeps the former place's shell
 * around it too. Inline on its root it carries the custom properties whose computed values there differ from the
 * place it was taken from, so it looks where it stood, then restores what is scrolled inside it. `remove()` takes the
 * outermost away.
 * Only what is seen is copied whole: what a scroller in it holds a screen or more past where it is scrolled to, which the
 * copy never shows, stays as its own empty box of the same size, so the copy is laid out and scrolled as the original
 * while a long history is not styled and laid out a second time for one screen of it.
 */
export function stillCopy(element: HTMLElement) {
  // Only rendered container elements can scroll or hold offscreen rows; walk top-down so skipped
  // (display: none / content-visibility: auto) subtrees and leaf/SVG nodes are never inspected.
  const all = drawnContainers(element);
  const scrolled = all.filter((each) => each.scrollTop > 0).map((each) => [pathIn(element, each), each.scrollTop] as const);
  const moving = [...new Set((element.getAnimations?.({ subtree: true }) ?? []).map((each) => (each.effect as KeyframeEffect | null)?.target)
    .filter((each): each is Element => each instanceof Element))].map((each) => {
    const drawn = getComputedStyle(each);
    return [pathIn(element, each), { opacity: drawn.opacity, transform: drawn.transform, translate: drawn.translate, rotate: drawn.rotate, scale: drawn.scale }] as const;
  });
  // Remember every ancestor up to the body child that holds the element; whether that child is still attached is decided when placing.
  const ancestors: HTMLElement[] = [];
  for (let at = element.parentElement; at && at !== document.body; at = at.parentElement) ancestors.push(at);
  const placeIn = ancestors.at(-1)?.parentElement === document.body ? ancestors.at(-1)! : null;
  const carried = differingCustomProperties(element, placeIn ?? document.body);
  const copy = document.createElement("div");
  for (const { name, value } of element.attributes) copy.setAttribute(name, value);
  const unseen = unseenPast(element, all);
  const holding = holders(unseen);
  copy.append(...[...element.childNodes].map((each) => copySeen(each, unseen, holding)));
  // Found before anything is taken out of it, so each is the one that was scrolled or held.
  const at = (path: number[]) => path.reduce<Element | undefined>((node, index) => node?.children[index], copy);
  const scrolls = scrolled.map(([path, top]) => [at(path), top] as const);
  for (const [path, drawn] of moving) { const each = at(path); if (each instanceof HTMLElement || each instanceof SVGElement) Object.assign(each.style, drawn); }
  const drawing = styledAttributes();
  stripCopyAttributes(copy, drawing);
  const picture = pictureAt(copy, ancestors, drawing);
  let { outer } = picture;
  // Scrolled as the original only once it is on the page.
  const place = () => {
    for (const [name, value] of carried) copy.style.setProperty(name, value);
    const into = placeIn?.isConnected ? placeIn : document.body;
    outer = picture.shell(into === document.body ? ancestors : ancestors.slice(0, -1));
    into.append(outer);
    for (const [each, top] of scrolls) if (each instanceof HTMLElement) each.scrollTop = top;
  };
  const remove = () => outer.remove();
  return { copy, place, remove };
}
/** Marks `copy`, stripped of what names its original, as a picture of it: no presses, no motion of its own, and
 * unknown to assistive technology. `shell` wraps it in empty boxes like `ancestors`, so what the sheet says of them holds. */
function pictureAt(copy: HTMLElement, ancestors: readonly HTMLElement[], drawing: ReadonlySet<string>) {
  // What moves inside it by the sheet's rules (a placeholder's pulse) stands still, rather than start again (styles.css).
  copy.setAttribute("data-still-copy", "");
  copy.style.pointerEvents = "none";
  copy.querySelectorAll("iframe, video, audio").forEach((each) => each.remove());
  const shell = (shelled: readonly HTMLElement[] = ancestors) => {
    let outer = copy;
    for (const ancestor of shelled) {
      const box = document.createElement(ancestor.tagName);
      for (const { name, value } of ancestor.attributes) box.setAttribute(name, value);
      stripCopyAttributes(box, drawing);
      box.style.display = "contents";
      box.append(outer);
      outer = box;
    }
    outer.setAttribute("aria-hidden", "true");
    outer.inert = true;
    return outer;
  };
  return { outer: copy, shell };
}
/**
 * A picture of `element` for after it is taken out of the page, to call just before. Nothing is read from styles or
 * layout, which would style the whole page once more in the middle of that change: it is copied as marked up, at rest,
 * and scrolled as `scrolled` says. `place` puts it back under what is still on the page.
 */
export function departedCopy(element: HTMLElement, scrolled: ReadonlyMap<Element, number>) {
  const ancestors: HTMLElement[] = [];
  for (let at = element.parentElement; at && at !== document.body; at = at.parentElement) ancestors.push(at);
  const scrolls = [...scrolled].filter(([each]) => element.contains(each)).map(([each, top]) => [pathIn(element, each), top] as const);
  const copy = element.cloneNode(true) as HTMLElement;
  const held = scrolls.map(([path, top]) => [path.reduce<Element | undefined>((node, index) => node?.children[index], copy), top] as const);
  const drawing = styledAttributes();
  stripCopyAttributes(copy, drawing);
  const picture = pictureAt(copy, ancestors, drawing);
  let { outer } = picture;
  const place = () => {
    const gone = ancestors.findIndex((each) => each.isConnected);
    outer = picture.shell(gone < 0 ? ancestors : ancestors.slice(0, gone));
    (ancestors[gone] ?? document.body).append(outer);
    for (const [each, top] of held) if (each instanceof HTMLElement) each.scrollTop = top;
  };
  const remove = () => outer.remove();
  return { copy, place, remove };
}
/** The custom properties `element` computes differently from `host`, where its still copy stands instead. */
function differingCustomProperties(element: HTMLElement, host: HTMLElement) {
  const from = getComputedStyle(element), to = getComputedStyle(host);
  const differing: [string, string][] = [];
  for (let i = 0; i < from.length; i++) {
    const name = from.item(i);
    if (!name.startsWith("--")) continue;
    const value = from.getPropertyValue(name);
    if (value !== to.getPropertyValue(name)) differing.push([name, value]);
  }
  return differing;
}
/** Collect drawn container elements top-down, visiting every subtree (a display: contents box is not itself drawn, yet its children are). */
function drawnContainers(root: HTMLElement) {
  const containers: HTMLElement[] = [];
  const visit = (parent: Element) => {
    for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
      if (!(child instanceof HTMLElement)) continue;
      const canScrollLeaf = child.tagName === "TEXTAREA" || child.tagName === "PRE";
      if ((child.childElementCount > 0 || canScrollLeaf) && drawnNow(child)) containers.push(child);
      if (child.childElementCount > 0) visit(child);
    }
  };
  visit(root);
  return containers;
}
function stripCopyAttributes(root: Element, drawing: ReadonlySet<string>) {
  const strip = (node: Element) => {
    const attrs = node.attributes;
    for (let i = attrs.length - 1; i >= 0; i--) {
      const name = attrs[i]!.name;
      if (name === "id" || name.startsWith("data-") && !drawing.has(name)) node.removeAttribute(name);
    }
    for (let child = node.firstElementChild; child; child = child.nextElementSibling) strip(child);
  };
  strip(root);
  // A picture's labels name nothing, and a label that names no control is a fault in a page: their words stand in spans.
  for (const label of root.querySelectorAll("label[for]")) {
    const words = document.createElement("span");
    for (const { name, value } of label.attributes) if (name !== "for") words.setAttribute(name, value);
    words.append(...label.childNodes);
    label.replaceWith(words);
  }
}
/**
 * What the scrollers among `elements` hold wholly a screen or more past where they are scrolled to, outermost first, each
 * with its laid-out height: a copy never scrolls, so none of it shows. Measured in layout (offsets), not as drawn, so a
 * card carried and turned by a finger is measured the same. A screen of margin keeps what draws outside its own box
 * (a rail, a shadow) where it shows. Only boxes stacked one under another (block flow, or a single column of flex
 * items) are left empty, under boxes as wide as what holds them: what a table, grid, flex row or a box sized to its
 * content lays out from all it holds (a column's width from every row) is copied whole, so what shows of it is laid
 * out as before.
 */
function unseenPast(root: HTMLElement, elements: readonly HTMLElement[]) {
  const unseen = new Map<Element, string>();
  for (const scroller of elements) {
    if (scroller.clientHeight <= 0 || scroller.scrollHeight <= scroller.clientHeight + 1) continue;
    const style = getComputedStyle(scroller);
    if (style.overflowY === "visible" || !stacks(style) || !fillsUpTo(root, scroller)) continue;
    const end = scroller.scrollTop + 2 * scroller.clientHeight;
    const top = topIn(scroller);
    // A parent that draws no box of its own still lays its children out in the same containing box.
    const visit = (parent: Element, boxStyle: CSSStyleDeclaration) => {
      for (const child of parent.children) {
        if (!(child instanceof HTMLElement) || unseen.has(child)) continue;
        const drawn = getComputedStyle(child);
        if (drawn.display === "contents") { visit(child, boxStyle); continue; }
        if (!stacked(drawn, boxStyle)) continue;
        const at = top(child);
        if (at === null) continue;
        if (at >= end) unseen.set(child, drawn.height);
        else if (at + child.offsetHeight > end && stacks(drawn) && fills(child, boxStyle)) visit(child, drawn);
      }
    };
    visit(scroller, style);
  }
  return unseen;
}
/**
 * Every box from `root` down to `box` is stacked in what holds it and fills it, so nothing between takes its width from
 * what `box` holds (a scroller inside a box sized to its content counts in that box's width).
 */
function fillsUpTo(root: HTMLElement, box: HTMLElement) {
  for (let at = box; at !== root;) {
    let around = at.parentElement;
    while (around && around !== root && getComputedStyle(around).display === "contents") around = around.parentElement;
    if (!around) return false;
    const style = getComputedStyle(at), held = getComputedStyle(around);
    if (!stacks(held) || !stacked(style, held) || !fills(at, held)) return false;
    at = around;
  }
  return true;
}
const BLOCK_FLOW = new Set(["block", "flow-root", "list-item"]);
/** A box that stacks what it holds one under another, each as wide as it leaves room for: block flow, or one flex column. */
const stacks = (style: CSSStyleDeclaration) => BLOCK_FLOW.has(style.display)
  || style.display === "flex" && style.flexDirection.startsWith("column") && style.flexWrap === "nowrap";
/** A box stacked in what holds it (`around`, which stacks): in its flow as a block, neither floated nor taken out of it. */
const stacked = (style: CSSStyleDeclaration, around: CSSStyleDeclaration) => style.display !== "none" && style.float === "none"
  && style.position !== "absolute" && style.position !== "fixed" && (around.display === "flex" || !style.display.startsWith("inline"));
/**
 * A box as wide as what holds it (`around`, which stacks) leaves room for, by how its width is set, not by what it holds:
 * no width sized to its content (fit-content, min-content, max-content), and stretched across a flex column (where an
 * auto side margin takes the stretch away). Read from the computed values, not the drawn width, which a box grown to its
 * limit by a long line would match too.
 */
function fills(element: HTMLElement, around: CSSStyleDeclaration) {
  const sizes = element.computedStyleMap?.();
  if (!sizes) return false;
  if (["width", "min-width", "max-width"].some((name) => String(sizes.get(name)).includes("content"))) return false;
  if (around.display !== "flex") return true;
  if (["margin-left", "margin-right"].some((name) => String(sizes.get(name)) === "auto")) return false;
  const self = String(sizes.get("align-self"));
  return ["stretch", "normal"].includes(self === "auto" ? around.alignItems : self);
}
/** Where `element` starts in what `scroller` holds, from the offsets layout gave it; null when it has none (contents, fixed). */
function topIn(scroller: HTMLElement) {
  const base = scroller.offsetParent, known = new Map<Element, number | null>();
  const top = (element: HTMLElement): number | null => {
    if (known.has(element)) return known.get(element)!;
    const parent = element.offsetParent;
    const at = !(parent instanceof HTMLElement) ? null
      : parent === scroller ? element.offsetTop
      : parent === base ? element.offsetTop - scroller.offsetTop - scroller.clientTop
      : scroller.contains(parent) ? (top(parent) === null ? null : top(parent)! + parent.clientTop + element.offsetTop) : null;
    known.set(element, at);
    return at;
  };
  return top;
}
/** A deep copy of `node`, but what is unseen as its own empty box, as high as it is laid out (its computed height). */
function copySeen(node: Node, unseen: ReadonlyMap<Element, string>, holding = holders(unseen)): Node {
  const height = node instanceof Element ? unseen.get(node) : undefined;
  if (height !== undefined) {
    const box = node.cloneNode(false) as HTMLElement;
    box.style.height = height;
    return box;
  }
  if (!holding.has(node)) return node.cloneNode(true);
  const copy = node.cloneNode(false);
  for (const child of node.childNodes) copy.appendChild(copySeen(child, unseen, holding));
  return copy;
}
/** Every element with something unseen inside it. */
function holders(unseen: ReadonlyMap<Element, string>) {
  const holding = new Set<Node>();
  for (const each of unseen.keys()) for (let at = each.parentElement; at && !holding.has(at); at = at.parentElement) holding.add(at);
  return holding;
}
const pathIn = (root: Element, node: Element) => {
  const path: number[] = [];
  for (let at: Element | null = node; at && at !== root; at = at.parentElement) path.unshift([...at.parentElement!.children].indexOf(at));
  return path;
};
const EMPTY_ATTRIBUTES: ReadonlySet<string> = new Set();

/** The attributes a sheet selects on or draws from (`attr()`: a table cell's floor, TableFrame). */
function attributesOf(sheet: CSSStyleSheet): ReadonlySet<string> {
  let css = "";
  // A sheet from another origin cannot be read; the page's own are.
  try {
    for (const rule of sheet.cssRules) css += `${rule.cssText}\n`;
  } catch {
    return EMPTY_ATTRIBUTES;
  }
  return css ? new Set(extractStyleAttributes(css)) : EMPTY_ATTRIBUTES;
}

// Built pages embed precomputed attribute lists for emitted CSS assets in `<meta name="alpacawork-style-attributes">`,
// avoiding runtime scanning of large linked bundles without mutating content-hashed JS chunks.
let prebuiltMeta: HTMLMetaElement | null | undefined;
let prebuiltLinkedAttributes: Map<string, ReadonlySet<string>> | null = null;
function readPrebuiltLinkedAttributes(): Map<string, ReadonlySet<string>> | null {
  const meta = document.querySelector<HTMLMetaElement>(`meta[name="${STYLE_ATTRIBUTES_META}"]`);
  if (meta === prebuiltMeta) return prebuiltLinkedAttributes;
  prebuiltMeta = meta;
  prebuiltLinkedAttributes = null;
  if (!meta?.content) return null;
  try {
    const parsed = JSON.parse(meta.content) as Record<string, readonly string[]>;
    prebuiltLinkedAttributes = new Map(Object.entries(parsed).map(([file, names]) => [file, new Set(names)]));
  } catch {
    prebuiltLinkedAttributes = null;
  }
  return prebuiltLinkedAttributes;
}

function prebuiltAttributesFor(sheet: CSSStyleSheet): ReadonlySet<string> | null {
  if (!sheet.href) return null;
  const map = readPrebuiltLinkedAttributes();
  if (!map) return null;
  let pathname: string;
  try { pathname = new URL(sheet.href, document.baseURI).pathname; } catch { return null; }
  for (const [file, names] of map) {
    if (pathname.endsWith(`/${file}`) || pathname === file) return names;
  }
  return null;
}

const linkedAttributes = new WeakMap<CSSStyleSheet, ReadonlySet<string>>();
function attributesIn(sheet: CSSStyleSheet) {
  if (!(sheet.ownerNode instanceof HTMLLinkElement)) return attributesOf(sheet);
  let names = linkedAttributes.get(sheet);
  if (!names) {
    names = prebuiltAttributesFor(sheet) ?? attributesOf(sheet);
    linkedAttributes.set(sheet, names);
  }
  return names;
}

/** Index the linked styles before the first still copy has to read them. */
export function warmMotionStyles() {
  for (const sheet of document.styleSheets) if (sheet.ownerNode instanceof HTMLLinkElement) attributesIn(sheet);
}

function styledAttributes() {
  const names = new Set<string>();
  for (const sheet of document.styleSheets) for (const name of attributesIn(sheet)) names.add(name);
  return names;
}

/**
 * Reading moved by `by` pixels at once (its scroll position set): what is read glides there from where it stood, on
 * the compositor. A glide still under way goes on from where it is drawn. Nothing moves under reduced motion. `curve`:
 * the one it glides on, a disclosure's (in-out) where something unfolds with it.
 */
export function glideReading(element: HTMLElement, by: number, curve: Curve = "move") {
  if (!canAnimate(element)) return;
  const moving = element.getAnimations().filter((each) => each.id === "reading-glide");
  // Nothing more to move by: the glide under way goes on as it is, rather than from its slow start again.
  if (by === 0 && moving[0]) return moving[0];
  const drawn = moving.length ? new DOMMatrixReadOnly(getComputedStyle(element).transform).m42 : 0;
  moving.forEach((each) => each.cancel());
  const from = by + drawn;
  if (reducedMotion() || Math.abs(from) < 1) return;
  return element.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], { id: "reading-glide", duration: duration("base"), easing: easing(curve) });
}

/** Words new in their place fade in, in the time what is under them makes room (makeRoomForWords). */
export function wordsFade(words: HTMLElement | null) {
  if (canAnimate(words)) words.animate([{ opacity: 0 }, { opacity: 1 }], { duration: duration("base"), easing: easing("move") });
}
/**
 * A reply's `words` changed (or went: null) over what stands `under` them, which now stands `by` px from where it was laid out. All of it
 * slides to its place in the time and on the curve the reading glides (glideReading), so a thread following its end carries
 * it one way only, and the words show only as far as it has made room (a clip, which lays nothing out), so it never passes
 * over them. A change on the way goes on from where it is drawn. Reduced motion: nothing slides.
 */
export function makeRoomForWords(words: HTMLElement | null, under: readonly (HTMLElement | null)[], by: number) {
  const first = under[0] ?? null;
  if (!canAnimate(first) || Math.abs(by) < 1) return;
  const drawn = new DOMMatrixReadOnly(getComputedStyle(first).transform).m42, from = by + drawn;
  for (const element of [words, ...under]) element?.getAnimations().filter(each => each.id === "words-room").forEach(each => each.cancel());
  if (reducedMotion() || Math.abs(from) < 1) return;
  const timing = { id: "words-room", duration: duration("base"), easing: easing("move") };
  for (const element of under) if (element) flipTranslateY(element, from, timing);
  if (from < 0 && words) clipBottom(words, -from, 0, timing);
}
/**
 * What stood at the top of `element` left `by` px of room: the room stays and closes, in the same time and on the same
 * curve. It is laid out, not drawn, so all that `element` holds, new there or not, comes up with it, and a reading held in
 * place there can stay held (thread-position.ts). Outside `element` everything is laid out as it will be from the start
 * (the margin takes the room back), so what follows the thread's end goes there once. Reduced motion: it closes at once.
 */
export function closeRoomOver(element: HTMLElement | null, by: number) {
  if (!canAnimate(element) || reducedMotion() || by < 1) return;
  element.animate([{ paddingTop: `${by}px`, marginBottom: `${-by}px` }, { paddingTop: "0px", marginBottom: "0px" }], { id: "room-over", duration: duration("base"), easing: easing("move") });
}
/** The room still closing at the top of `element` (closeRoomOver): what it holds will stand that much higher. */
export const roomClosingOver = (element: HTMLElement | null) =>
  element?.getAnimations().some(each => each.id === "room-over") ? Number.parseFloat(getComputedStyle(element).paddingTop) : 0;

/** What a surface looks like, for the one that takes its place: its height and its corners (top left, top right, bottom
 * right, bottom left), as laid out. */
export type Shape = { height: number; radii: number[] };
export function surfaceShape(element: HTMLElement): Shape {
  const height = element.getBoundingClientRect().height, style = getComputedStyle(element);
  // As drawn: a round end (rounded-full) is half the height, not the huge length it is written as, so it can change smoothly.
  return { height, radii: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius]
    .map(value => Math.min(Number.parseFloat(value) || 0, height / 2)) };
}
/** What a surface still reshaping is drawn as now (taken away on the way, too), or null once it is its own shape. */
export const drawnShape = (element: HTMLElement): Shape | null => reshaping.get(element)?.drawn() ?? null;
const corners = (radii: number[]) => radii.map(radius => `${radius}px`).join(" ");

/**
 * A surface taking another's place at the same place (the coordinator's one line, its input): it is laid out as it now
 * is at once, and drawn starting at the height and corners the other had, growing or shrinking to its own over
 * --motion-base (out), so the one seems to become the other. It keeps the edge it is placed by (`anchor`: its foot, or
 * its top when it stands by the screen's top) and its other edge moves; what it holds is where it now is, shown as the
 * moving edge uncovers it, from the first frame (faded in, the surface would show empty as it starts to move, a
 * flicker). Only a clip moves, so the page is laid out once and the compositor draws the way (it goes on smoothly while
 * script runs): the surface's look is lent to a skin behind what it holds, as tall as the taller of the two from the
 * edge it keeps (styles.css `[data-reshaping]`), and the clip shows as much of it as the shape is now. Its shadow,
 * outside the clip, comes with the shape it lands on. What stands on its top (`riders`) rides on that edge as it moves.
 * Reduced motion: it only fades in.
 */
/** The reshape under way on each surface: what it is drawn as now, and ending it, which gives back what it lent at once. */
const reshaping = new WeakMap<HTMLElement, { drawn: () => Shape; stop: () => void }>();
export function reshape(element: HTMLElement | null, from: Shape, { anchor = "bottom", riders = [] }: { anchor?: "top" | "bottom"; riders?: (Element | null)[] } = {}) {
  if (!canAnimate(element)) return;
  // Turned back on the way (the input opened again while it shrinks), it goes on from what it is drawn as (`drawnShape`).
  reshaping.get(element)?.stop();
  if (reducedMotion()) { element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: duration("fast"), easing: easing("out") }); return; }
  const to = surfaceShape(element), rise = to.height - from.height;
  if (Math.abs(rise) < 2) return;
  const style = element.style, drawn = getComputedStyle(element), position = style.position;
  // The skin stands from the edge kept: the surface is what it is placed from.
  if (drawn.position === "static") style.position = "relative";
  style.setProperty("--reshape-tall", `${Math.max(from.height, to.height)}px`);
  style.setProperty("--reshape-edge", drawn.borderBottomWidth);
  // As round as the less round of the two at each corner: the clip, rounder, draws the corner the shape has now.
  style.setProperty("--reshape-radius", corners(to.radii.map((radius, at) => Math.min(radius, from.radii[at] ?? radius))));
  element.setAttribute("data-reshaping", anchor);
  // The edge that moves, from the other's height to its own (past its own edge while it shrinks, where only the skin is).
  const clip = (by: number, radii: number[]) => `inset(${anchor === "bottom" ? `${by}px 0px 0px` : `0px 0px ${by}px`} round ${corners(radii)})`;
  const timing = { duration: duration("base"), easing: easing("out") };
  const move = element.animate([{ clipPath: clip(rise, from.radii) }, { clipPath: clip(0, to.radii) }], timing);
  // Its top moves only when it keeps its foot.
  const rides = anchor === "bottom" ? riders.filter(canAnimate).map(rider => rider.animate([{ translate: `0 ${rise}px` }, { translate: "0 0" }], timing)) : [];
  const stop = () => {
    if (reshaping.get(element)?.stop !== stop) return;
    reshaping.delete(element);
    move.cancel();
    for (const ride of rides) ride.cancel();
    element.removeAttribute("data-reshaping");
    for (const name of ["--reshape-tall", "--reshape-edge", "--reshape-radius"]) style.removeProperty(name);
    style.position = position;
  };
  const drawnNow = (): Shape => {
    const done = Number(move.effect?.getComputedTiming().progress ?? 1), mix = (a: number, b: number) => a + (b - a) * done;
    return { height: mix(from.height, to.height), radii: to.radii.map((radius, at) => mix(from.radii[at] ?? radius, radius)) };
  };
  reshaping.set(element, { drawn: drawnNow, stop });
  void move.finished.then(stop, stop);
}

/**
 * A sheet standing on its foot whose top edge goes to another height that no hand gave it (the conversation making room
 * for the task rising behind it): it is laid out as tall as the taller of the two heights, and a clip moves its top edge
 * from `from` px to `to` px over --motion-slow (out), the time and curve of a sheet rising, so the two move as one. Only
 * the clip moves. What stands at its top (`riders`: its grip, its head) is not drawn on the way, as the edge would cut it:
 * a translate beside a moving clip runs ahead of it by a frame or two, showing what the head covers; it fades in where it
 * lands (fadeIn). What it shows (`content`) moves `from` px to `to` px on the way: the part of the edge's way its scroll
 * cannot take up, so it is where it will be laid out when the edge lands, and never jumps there. `landed` is called once
 * the edge is there; the caller then lays it out at `to` and ends the glide. Returns the ending. Reduced motion: it does
 * not move.
 */
export function glideTop(element: HTMLElement, from: number, to: number, riders: Element[],
  content: { element: Element | null; from: number; to: number }, landed: () => void): () => void {
  // Its layout height, not its drawn one: a clip's inset is in its own untransformed box (it may still be scaled as it arises).
  const tall = element.offsetHeight;
  if (reducedMotion() || !canAnimate(element) || Math.abs(from - to) < 2) { landed(); return () => {}; }
  const radii = corners(surfaceShape(element).radii);
  const timing = { duration: duration("slow"), easing: easing("out"), fill: "forwards" as const };
  const move = element.animate([{ clipPath: `inset(${tall - from}px 0px 0px round ${radii})` }, { clipPath: `inset(${tall - to}px 0px 0px round ${radii})` }], timing);
  const away = riders.filter(canAnimate).map(rider => rider.animate([{ opacity: 0 }, { opacity: 0 }], timing));
  const shifts = canAnimate(content.element) && (content.from || content.to)
    ? [content.element.animate([{ translate: `0 ${content.from}px` }, { translate: `0 ${content.to}px` }], timing)] : [];
  let over = false;
  const stop = () => {
    if (over) return;
    over = true;
    move.cancel();
    for (const other of [...away, ...shifts]) other.cancel();
    riders.forEach(fadeIn);
  };
  // Cancelled from elsewhere (every animation on it ended at once), it lands all the same rather than stay where it was.
  void move.finished.then(() => { if (!over) landed(); }, () => { if (!over) { stop(); landed(); } });
  return stop;
}

/**
 * A surface coming up over what is under it rises a little into place and fades in over --motion-base (out): the
 * coordinator's conversation over its input; the diff into the room the reader leaves, over --motion-slow (`step`)
 * after `delay` (styles.css, Panel); going, it sinks back the same way from wherever it is drawn (in-out) and stays
 * gone until it is taken away. Reduced motion: it only fades.
 */
export function arise(element: HTMLElement | null, { step = "base", delay = 0 }: { step?: "base" | "slow"; delay?: number } = {}) {
  if (!canAnimate(element)) return;
  const far = distance("shift-far");
  // Called back while it sinks, it rises from where it is drawn, not from nothing again.
  const moving = element.getAnimations?.() ?? [], drawn = getComputedStyle(element), going = moving.length > 0;
  // From a height something was drawing it at (a phone sheet settling), it comes back to its own as it rises.
  const sized = going && far && moving.some(animatesHeight);
  const from: Keyframe = going ? { opacity: drawn.opacity, ...far && { translate: drawn.translate, scale: drawn.scale }, ...sized && { height: drawn.height } }
    : far ? { opacity: 0, translate: `0 ${far}px`, scale: "0.98" } : { opacity: 0 };
  moving.forEach(move => move.cancel());
  const to: Keyframe = far ? { opacity: 1, translate: "0 0", scale: "1", ...sized && { height: getComputedStyle(element).height } } : { opacity: 1 };
  element.animate([from, to], { duration: duration(step), delay, easing: easing("out"), fill: "backwards" });
}
const heightEffects = new WeakMap<KeyframeEffect, boolean>();
/** Only the property names are stable for an effect. Read drawn heights and transition endpoints when needed. */
function animatesHeight(move: Animation) {
  if ("transitionProperty" in move) return move.transitionProperty === "height";
  const effect = move.effect;
  if (!(effect instanceof KeyframeEffect)) return false;
  let height = heightEffects.get(effect);
  if (height === undefined) {
    // The app replaces effects when their properties change. Avoid resolving the same keyframes on every layout read.
    height = effect.getKeyframes().some(frame => "height" in frame);
    heightEffects.set(effect, height);
  }
  return height;
}
export function sink(element: HTMLElement | null): Animation | null {
  if (!canAnimate(element)) return null;
  const far = distance("shift-far");
  const drawn = getComputedStyle(element), moving = element.getAnimations();
  // Taken from a height something else was drawing it at (a phone sheet settling), it keeps that height as it goes.
  // Otherwise it moves only what the compositor draws, so it goes smoothly whatever script runs meanwhile.
  const held = moving.some(animatesHeight) ? { height: drawn.height } : {};
  const from = { opacity: drawn.opacity, translate: drawn.translate, scale: drawn.scale, ...held };
  moving.forEach(move => move.cancel());
  return element.animate(far ? [from, { opacity: 0, translate: `0 ${far}px`, scale: "0.98", ...held }] : [{ opacity: from.opacity }, { opacity: 0 }],
    { duration: duration("base"), easing: easing("in-out"), fill: "forwards" });
}

/** A list still filling in after it is first drawn (its later pages, its notices) is settling, not changing. */
const SETTLING_MS = 1000;
/** The keys an item answers to: one, or several for an item standing for several (a group of rows). Those in an item
 * that holds others (`data-motion-holder`, a card of rows) are its own: another may hold a row of the same key. */
const keysOf = (item: HTMLElement): string[] => {
  const keys = item.dataset.motionKey!.split(" "), holder = item.parentElement?.closest<HTMLElement>("[data-motion-key][data-motion-holder]");
  return holder ? keys.map(key => `${keysOf(holder)[0]!} ${key}`) : keys;
};
/** The items of the list in `root` that an item stands in (a row's card), nearest first; most stand in none. */
const holdersOf = (root: HTMLElement, item: HTMLElement) => {
  const holders: HTMLElement[] = [];
  for (let at = item.parentElement?.closest<HTMLElement>("[data-motion-key]"); at && root.contains(at); at = at.parentElement?.closest<HTMLElement>("[data-motion-key]"))
    holders.push(at);
  return holders;
};

/** What the folds in a list glide of it: how far each is drawn from its place (`by`), how much of that by a fold not yet
 * seen (`begun`), which takes it there from where it was seen, and the glides, which the list's own moves add to. Not yet
 * seen is one made in this frame, or one still waiting to be drawn that was made after the list last read its places
 * (`since`): a size observer tells the list of its change a frame's clock later than it was made. */
type Flows = Map<Element, { by: number; begun: number; glides: Animation[] }>;
const flowsIn = (root: HTMLElement, since = glidesMade) => {
  const flows: Flows = new Map(), frame = frameNow();
  for (const animation of root.getAnimations?.({ subtree: true }) ?? []) {
    const glide = flowGlides.get(animation), at = (animation.effect as KeyframeEffect | null)?.target;
    if (!glide || !at) continue;
    const now = lerp(glide.from, glide.to, readProgress(animation));
    const { by, begun, glides } = flows.get(at) ?? { by: 0, begun: 0, glides: [] };
    flows.set(at, { by: by + now, begun: begun + (glide.made === frame || glide.order > since && animation.pending ? now : 0), glides: [...glides, animation] });
  }
  return flows;
};
/** How far the folds draw `item` from its place, with what it stands in. */
const flowOf = (flows: Flows, item: HTMLElement) => {
  let by = 0, begun = 0;
  for (const [at, flow] of flows) if (at.contains(item)) { by += flow.by; begun += flow.begun; }
  return { by, begun };
};

/** A list's moves under way, by the keys of what they move: a row drawn anew under a key it had (React made it again)
 * still knows how far it is drawn from its place. `by` is where the move started from its place (it ends at none).
 * An item trading places with another has a `level` to lie at (`layers`) and its `ground` drawn for as long as it moves. */
type Moves = Map<string, { animation: Animation; by: number; level: number | undefined; ground: Animation | null }>;
/** A move as it was when a change stopped it: where it started from its place, when (null: not yet), its timing and level. */
type UnderWay = { by: number; started: Animation["startTime"]; timing: KeyframeAnimationOptions; level: number | undefined };
/**
 * A move with no clock yet may be drawn well on already: while the page is busy the compositor starts it and tells the
 * page only later. Stopped and made again from what the page reads, it would jump back to where it began. One still
 * to wait out a delay is drawn where it began, and one whose element has left the page has nothing to run on.
 */
const unread = (animation: Animation) => animation.startTime === null && animation.playState === "running"
  && !!(animation.effect as KeyframeEffect | null)?.target?.isConnected && !animation.effect!.getTiming().delay;
/** A move left running counts as a glide on its item's way (`flowsIn`): read with the places, and added to. */
const runOn = (animation: Animation, from: number) => flowGlides.set(animation, { from, to: 0, made: -1, order: 0 });
/**
 * How far each key's item is drawn from its place, read from its move's eased progress (0 while it waits, drawn as
 * it starts; none once it is over): now when `stop` ends the move there, else as the places about to be read find it.
 * Read for every key before anything ends, so a row parting into two, or two joining, each keep what was drawn under
 * their own keys; `stop` then ends every move, so the list is measured where it stands.
 * `underWay` is what each was, for the items whose place the change leaves as it was: their move goes on. One that
 * cannot be read (`unread`) is not ended: it runs on, and the change is laid on top of it.
 */
const drawnOffs = (moves: Moves, stop: boolean) => {
  const offs = new Map<string, number>(), underWay = new Map<string, UnderWay>();
  const left = new Set<Animation>(), progress = stop ? drawnProgress : readProgress;
  for (const [key, { animation, by, level }] of moves) {
    if (stop && unread(animation)) { left.add(animation); runOn(animation, by); continue; }
    const over = animation.playState === "finished" || animation.playState === "idle";
    offs.set(key, over ? 0 : by * (1 - progress(animation)));
    if (!over && animation.effect) underWay.set(key, { by, started: animation.startTime, timing: animation.effect.getTiming() as KeyframeAnimationOptions, level });
  }
  if (stop) {
    for (const { animation, ground } of new Set(moves.values())) if (!left.has(animation)) { animation.cancel(); ground?.cancel(); }
    moves.clear();
  }
  return { offs, underWay };
};
/** How far the item under `key`, standing in the items `within`, is drawn from its place: its own move and theirs. */
const drawnOff = (offs: ReadonlyMap<string, number>, key: string, within: readonly string[]) =>
  [key, ...within].reduce((sum, each) => sum + (offs.get(each) ?? 0), 0);
/** A colour that lets what is behind it show: computed styles write an alpha only below 1. */
const seeThrough = (colour: string) => /^rgba\(|\/[^/()]*\)$/.test(colour);
/**
 * Draws `item` on the ground it is seen on while it moves: its own colour (a hover, a selection) over the colours behind
 * it, down to the first that lets nothing through, lying at `level`. A row has no ground of its own at rest, so the words
 * of a row passing over or under it would show through its words.
 */
const drawOnGround = (item: HTMLElement, level: number, timing: KeyframeAnimationOptions) => {
  const washes: string[] = [];
  let ground = "Canvas";
  for (let at: HTMLElement | null = item; at; at = at.parentElement) {
    const colour = getComputedStyle(at).backgroundColor;
    if (!colour || isTransparentColor(colour)) continue;
    if (!seeThrough(colour)) { ground = colour; break; }
    washes.push(`linear-gradient(${colour}, ${colour})`);
  }
  const drawn: Keyframe = { backgroundColor: ground, zIndex: level, ...washes.length > 0 && { backgroundImage: washes.join() } };
  return item.animate([drawn, drawn], timing);
};
/**
 * The level of each item whose order with another changes on the way: 1 for one going at least as far as all it trades
 * places with, which so lies over them, 0 for the others; no higher, so a sticky heading (2) stays over its rows. All of
 * them are drawn on a ground, so whichever lies on top, none shows through another (also an unpositioned one, a heading,
 * whose level does not count). `paths` says where each item's top is drawn from and to; one that does not glide stands
 * where it lands. Items trade places within what they stand in (`holder`): cards trading places take their rows along.
 */
const layers = (paths: readonly { item: HTMLElement; holder: HTMLElement | undefined; from: number; to: number }[]) => new Map(paths.flatMap(a => {
  const traded = paths.filter(b => a.holder === b.holder && (a.from - b.from) * (a.to - b.to) < 0);
  const level = traded.every(b => Math.abs(a.from - a.to) > Math.abs(b.from - b.to) - 1) ? 1 : 0;
  return traded.length ? [[a.item, level] as const] : [];
}));
/** A move that waits (`delay`) is drawn as it starts until then: where the item stood, or not yet there. One that goes on
 * keeps its clock, so a slow frame meanwhile does not hold it up; a new one takes the clock it is carried on (`since`).
 * It adds to the folds that glide the item meanwhile (`flowing`). */
const move = (moves: Moves, item: HTMLElement, { by: from, on }: Start, timing: KeyframeAnimationOptions, since: Animation["startTime"], over?: number, flowing: readonly Animation[] = []) => {
  const by = on ? on.by : from, pace = on ? on.timing : timing, started = on ? on.started : since;
  const animation = flipTranslateY(item, by, { ...pace, composite: flowing.length ? "add" : "replace" }, { startTime: started, taken: movedBy(flowing) });
  const level = over === undefined ? on?.level : Math.max(over, on?.level ?? 0);
  const ground = level === undefined ? null : drawOnGround(item, level, pace);
  if (ground && started !== null) ground.startTime = started;
  const under = { animation, by, level, ground };
  for (const key of keysOf(item)) moves.set(key, under);
  void animation.finished.then(() => { for (const [key, each] of moves) if (each === under) moves.delete(key); }, () => {});
};
/** The id of the clock a list's scroll is carried back by (`carryBack`), which draws nothing. */
const CARRY_ID = "list-carry";
/** A list's scroll on its way back: where to, and on what clock. */
type Going = { to: number; started: Animation["startTime"]; timing: KeyframeAnimationOptions };

/**
 * An open disclosure that follows the height of what it holds (`DisclosureBody` with `swap`) is the one owner of a
 * shrink of a list in it: it keeps the height, gives the scroller back the `taken` px layout has taken off it, and
 * closes up, all on one clock. False: it does not this time, and the list sees to its own scroll.
 */
export const shrinkOwners = new WeakMap<Element, (taken: number) => boolean>();
/**
 * A list grown shorter than its scroller can stand at, where layout has just clamped it `lost` px for that: the list is
 * kept that much taller, so the scroller stands where the list was seen, and the scroll goes back on the clock of its
 * rows' move (`timing`, or that of `on`, one already heading there), the height let go when it ends. `wrote` is told each
 * position the scroller is put at. `end` lets the height go at once and says where the scroll was on its way to.
 */
const carryBack = (root: HTMLElement, lost: number, timing: KeyframeAnimationOptions, on: Going | null,
  wrote: (top: number) => void): { end: () => Going | null } => {
  const host = scrollHostOf(root);
  const scroller = host instanceof HTMLElement ? host : root.ownerDocument.scrollingElement ?? root.ownerDocument.documentElement;
  const saved = root.style.minHeight;
  root.style.minHeight = `${root.offsetHeight + Math.ceil(lost)}px`;
  const moveTo = (top: number) => { scroller.scrollTop = top; wrote(scroller.scrollTop); };
  const to = scroller.scrollTop;
  moveTo(to + lost);
  const pace = on?.timing ?? timing;
  const clock = root.animate([{}, {}], { ...pace, id: CARRY_ID });
  if (on && on.started !== null) clock.startTime = on.started;
  let kept = true;
  const letGo = () => { if (kept) root.style.minHeight = saved; kept = false; };
  carryScroll(clock, scroller, {
    shrink: lost,
    progress: () => clock.playState === "finished" ? 1 : clock.effect?.getComputedTiming().progress ?? 0,
    left: shorter => scrollLost(scroller, shorter),
    moveTo,
    live: () => kept,
  });
  void clock.finished.then(letGo, () => {});
  return { end: () => {
    if (!kept) return null;
    const going = { to, started: clock.startTime, timing: pace };
    letGo();
    clock.cancel();
    return going;
  } };
};

/**
 * How a change in a list goes with the motion of what the list stands in. A surface still moving (the reader coming in or
 * turning to another task, a sheet rising) is waited for (`wait`), so the one is seen after the other and never both at
 * once. A disclosure made or made again in this frame and carrying the list (a section above unfolding as a row leaves
 * the list for it) is the other half of this change, so the list goes with it (`carried`): on its clock (`started`, null
 * while it has none yet) and curve, so what the two move against each other stands still. One made in an earlier frame
 * only takes the list's box along: the rows move inside it at their own pace, neither waiting nor joining. A disclosure
 * the list stands inside only clips it and moves nothing: it is not waited for. A carrying glide is found only once it
 * is made: a section above the list starts its fold in a layout effect that runs before the list's.
 */
const surroundingMotion = (root: HTMLElement) => {
  const frame = frameNow();
  let wait = 0;
  let carried: { started: Animation["startTime"]; timing: KeyframeAnimationOptions } | null = null;
  for (let at: HTMLElement | null = root; at; at = at.parentElement) for (const animation of at.getAnimations?.() ?? []) {
    if (animation.id === FOLD_CLIP_ID || animation.id === FOLD_HELD_ID || animation.id === CARRY_ID) continue;
    const made = flowGlides.get(animation)?.made;
    if (made === frame) {
      const { duration, easing } = animation.effect!.getTiming();
      carried ??= { started: animation.startTime, timing: { duration: duration as number, easing } };
    } else if (made === undefined && at !== root && animation.playState === "running") {
      const { endTime, localTime } = animation.effect?.getComputedTiming() ?? {};
      if (Number.isFinite(Number(endTime))) wait = Math.max(wait, Number(endTime) - Number(localTime ?? 0));
    }
  }
  return { wait, carried: wait ? null : carried };
};
/**
 * The disclosure's move still waiting for its clock that what a list draws is to run with. A disclosure in the list,
 * one the list stands in (a card folding as rows leave it) or one carrying it runs on through a redraw, while a move the
 * redraw makes anew would otherwise start a frame apart from it. Other glides inside the list (a row's words changing
 * its height) are none of these.
 */
const disclosureLeader = (root: HTMLElement) => {
  let leader = root.getAnimations?.({ subtree: true }).find(each => each.id === FOLD_CLIP_ID && each.startTime === null);
  for (let at = root.parentElement; at && !leader; at = at.parentElement)
    leader = at.getAnimations?.().find(each => (each.id === FOLD_CLIP_ID || flowGlides.has(each)) && each.startTime === null);
  return leader;
};
/** The time and curve of the longest disclosure fold in `root` still waiting for its clock. */
const longestFold = (root: HTMLElement) => {
  let pace: { duration: number; easing: string | undefined } | undefined;
  for (const each of root.getAnimations?.({ subtree: true }) ?? []) {
    if (each.id !== FOLD_CLIP_ID || each.startTime !== null) continue;
    const { duration, easing } = each.effect!.getTiming();
    if (!pace || Number(duration) > pace.duration) pace = { duration: Number(duration), easing };
  }
  return pace;
};
/** Puts what was drawn before its clock was known on its leader's (`disclosureLeader`), once that has one. */
const followDisclosure = (leader: Animation | undefined, animations: readonly Animation[]) => {
  const followers = animations.filter(each => each.startTime === null);
  // One ended meanwhile stays ended: a clock given to it would set it going again.
  void leader?.ready.then(() => { for (const each of followers) if (each.playState !== "idle") each.startTime = leader.startTime; }, () => {});
};
/**
 * What a change set going inside the items it moves (a report folding as a newer one opens above it) ends at once: the
 * list's move is that change's one motion. Only what this change set going ends: a transition not yet started (it
 * starts with the frame this change is drawn in). One already under way (a row the reader pressed open or closed) goes
 * on to its end, and the items under it move with it as it does. A heading leaving with the phone's header (chrome-bound)
 * goes with the reading and none of the change: ended here, it would be there before its header. It says whether
 * anything ended, so the list is measured again.
 */
const endInside = (items: HTMLElement[]) => {
  let ended = false;
  for (const item of items) for (const animation of item.getAnimations?.({ subtree: true }) ?? [])
    if ("transitionProperty" in animation && animation.transitionProperty !== "--chrome-away" && (animation.pending || animation.startTime === null)) { animation.finish(); ended = true; }
  return ended;
};

/** The nearest disclosure an element stands in, inside `scope` (the item it stands in, or else the list). */
const disclosureAround = (scope: HTMLElement, at: HTMLElement) => {
  const body = at.parentElement?.closest<HTMLElement>("[data-disclosure-body]") ?? null;
  return body && scope.contains(body) ? body : null;
};
const isFolding = (body: HTMLElement) => !!body.querySelector(":scope > [data-disclosure-clip]")?.getAnimations?.()
  .some(each => each.id === FOLD_CLIP_ID);
/**
 * Whether an item drawn from `top` (on the screen) would be wholly outside the disclosure it stands in, which cuts away
 * what is outside it: an item coming from there cannot be seen on the way. One that does not clip (`unclipped`) shows it.
 */
const cutAway = (scope: HTMLElement, item: HTMLElement, top: number, height: number) => {
  const body = disclosureAround(scope, item);
  if (!body || body.hasAttribute("data-disclosure-unclipped")) return false;
  const box = body.getBoundingClientRect();
  return top + height <= box.top + 1 || top >= box.bottom - 1;
};

/** Set on a disclosure while rows of a list glide up into it from past its foot: it does not clip them meanwhile. */
const CLOSING_UP = "data-rows-closing-up";
/**
 * The disclosures in the list that would cut items on their way: each item's foot starts (`foot`, on the screen) past
 * where the disclosure now ends, as the last rows of one that got shorter do. One folding clips by its fold.
 */
const cutShort = (root: HTMLElement, starts: readonly (readonly [item: HTMLElement, foot: number])[]) => {
  const feet = new Map<HTMLElement, number>(), cut = new Map<HTMLElement, HTMLElement[]>();
  for (const [item, foot] of starts) {
    const scope = holdersOf(root, item)[0] ?? root;
    for (let body = disclosureAround(scope, item); body; body = disclosureAround(scope, body)) {
      let end = feet.get(body);
      if (end === undefined) feet.set(body, end = isFolding(body) ? Infinity : body.getBoundingClientRect().bottom);
      if (foot > end + 1) cut.set(body, [...cut.get(body) ?? [], item]);
    }
  }
  return cut;
};

/**
 * The id of a reveal: an item's foot drawn where it stood as the item under it moves, from there to where it now stands.
 * Grown, its new part shows from its foot down as the item under it makes room; shrunk, its ground (below) is drawn on
 * past its foot until the item under it has closed up. Neither moves a height, so nothing is laid out again on the way.
 * A clip is drawn on the main thread, not by the compositor: a frame the main thread is late with shows the glides (on
 * the compositor) ahead of the foot, and the room they made drawn empty for that frame. Opening the clip a frame early
 * instead draws the new rows over the old ones' words. A shrunk ground's foot moves as the glides do (a transform).
 */
const REVEAL = "list-reveal";
/**
 * What an item's height is drawn in: the ground it stands on (`data-motion-ground`, a box with a background of its own
 * inside the item's room), or the item itself. A ground's foot is what is seen moving, so it is that foot which keeps
 * its distance from the item under it, rather than the item's room under the ground (which would let the ground's new
 * part show at once over that room, and its old foot go at once when it shrinks). A ground draws nothing past its sides.
 */
const groundOf = (item: HTMLElement) => item.querySelector<HTMLElement>(":scope > [data-motion-ground]");
/** What a box says apart from the surfaces in it (`data-fold-surface`, a box with a ground of its own): all of it where
 * there is none. */
const wordsOf = (box: Element): Element[] => box.querySelector("[data-fold-surface]")
  ? [...box.children].flatMap(child => child.matches("[data-fold-surface]") ? [...child.children].flatMap(wordsOf) : wordsOf(child))
  : [box];
/** How far an item's drawn foot stands above where it is (its clip `inset(top sides foot …)`), or below it (a ground drawn on past it, `footUnder`), now. */
const footOff = (box: HTMLElement) => {
  const style = getComputedStyle(box);
  if (box.dataset.motionFoot) return -(Number(box.dataset.motionFoot) + (Number(/matrix\(([^)]*)\)/.exec(style.transform)?.[1]?.split(",")[5]) || 0));
  const inset = /inset\(([^)]*)\)/.exec(style.clipPath)?.[1]?.split(" round")[0]?.trim().split(/\s+/);
  return inset ? Number.parseFloat(inset[inset.length >= 3 ? 2 : 0]!) || 0 : 0;
};
/**
 * How far past an item's top and sides its reveal still draws it: what a row draws past its edges (a rail above it, a
 * ring, a shadow; History's rows clip at 1rem). The clip is drawn as large as it reaches on every frame: reaching a
 * screen past the item, twelve rows arriving at once missed 16 frames instead of 3 at 4× CPU.
 */
const REVEAL_ROOM = 24;
/**
 * A reveal's frames, or none when the foot is drawn where it stands. Over a move's progress p (the glides' step and
 * curve), the item under it is drawn `closing * (1 - p)` further from where it stands than the item is, and `gap` is how
 * far apart the two stand once still (items arriving between them). The foot is drawn as far off where it stands, the
 * same way, less that gap and at most by what the item `changed` (grew, or shrank when negative), so a grown one's new
 * part shows only past what arrived under it. A shrunk one with anything arrived under it is drawn where it stands at
 * once: what arrived shows there at once, so there is no room for its old foot. `draw` makes the frame for a foot
 * drawn that far off.
 */
function revealFrames(closing: number, gap: number, changed: number, draw: (off: number) => Keyframe): Keyframe[] | null {
  if (changed < 0 && gap >= 1) return null;
  const way = Math.sign(changed) * closing, most = Math.abs(changed);
  const off = (p: number) => Math.min(most, Math.max(0, way * (1 - p) - gap));
  if (off(0) < 1) return null;
  // Where the foot stops being off by all it changed and where it reaches none, between which it closes evenly.
  const turns = way > 0 ? [1 - (gap + most) / way, 1 - gap / way] : [];
  const offsets = [...new Set([0, ...turns.filter(at => at > 0 && at < 1), 1])].sort((a, b) => a - b);
  return offsets.map(offset => ({ offset, ...draw(off(offset)) }));
}
/** Whether `box` draws nothing past itself (paint containment, as History's rows in or near sight have). */
const clipsItself = (box: HTMLElement) => /paint|content|strict/.test(getComputedStyle(box).contain);
/**
 * A box that clips itself shows its new part by moving: itself up (`way` -1) and what it holds back down (1), so its foot
 * is cut on the compositor with what it holds standing still, as a disclosure's fold does. A `clip-path` edge is drawn
 * by the main thread and trails the rows gliding under it, leaving a blank band over a tall arrival.
 */
const liftDrawn = (way: 1 | -1) => (off: number): Keyframe => ({ translate: `0px ${way * off}px` });
/**
 * A lifted box's own cut, standing still on it: at its foot, and past its top and sides what a reveal reaches. A row's
 * containment alone would not do, as it is taken off while a read position is put back (`data-placing`).
 */
const LIFT_CUT = `inset(-${REVEAL_ROOM}px -${REVEAL_ROOM}px 0px)`;
/** How far a lifted box's foot is drawn above where it stands, now. */
const liftOff = (box: HTMLElement) => -(Number.parseFloat(getComputedStyle(box).translate.split(" ")[1] ?? "") || 0);
/**
 * How a foot drawn `off` from where it stands is drawn, in a box that is not lifted. Grown, the new part under it is clipped: an item's past where
 * it reaches (REVEAL_ROOM), a ground's at its sides, its corners rounded as its own are. Shrunk, a ground is drawn on
 * past its foot by a block of its colour under it (`footUnder`), moved that much lower.
 */
function footDrawn(box: HTMLElement, ground: boolean, changed: number): (off: number) => Keyframe {
  if (changed < 0) return off => ({ transform: `translateY(${off + changed}px)` });
  if (!ground) return off => ({ clipPath: `inset(-${REVEAL_ROOM}px -${REVEAL_ROOM}px ${off}px -${REVEAL_ROOM}px)` });
  const style = getComputedStyle(box), corners = `${style.borderBottomRightRadius} ${style.borderBottomLeftRadius}`;
  return off => ({ clipPath: `inset(-${REVEAL_ROOM}px 0px ${off}px 0px round 0px 0px ${corners})` });
}
/**
 * A ground drawn on past its foot as it shrinks: a block of its colour, under it and behind it in the item, reaching
 * `by` px past its foot, its foot's corners rounded as the ground's are. It moves up behind the ground (a transform,
 * as the items under it do) inside a still room cut to the ground and the `by` px under it, so however far the ground
 * shrank it never shows above the ground. Both are taken away when its move ends or is taken over. Returns the block
 * that moves; none in an item it cannot stand in (one not positioned).
 */
function footUnder(item: HTMLElement, ground: HTMLElement, by: number) {
  if (getComputedStyle(item).position === "static") return null;
  const style = getComputedStyle(ground), at = ground.getBoundingClientRect(), from = item.getBoundingClientRect();
  // It starts inside the ground's rounded foot, so no corner of the ground shows a notch over it.
  const round = Math.max(Number.parseFloat(style.borderBottomLeftRadius) || 0, Number.parseFloat(style.borderBottomRightRadius) || 0);
  const room = document.createElement("div"), foot = document.createElement("div");
  room.setAttribute("aria-hidden", "true");
  room.dataset.motionFootRoom = "";
  Object.assign(room.style, { position: "absolute", left: `${at.left - from.left}px`, top: `${at.top - from.top}px`, width: `${at.width}px`,
    height: `${at.height + by}px`, overflow: "clip", borderRadius: `${style.borderTopLeftRadius} ${style.borderTopRightRadius} ${style.borderBottomRightRadius} ${style.borderBottomLeftRadius}`, pointerEvents: "none" });
  foot.dataset.motionFoot = String(by);
  Object.assign(foot.style, { position: "absolute", left: "0px", right: "0px", top: `${at.height - round}px`, height: `${by + round}px`,
    background: style.backgroundColor, borderRadius: `0 0 ${style.borderBottomRightRadius} ${style.borderBottomLeftRadius}` });
  room.append(foot);
  item.insertBefore(room, ground);
  return foot;
}
const CONTENT_SIZE = "list-content-size";
export const FOLD_CLIP_ID = "fold-clip", FOLD_HELD_ID = "fold-held";
const contentStarts = new WeakMap<Element, number>();
const ownHeightSettledListeners = new Set<(box: Element) => void>();

function noteOwnHeightSettled(box: Element): void {
  for (const listener of ownHeightSettledListeners) listener(box);
}

/** Registers or clears a box's pre-motion height so `useListMotion` treats its compositor fold as self-owned height change. */
export function trackOwnHeight(box: Element, from: number | null): void {
  if (from === null) {
    if (contentStarts.delete(box)) noteOwnHeightSettled(box);
  } else {
    contentStarts.set(box, from);
  }
}

const letGoListeners = new Set<(tops: ReadonlyMap<HTMLElement, number>) => void>();
/** Items a hand has let go of (`tops`: where each was drawn on the screen): their list takes them from there to their places. */
export function letGo(tops: ReadonlyMap<HTMLElement, number>): void {
  for (const listener of letGoListeners) listener(tops);
}

type ActiveContentGroup = {
  parent: HTMLElement;
  /** The rooms held at the height they had until the move ends. */
  held: readonly HTMLElement[];
  animation: Animation;
  stop: (keepEdge?: boolean) => void;
};
const activeContentGroups = new WeakMap<HTMLElement, ActiveContentGroup>();
const activeContentGroupSet = new Set<ActiveContentGroup>();

/** The boxes whose height moves by itself inside `at` now (CSS/WAAPI height moves, compositor folds, `glideFramedBox`, or held content shrinks). */
const heightMoving = (at: Element) => {
  const moving = new Set<Element>();
  for (const each of at.getAnimations?.({ subtree: true }) ?? []) {
    const box = (each.effect as KeyframeEffect | null)?.target;
    if (!box) continue;
    if (each.id === FOLD_CLIP_ID && each.playState === "running") {
      if (box.parentElement && at.contains(box.parentElement)) moving.add(box.parentElement);
      continue;
    }
    if (each.playState === "running" && animatesHeight(each)) moving.add(box);
  }
  for (const entry of activeFramedBoxSet) {
    if (entry.animation.playState === "running" && at.contains(entry.shell)) moving.add(entry.shell);
  }
  for (const group of activeContentGroupSet) {
    if (group.animation.playState === "running") for (const room of group.held) if (at.contains(room)) moving.add(room);
  }
  return moving;
};

/** The height a box's move of its height started from, in px, if it is moving so. */
const movedFrom = (box: Element) => {
  if (contentStarts.has(box)) return contentStarts.get(box);
  if (box instanceof HTMLElement) {
    const framed = activeFramedBoxes.get(box);
    if (framed && framed.animation.playState === "running") return framed.from;
  }
  for (const move of box.getAnimations()) {
    if (move.playState !== "running" || !animatesHeight(move)) continue;
    const from = (move.effect as KeyframeEffect | null)?.getKeyframes?.()[0]?.height;
    if (typeof from === "string" && from.endsWith("px")) return Number.parseFloat(from);
  }
  return undefined;
};

const movingHeights = (scope: Element) => new Map([...heightMoving(scope)].map(box => [box, box.getBoundingClientRect().height]));

/** A box moving inside another is counted in that one. Include both moves that began and moves that ended. */
function ownHeightChange(at: Element, before: Map<Element, number>, after = movingHeights(at)) {
  const inside = new Set([...after.keys(), ...[...before.keys()].filter(box => at.contains(box))]);
  let own = 0;
  for (const box of inside) if (![...inside].some(other => other !== box && other.contains(box)) && box.isConnected) {
    const now = after.get(box) ?? box.getBoundingClientRect().height;
    own += now - (before.get(box) ?? movedFrom(box) ?? now);
  }
  return own;
}

type ContentSpot = { height: number; width: number; moving: Map<Element, number> };
const contentSpot = (body: Element): ContentSpot => {
  const { height, width } = body.getBoundingClientRect();
  return { height, width, moving: movingHeights(body) };
};

type ContentDelta = { room: HTMLElement; body: HTMLElement; change: number; after: ContentSpot };

/**
 * Animates abrupt height changes in `[data-motion-content]` rooms sharing a parent (e.g. `WorkingSection` inside a
 * `WorkingCard`) using the same compositor-only sibling FLIP (`flipTranslateY`), bottom-edge clip (`clipBottom`) and
 * surface edge (`glideSurfaceEdge`) primitives — zero `marginBottom` or per-frame layout.
 *
 * A room that grew is laid out at once; `useListMotion` moves what stands around the parent on the same `base`/`move`
 * clock. A room that shrank is held at the height it had until the move ends, so `overflow-clip` never crops what is
 * still moving inside it, whatever else changes in the same commit: what stands after it, the enclosing surface's edge
 * and the outer rows (`glideFlowAround`, by `translate`, under a list's own glides) glide up by the height held, then
 * everything is released together.
 */
function moveContentGroup(parent: HTMLElement, entries: readonly ContentDelta[]): { started: boolean; restored: number } {
  if (reducedMotion() || !entries.length) return { started: false, restored: 0 };
  const netChange = entries.reduce((sum, entry) => sum + entry.change, 0);
  const growsSurface = netChange > 0.5 && parent.hasAttribute("data-fold-surface") && canAnimate(parent);
  activeContentGroups.get(parent)?.stop(growsSurface);

  const { duration: dur, easing: ease } = listPace();
  const shrinking = entries.filter(entry => entry.change < -0.5);
  const shrink = shrinking.reduce((sum, entry) => sum - entry.change, 0);
  const growth = entries.reduce((sum, entry) => sum + Math.max(0, entry.change), 0);
  const fill: FillMode = shrink > 0 ? "forwards" : "none";
  const timing: KeyframeAnimationOptions = { id: CONTENT_SIZE, duration: dur, easing: ease, fill };

  const held = shrinking.map(entry => ({ room: entry.room, saved: entry.room.style.height, height: entry.after.height - entry.change }));
  for (const each of held) each.room.style.height = `${each.height}px`;
  const release = () => { for (const each of held) each.room.style.height = each.saved; };

  const animations: Animation[] = [];
  for (const entry of entries) {
    // What stands after a room comes from where it stood: up to a grown one's foot, or up onto a held one's.
    const fromY = -Math.max(0, entry.change), toY = Math.min(0, entry.change);
    if (Math.abs(fromY) >= 0.5 || Math.abs(toY) >= 0.5) {
      let next = entry.room.nextElementSibling;
      while (next) {
        if (next instanceof HTMLElement && isFlowSibling(next) && canAnimate(next)) {
          animations.push(flipTranslateY(next, fromY, { ...timing, composite: "add" }, { to: toY }));
        }
        next = next.nextElementSibling;
      }
    }
    if (entry.change > 0.5 && canAnimate(entry.room)) {
      animations.push(clipBottom(entry.room, entry.change, 0, timing));
    }
  }

  // The surface's own edge moves with its rows: from where it stood to where it will once the held rooms are released.
  const edge = parent.hasAttribute("data-fold-surface") && canAnimate(parent) && (growsSurface || shrink > 0)
    ? glideSurfaceEdge(parent, -growth, -shrink, timing)
    : null;
  if (edge) animations.push(...edge.animations);

  if (shrink > 0) {
    animations.push(...glideFlowAround(parent, { from: 0, to: -shrink }, {
      duration: dur,
      easing: ease,
      fill,
      siblingId: CONTENT_SIZE,
      surfaceId: CONTENT_SIZE,
      besideTransform: true,
    }).animations);
  }

  if (!animations.length) {
    release();
    return { started: false, restored: 0 };
  }

  syncStartTimes(animations);
  const primary = animations[0]!;
  let stopped = false;
  const group: ActiveContentGroup = {
    parent,
    held: held.map(each => each.room),
    animation: primary,
    stop(keepEdge = false) {
      if (stopped) return;
      stopped = true;
      if (activeContentGroups.get(parent) === group) activeContentGroups.delete(parent);
      activeContentGroupSet.delete(group);
      // A group taken over by one that grows the surface leaves the edge drawn where it is, for that one to start from.
      for (const anim of animations) {
        if (!(keepEdge && edge?.animations.includes(anim))) anim.cancel();
      }
      if (!keepEdge) edge?.stop();
      release();
      for (const each of held) noteOwnHeightSettled(each.room);
    },
  };
  activeContentGroups.set(parent, group);
  activeContentGroupSet.add(group);
  void primary.finished.then(() => group.stop(), () => group.stop());
  return { started: true, restored: shrink };
}

/** Where a moving item is drawn off its place by now (`by`); a move that goes on runs as it was (`on`), from where it first started. */
type Start = { by: number; on: UnderWay | null };
/**
 * Where each of a list's arriving items starts, added to `starts` (the glides'): as the item before it in what it stands
 * in does (in order, so items arriving together come in as one), on its clock when its move goes on, so it neither
 * covers that one nor moves against it; with nothing moving before it, `rise` above.
 */
export function arrivalStarts<Item extends { contains(other: Item): boolean }>(items: readonly Item[],
  arriving: readonly Item[], starts: Map<Item, Start>, rise: number) {
  for (const item of arriving) {
    const above = items.slice(0, items.indexOf(item)).reverse(), holder = above.findIndex(each => each.contains(item));
    const beside = holder < 0 ? above : above.slice(0, holder), before = beside.find(each => !beside.some(other => other !== each && other.contains(each)));
    starts.set(item, (before && starts.get(before)) ?? { by: -rise, on: null });
  }
  return starts;
}

/**
 * The item a column keeps where it stands on the screen, by how much it has still to move the list to keep it (`shift`)
 * and where the column is to stand for that (`scrollTop`, for an item held inside one of the list's).
 * `key` names the row it was held as, where that row has since been taken into another (a reply taking in the request
 * it passed on): the item taking it in stands where that row stood.
 */
export type Held = { row: Element; shift: number; key?: string; scrollTop?: number };
/** A column that holds nothing for this change and has just been put `scrolled` px further on to show it: the items are
 * drawn from where they were seen before that. */
export type Put = { scrolled: number };
/** Where an item stands, from the list's top and left side, and its size; stuck when it is held to the top (sticky);
 * `within` names the items it stands in, nearest first; `begun` is how far a fold not yet seen (`flowsIn`) draws it
 * from there. */
type Spot = { begun: number; top: number; height: number; stuck: boolean; own: boolean; item: HTMLElement; left: number; width: number; within: readonly string[] };
/** Where an item is drawn as the frame's change is made, before the list moves it. */
const seenAt = ({ top, begun }: Spot) => top + begun;
/**
 * A picture of a card or a card's row that has gone moves its foot with what stands under it: it folds up by as much as
 * that closes up (`closes`, not at all where that stays or is pushed down), on the same step and curve, so its edge and
 * what is under it move as one and no empty place opens between them. It fades over the whole of that move. With
 * something coming into its place (`crossed`), it has faded by half of it instead, so the two words are not read over
 * each other. What stands out of its sides or top (a mark on the rail) stays drawn until the fold reaches it. An item
 * already drawn over its place counts as coming into it: the card gives way to what was moving through it when it left.
 */
function foldAway(picture: HTMLElement, closes: number, timing: KeyframeAnimationOptions, crossed = false) {
  // Folded by lifting it under a clip that stands still on it: what comes up under it moves on the compositor, and so
  // must its foot (`liftDrawn`).
  picture.style.clipPath = LIFT_CUT;
  // Added to a translation of its own only: an added one is drawn off the compositor, behind the foot it is to hold against.
  for (const [box, way] of [[picture, -1], ...[...picture.children].map(child => [child, 1] as const)] as const)
    box.animate([liftDrawn(way)(0), liftDrawn(way)(closes)],
      { ...timing, fill: "both", composite: way > 0 && moversOf(box as HTMLElement).translate ? "add" : "replace" });
  return picture.animate([{ opacity: 1 }, { opacity: 0 }], crossed
    ? { ...half(timing), easing: "linear", fill: "forwards" }
    : { ...timing, easing: easing("in"), fill: "both" });
}
/** Marks a list's box of pictures: nothing in it is an item, or a change to the list. */
const GONE = "data-motion-gone";
const isGone = (node: Node) => node instanceof Element && node.hasAttribute(GONE);
/** The same step in half its time. */
const half = (timing: KeyframeAnimationOptions): KeyframeAnimationOptions => ({ ...timing, duration: Number(timing.duration) / 2 });
/**
 * The items that have gone from the list, each drawn where it stood and going as the items under it close up, so they
 * do not glide up through an empty place: a card (an item on a ground) folds by what closes up (`foldAway`, on `move`)
 * and fades, a row fades.
 * Each is a picture only: no key, no pointer, unseen by assistive technology. The pictures stand in what the item stood
 * in (`holds`: the positioned item around it, or else the list) and are placed from its top left corner, so whatever
 * moves that (a scroll, a section above unfolding, a card's own move) takes them along. They stand in a box of no size
 * whose overflow is only drawn (`contain: layout`): one reaching past the list's foot lengthens no scroll.
 */
function fadeOut(gone: Map<HTMLElement, Spot>, holds: (spot: Spot) => { place: HTMLElement; top: number; left: number },
    timing: KeyframeAnimationOptions, move: KeyframeAnimationOptions, crossed: boolean, closes: (spot: Spot) => number) {
  const boxes = new Map<HTMLElement, HTMLElement>();
  const boxIn = (place: HTMLElement) => {
    const made = boxes.get(place);
    if (made) return made;
    const layer = document.createElement("div");
    layer.setAttribute(GONE, "");
    layer.setAttribute("aria-hidden", "true");
    Object.assign(layer.style, { position: "absolute", top: "0px", left: "0px", width: "0px", height: "0px", contain: "layout" });
    // An empty element before the pictures: none of them is taken for the first of its kind (`first:` drops a row's line).
    layer.append(document.createElement("i"));
    place.append(layer);
    boxes.set(place, layer);
    return layer;
  };
  for (const [item, spot] of gone) {
    const { place, top, left } = holds(spot), layer = boxIn(place);
    for (const each of [item, ...item.querySelectorAll("[data-motion-key]")]) each.removeAttribute("data-motion-key");
    item.inert = true;
    item.setAttribute("aria-hidden", "true");
    Object.assign(item.style, { position: "absolute", top: `${top}px`, left: `${left}px`, width: `${spot.width}px`,
      height: `${spot.height}px`, margin: "0", pointerEvents: "none", transform: "none" });
    layer.append(item);
    // A row is gone in the first half of the move, so its words and those coming into its place are seldom drawn over
    // each other; a card's foot is cut where they come, so it is seen folding all the way.
    const card = groundOf(item);
    const going = card ? foldAway(item, closes(spot), move, crossed)
      : item.animate([{ opacity: 1 }, { opacity: 0 }], { ...half(timing), fill: "forwards" });
    // A card stays until it has folded, not only faded.
    const done = card ? Promise.all(item.getAnimations().map(each => each.finished)) : going.finished;
    const leave = () => {
      item.remove();
      if (layer.childElementCount < 2) layer.remove();
    };
    done.then(leave, leave);
  }
}
/** A picture of an item that stays in the list, to be drawn where it was: a copy, without the ids the item keeps. */
export function pictureOf(item: HTMLElement): HTMLElement {
  const copy = item.cloneNode(true) as HTMLElement;
  for (const each of [copy, ...copy.querySelectorAll("[id]")]) each.removeAttribute("id");
  // A ground's foot drawn on past it is no part of the item (its move does not come with the copy).
  for (const each of copy.querySelectorAll(":scope > [data-motion-foot-room]")) each.remove();
  return copy;
}
/** A list as one frame showed it: which items it held, where they stood and at what width, how tall the list stood,
 * how far each item was drawn off its place, the moves under way, how much of each item's foot was hidden and the reveals
 * running. */
/** `column`: where a column keeping what is read stood then (`ColumnSeen`). */
type Painted = { frame: number; column: ColumnSeen; known: Map<string, HTMLElement>; was: Map<string, Spot> | null; width: number; tall: number; offsets: Map<string, number>; underWay: Map<string, UnderWay>;
  hidden: Map<string, number>; revealing: Map<string, Reveal & { started: Animation["startTime"] }>; put?: number };
/** An item still showing its new part: the key of the item under it, and the box's frames, as it runs. */
type Reveal = { item: HTMLElement; box: HTMLElement; /** How far a ground shrunk (its foot, `footUnder`), or 0. */ shrunk: number; under: string; frames: Keyframe[]; timing: KeyframeAnimationOptions; animation: Animation;
  /** A lifted box's way back for what it holds (`liftDrawn`): its frames, and each child's run of them, with the box's cut. */
  inner: { frames: Keyframe[]; animations: Animation[] } | null };
const revealAnimations = ({ animation, inner }: Reveal) => [animation, ...inner?.animations ?? []];
/** Quiet window after passive resize or settling mutations before re-measuring spots once. */
const RESIZE_SETTLE_MS = 120;
/** Reads an observed box's border height and width without forcing synchronous layout. */
const entrySize = (entry: ResizeObserverEntry): { height: number; width: number } | null => {
  const box = Array.isArray(entry.borderBoxSize) ? entry.borderBoxSize[0] : entry.borderBoxSize;
  if (box && typeof box.blockSize === "number" && typeof box.inlineSize === "number")
    return { height: box.blockSize, width: box.inlineSize };
  if (entry.contentRect && typeof entry.contentRect.height === "number" && typeof entry.contentRect.width === "number")
    return { height: entry.contentRect.height, width: entry.contentRect.width };
  return null;
};

/** As the list was measured: all its column had then been scrolled to keep what is read, and where the list started in it. */
type ColumnSeen = { kept: number; start: number };
const startIn = (column: HTMLElement, base: number) => base - column.getBoundingClientRect().top - column.clientTop + column.scrollTop;

/**
 * What a column scrolled by `by` to keep what is read shows of `was`: in view, every item where it was seen. Above the
 * view (`view` px down the list) nothing is seen to change, so an item there stands as it now does, and one reaching
 * down into view from there does so with the foot it was seen with.
 */
function seenAfterScroll(was: ReadonlyMap<string, Spot>, now: ReadonlyMap<string, Spot>, by: number, view: number) {
  return new Map([...was].map(([key, spot]) => {
    const to = now.get(key), top = spot.top + by;
    if (!to || to.top >= view) return [key, { ...spot, top }];
    return [key, { ...spot, top: to.top, height: to.top + to.height <= view ? to.height : top + spot.height - to.top }];
  }));
}

/** A list's change, as its `news` reads it: whether the list has settled, and the items that were there before it. */
type ListChange = { settled: boolean; stayed: HTMLElement[] };

/**
 * News in a list read newest first: what came in above a row that was there (`data-motion-row`). What an older page adds
 * under every row, what fills an empty list, and one row folding into another are not. What moves with the rows but is
 * none of them (a day's heading, the button that reads older ones) does not count as a row that was there.
 */
export function newsAbove(item: Element, { stayed }: { stayed: readonly Element[] }): boolean {
  // The items that stayed are in document order, so the last row among them bounds the new ones.
  const last = stayed.filter(other => other.hasAttribute("data-motion-row")).at(-1);
  return !!last && !!(item.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/**
 * A list whose items change places (a task moving to another group, a report arriving above the others): each item
 * marked `data-motion-key` inside `box` glides from where it was to where it now is, and an item that was not there
 * fades in as it comes in with the item before it, from where that one is drawn off by (a row coming up from under the
 * list's foot as the rows above close up), so it neither covers that one nor moves against it; with nothing moving
 * before it, it settles from a little above into where it lands. A later change takes over a move where it is drawn when
 * it changes where that item lands; a move to the same place goes on as it was, and what arrives after it comes in on its
 * clock, so one move is seen when another change comes while it goes. Every change starts from what the last painted
 * frame showed: changes drawn before a frame is painted all start from the frame before, so none starts from places no
 * frame showed. A move starts from rest and settles long (ease-move); a fade runs on ease-out, to its end. An item that is
 * taller than it was drawn (one arriving grew from nothing) shows its new part as the first item under it that was
 * there moves, on the glides' step and curve, its foot keeping the distance it stood from that item, so no new words are
 * drawn over old ones however many items arrive or grow at once. An item standing on a ground of its own
 * (`data-motion-ground`) moves that ground's foot so: grown or shrunk, the ground's edge and the item under it move as
 * one. Items that trade places on their way (a row going to another group, past others) are each drawn on a ground while
 * they go, the one going further on top, so neither's words show through the other's. A change is each change of `deps`, and each change
 * drawn into the list that adds or takes away an item or redraws one at another height than a box inside it moved it
 * by itself (a row appearing at its top, a row's words growing): either is measured and moves alike. A height moving
 * by itself (a disclosure opening) or the window resizing is taken quietly, as no move. Only a list that asks for it
 * (`watchesDrawing`) watches what is drawn into it: one whose items change without its `deps` saying so (parts that
 * read and draw their own facts, a row above the others appearing, words growing). Structural containers are watched
 * for item additions/removals (`childList`) and visible-window items share the list's `ResizeObserver` for height
 * growth, so offscreen rows are never measured and text changes do not force synchronous layout.
 * A change made at another width than the list was measured at moves nothing: its words may have wrapped anew.
 * A change is shown moving when it brings news, or once the list has settled; `news` says which arriving items are
 * news (by default any, once settled), and one that is not still appears at once. Nothing moves while the list first
 * fills in, or for items out of sight. Under reduced motion a change shows at once: what stayed does not glide and what
 * went does not fade where it stood, so an arrival fading in would leave its place drawn empty. However many arrive at
 * once, only what is in sight moves. An item moved a screen or more from where it was seen (pushed out of sight by many
 * arriving above it) is not seen crossing the screen: a picture of it fades where it stood, as one gone does, while what
 * arrives fades in, so the old rows go on being drawn as the new ones come in. While the surface the list stands in is
 * still moving, the change waits for it to end; a disclosure that starts carrying the list with the change is gone
 * along with instead, and one that started before it only takes the list's box along (`surroundingMotion`).
 * An item that goes with something to say (`lights` gives its colour: a task completed) is lit where it stood, as what a
 * message reaches is, and the list closes up only once it has been held for --motion-read.
 * A list read in a column that keeps one of its items where it stands on the screen as the list changes (a reader read
 * below its top) names that item (`holds`) and how far the column has still to move to keep it there: the column moves
 * the list by as much as that item moves in it, so every item moves from where it was seen, around that one, and what
 * arrives comes in as it does at the top.
 * A list in a column that nothing else keeps says so (`keepsReading`): the column is then kept where it is read
 * (`keepReading`), which scrolls it before a change is measured. Items are drawn from where that leaves them seen: what
 * comes in, goes or changes above what is read is not seen moving, and what does so within the view moves what is under
 * it as at the top.
 * A change the column is about to travel for (`travels`) is not seen moving: the travel is its one motion.
 * An item may name several keys, space-separated: one standing for several rows (a group of them) is the item that was
 * there under any of them, so rows joining into a group, or a group taking in another row, move rather than arrive.
 * An item may stand in another (a row in its card): the outer one's move takes it along, and it moves only the rest of
 * its way, over and under the items beside it there; it comes in and goes with the outer one. An item that holds others
 * is marked `data-motion-holder`: their keys need only differ within it, and a list that `watchesDrawing` sees them come,
 * go and trade places in it.
 * An item marked `data-motion-sticky` (a day's heading) is placed by the element around it, and does not
 * move while it is stuck to the top: there it stands still whatever moves under it.
 * Items in an element marked `data-motion-own` are moved by it (`useRowBelt`): they are measured and otherwise left alone,
 * so that once it lets go of them, they move from where they stand.
 * Items a hand drags (`data-dragged`) are left to it, and the list with them, until it lets go (`letGo`).
 * Places are read against `box`, so `box` is what the items stand on and move with as one: when something moves the
 * whole list (a pull drawing its sheet down), `box` is that sheet, not the scroller around it, and the move is no change.
 * `box` is positioned: the pictures of what has gone are placed against it (`fadeOut`).
 * The scroller around it does not anchor (`overflow-anchor: none`): a browser keeping an item in place by scrolling would
 * move every item a second time. A list grown shorter than its scroller can stand at, which the browser would clamp at
 * once, is kept as tall until its items have moved and the scroll goes back with them (`carryBack`); a scroll made by a
 * hand or a script shows at once. The scroll
 * position before a change is read as `deps` change in render, while the painted list is still in place; a change seen
 * only by watching what is drawn (`watchesDrawing`) goes by the last scroll event. A script's scroll in the same commit
 * that lands on the new end, or within a pixel of it, glides as a clamp would.
 */
export function useListMotion(box: RefObject<HTMLElement | null>, deps: DependencyList,
  news: (item: HTMLElement, change: ListChange) => boolean = (_, { settled }) => settled,
  holds: (root: HTMLElement) => Held | Put | null = () => null, { watchesDrawing = false, keepsReading = false, onContentRestored, lights = () => null, travels = () => false }: {
    watchesDrawing?: boolean; keepsReading?: boolean; onContentRestored?: (root: HTMLElement, restored: number) => void;
    lights?: (key: string) => string | null; travels?: () => boolean;
  } = {}) {
  const spots = useRef<Map<string, Spot> | null>(null);
  // Item identity tracked from DOM attributes alone (zero layout reads), separate from visible-window geometry (`spots`).
  const knownKeys = useRef<Map<string, HTMLElement>>(new Map());
  const width = useRef(0);
  // The list as its frame shows it, read at the frame's first change: every change until the frame is painted starts
  // from it (React drawing twice, a change that moved nothing in between), never from places no frame showed.
  const painted = useRef<Painted | null>(null);
  const drawnAt = useRef(0);
  // Where the list's scroll container was last seen: at a scroll event, as the list was measured, or as a change to it
  // was rendered. The painted DOM is still in place then, so a script's scroll since that frame is read before the
  // change can clamp it (as useRowsMove reads its rows).
  const seenScroll = useRef(0);
  const committedDeps = useRef<DependencyList | null>(null);
  const was = committedDeps.current;
  if (was && box.current && spots.current && (was.length !== deps.length || deps.some((each, at) => !Object.is(each, was[at]))))
    seenScroll.current = scrollPosition(box.current);
  const decide = useRef(news);
  decide.current = news;
  const held = useRef(holds);
  held.current = holds;
  const contentRestored = useRef(onContentRestored);
  contentRestored.current = onContentRestored;
  const lit = useRef(lights);
  lit.current = lights;
  const travelling = useRef(travels);
  travelling.current = travels;
  // The hold of lit items (`lights`): when the last has been read, the delays of what waits for it, and the scroll
  // position the list was left at.
  const hold = useRef({ until: 0, waits: new Set<number>(), scrolled: 0 }).current;
  const watchesRef = useRef(watchesDrawing);
  watchesRef.current = watchesDrawing;
  const moves = useRef<Moves>(new Map()).current;
  // The disclosures drawing past their foot for the rows gliding into them (`CLOSING_UP`).
  const closingUp = useRef(new Set<HTMLElement>()).current;
  const clipAgain = () => {
    for (const body of closingUp) body.removeAttribute(CLOSING_UP);
    closingUp.clear();
  };
  // The list's height kept while its scroll goes back (`carryBack`).
  const carrying = useRef<ReturnType<typeof carryBack> | null>(null);
  // How tall the list stood when it was last measured or kept.
  const stood = useRef(0);
  // The keeper of the column the list is read in (`keepsReading`), and where that stood when the list was last measured.
  const keeper = useRef<ReadingKeeper | null>(null);
  const columnSeen = useRef<ColumnSeen>({ kept: 0, start: 0 });
  // The items still showing their new part, by each item's first key: their foot is clipped until the item under them passes.
  const reveals = useRef(new Map<string, Reveal>()).current;
  const watcher = useRef<MutationObserver | null>(null);
  // The heights of the boxes whose height moved by itself when the list was last measured: what such a box has moved
  // since is its own motion, not a change drawn into the list.
  const boxes = useRef(new Map<Element, number>());
  // The glides made by the time the places were last read (`flowsIn`).
  const glidesRead = useRef(0);
  const contents = useRef(new WeakMap<Element, ContentSpot>()).current;
  const contentRooms = useRef(new Set<HTMLElement>()).current;
  const observedHeights = useRef(new WeakMap<Element, number>()).current;
  const observedWidths = useRef(new WeakMap<Element, number>()).current;
  const dirty = useRef<{ height: boolean; width: boolean; scroll: boolean; timer: ReturnType<typeof setTimeout> | null; frame: number; waiting: boolean }>({
    height: false, width: false, scroll: false, timer: null, frame: 0, waiting: false,
  }).current;
  const mutationObserver = useRef<{
    root: HTMLElement;
    observer: MutationObserver;
    containers: WeakSet<Element>;
  } | null>(null);
  const resizeObserver = useRef<{
    root: HTMLElement;
    first: Element | null;
    items: Set<HTMLElement>;
    observer: ResizeObserver;
    scrollHost: HTMLElement | Window;
    onScroll: () => void;
    onEnd: (event: TransitionEvent) => void;
    onOwnSettled: (box: Element) => void;
  } | null>(null);

  // Keep the ResizeObserver's item set synced to the exact visible window (`spots`) owned by `useListMotion`.
  const syncObservedItems = (nextSpots: Map<string, Spot> | null) => {
    const ro = resizeObserver.current;
    if (!ro) return;
    const next = new Map<HTMLElement, Spot>();
    if (watchesRef.current && nextSpots) {
      for (const spot of nextSpots.values()) {
        if (!next.has(spot.item)) next.set(spot.item, spot);
      }
    }
    for (const item of ro.items) {
      if (!next.has(item)) {
        if (item !== ro.root && item !== ro.first) ro.observer.unobserve(item);
        ro.items.delete(item);
        observedHeights.delete(item);
        observedWidths.delete(item);
      }
    }
    for (const [item, spot] of next) {
      observedHeights.set(item, spot.height);
      observedWidths.set(item, spot.width);
      if (!ro.items.has(item)) {
        if (item !== ro.root && item !== ro.first) ro.observer.observe(item);
        ro.items.add(item);
      }
    }
  };
  const commitSpots = (nextSpots: Map<string, Spot> | null) => {
    spots.current = nextSpots;
    syncObservedItems(nextSpots);
  };

  const watchContentRoomsIn = (scope: Element) => {
    const mo = mutationObserver.current;
    const rooms = scope.matches("[data-motion-content]")
      ? [scope as HTMLElement]
      : [...scope.querySelectorAll<HTMLElement>("[data-motion-content]")];
    for (const room of rooms) {
      contentRooms.add(room);
      if (mo && !mo.containers.has(room)) {
        mo.containers.add(room);
        // Live content rooms (e.g. WorkingSection inside WorkingCard) own dynamic subtrees; watch their childList
        // without characterData so text-only ticks never force layout.
        mo.observer.observe(room, { childList: true, subtree: true });
      }
    }
  };
  const watchStructure = (node: Element) => {
    const mo = mutationObserver.current;
    if (!mo || isGone(node)) return;
    if (node.hasAttribute("data-motion-content")) {
      watchContentRoomsIn(node);
      return;
    }
    if (node.hasAttribute("data-motion-key")) {
      // Stop at item boundaries: never watch text or internal DOM churn inside regular items. In one that holds items of
      // its own, only those coming, going and trading places are taken for a change (below).
      if (node.hasAttribute("data-motion-holder") && !mo.containers.has(node)) {
        mo.containers.add(node);
        mo.observer.observe(node, { childList: true, subtree: true });
      }
      return;
    }
    if (!mo.containers.has(node)) {
      mo.containers.add(node);
      mo.observer.observe(node, { childList: true });
    }
    for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
      watchStructure(child);
    }
  };
  const watchAdded = (node: Element) => {
    watchStructure(node);
    watchContentRoomsIn(node);
  };
  // Drain queued records before a `deps`-driven change so React's own commit does not double-fire the observer,
  // while registering only the newly added containers or `[data-motion-content]` rooms (`O(added)`).
  const drainRecords = () => {
    const records = watcher.current?.takeRecords();
    if (!records?.length) return;
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof Element) watchAdded(node);
      }
    }
  };
  // A surface that left takes its glides of what stood after it along: the list moves those from here. Ended before
  // anything is read: what has left is drawn again as a picture, and would hold them to their end.
  const endLeftGroups = () => {
    for (const group of activeContentGroupSet) if (!group.parent.isConnected) group.stop();
  };
  const readContents = (root: HTMLElement, move: boolean, scanRoot = false) => {
    endLeftGroups();
    for (const room of contentRooms) {
      if (!room.isConnected) contentRooms.delete(room);
    }
    if (scanRoot) watchContentRoomsIn(root);
    if (!contentRooms.size) return;
    const byParent = new Map<HTMLElement, ContentDelta[]>();
    for (const room of contentRooms) {
      if (!root.contains(room)) continue;
      const body = room.firstElementChild;
      if (!(body instanceof HTMLElement)) continue;
      const before = contents.get(body), after = contentSpot(body);
      if (move && before && before.width === after.width) {
        const own = ownHeightChange(body, before.moving, after.moving);
        const change = after.height - before.height - own;
        // What changes wholly above what is read is not seen moving: whoever holds the column's position takes it up.
        // By the shorter of the two heights, it is told alike before and after the column is scrolled for it.
        const unseen = () => room.getBoundingClientRect().top + Math.min(before.height, after.height) <= flowView(room).top;
        if (Math.abs(change) >= 0.5 && room.parentElement && !unseen()) {
          const list = byParent.get(room.parentElement) ?? [];
          list.push({ room, body, change, after });
          byParent.set(room.parentElement, list);
        }
      }
      contents.set(body, after);
    }
    let restored = 0;
    for (const [parent, entries] of byParent) {
      const moved = moveContentGroup(parent, entries);
      if (moved.started) {
        for (const entry of entries) entry.after.moving = movingHeights(entry.body);
      }
      restored += moved.restored;
    }
    if (restored > 0) contentRestored.current?.(root, restored);
  };
  const clearPendingSettle = () => {
    if (dirty.timer !== null) { clearTimeout(dirty.timer); dirty.timer = null; }
    if (dirty.frame) { cancelAnimationFrame(dirty.frame); dirty.frame = 0; }
  };
  const cancelSettle = () => {
    clearPendingSettle();
    dirty.height = false;
    dirty.width = false;
    dirty.scroll = false;
    dirty.waiting = false;
  };
  const disconnectMutation = () => {
    const current = mutationObserver.current;
    if (!current) return;
    current.observer.disconnect();
    if (watcher.current === current.observer) watcher.current = null;
    mutationObserver.current = null;
  };
  const disconnectResize = () => {
    const current = resizeObserver.current;
    if (!current) return;
    current.observer.disconnect();
    observedHeights.delete(current.root);
    observedWidths.delete(current.root);
    if (current.first) {
      observedHeights.delete(current.first);
      observedWidths.delete(current.first);
    }
    for (const item of current.items) {
      observedHeights.delete(item);
      observedWidths.delete(item);
    }
    current.items.clear();
    current.scrollHost.removeEventListener("scroll", current.onScroll);
    current.root.removeEventListener("scroll", current.onScroll, { capture: true });
    current.root.removeEventListener("transitionend", current.onEnd);
    current.root.removeEventListener("transitioncancel", current.onEnd);
    ownHeightSettledListeners.delete(current.onOwnSettled);
    resizeObserver.current = null;
  };
  // Single owner for forgetting all measured list state, observers, and in-flight animations (when the list has no DOM
  // root or tears down layout, e.g. `<Activity mode="hidden">` or unmount) so the next visible pass starts cleanly.
  const forget = () => {
    cancelSettle();
    disconnectMutation();
    disconnectResize();
    keeper.current?.release();
    keeper.current = null;
    contentRooms.clear();
    for (const active of moves.values()) { active.animation.cancel(); active.ground?.cancel(); }
    moves.clear();
    clipAgain();
    carrying.current?.end();
    carrying.current = null;
    for (const animation of [...reveals.values()].flatMap(revealAnimations)) animation.cancel();
    reveals.clear();
    commitSpots(null);
    knownKeys.current = new Map();
    painted.current = null;
    width.current = 0;
    drawnAt.current = 0;
    seenScroll.current = 0;
    boxes.current.clear();
  };
  // Measure only visible items (via O(log N + V) binary search), active moving/revealing items, and the held anchor:
  // never read layout for offscreen items in a long list. Previously visible items are included once (`includePrev`)
  // so rows pushed offscreen can finish gliding/fading, while `kept` evicts offscreen rows from `spots.current`.
  const measure = (root: HTMLElement, stop: boolean, syncContents = false, heldStill: HTMLElement | null = null, includePrev = true, since = glidesRead.current) => {
    const allItems = [...root.querySelectorAll<HTMLElement>("[data-motion-key]")];
    const { offs: offsets, underWay } = drawnOffs(moves, stop);
    const now = new Map<string, Spot>();
    const kept = new Map<string, Spot>();
    // Initial empty list (e.g. while history is still loading): avoid forcing layout until items exist.
    if (!allItems.length && !spots.current) {
      return { allItems, items: [] as HTMLElement[], offsets, underWay, now, kept, base: 0 };
    }

    const place = root.getBoundingClientRect(), base = place.top - root.scrollTop;
    const first = root.firstElementChild;
    // The sizes this measure takes in are no resize to the observer. A first child that is no item (History's turn
    // wraps its rows) is watched too: left at an older size, the list's own change would read as a passive one, and the
    // next change would be taken quietly.
    observedHeights.set(root, place.height);
    observedWidths.set(root, place.width);
    if (first && !first.hasAttribute("data-motion-key")) {
      const size = first.getBoundingClientRect();
      observedHeights.set(first, size.height);
      observedWidths.set(first, size.width);
    }
    const viewH = window.innerHeight || 900;
    const flows = flowsIn(root, since);
    glidesRead.current = glidesMade;
    const rectCache = new Map<HTMLElement, DOMRect>();
    const keepTargets = new Set<HTMLElement>(
      pickVisibleCandidates(root, allItems, -viewH, viewH * 2, rectCache),
    );

    // Include any items currently moving or revealing, plus the held anchor and the list's first child.
    if (offsets.size) {
      for (const item of allItems) {
        if (keysOf(item).some(key => offsets.has(key))) keepTargets.add(item);
      }
    }
    for (const reveal of reveals.values()) {
      if (reveal.item.isConnected && root.contains(reveal.item)) keepTargets.add(reveal.item);
    }
    if (heldStill && heldStill.isConnected && root.contains(heldStill)) keepTargets.add(heldStill);
    if (first instanceof HTMLElement && first.hasAttribute("data-motion-key")) keepTargets.add(first);

    // Include one immediate following item after the last visible item so bottom-edge `grows` has its `under` neighbor.
    let lastTargetIdx = -1;
    for (let i = allItems.length - 1; i >= 0; i--) {
      if (keepTargets.has(allItems[i]!)) { lastTargetIdx = i; break; }
    }
    if (lastTargetIdx >= 0 && lastTargetIdx + 1 < allItems.length) {
      keepTargets.add(allItems[lastTargetIdx + 1]!);
    }

    const targets = new Set<HTMLElement>(keepTargets);
    // Include previously visible items for this transition only so rows pushed offscreen can glide/fade out cleanly,
    // without retaining them in `kept` for future measurements.
    if (includePrev && spots.current) {
      for (const spot of spots.current.values()) {
        if (spot.item.isConnected && root.contains(spot.item)) targets.add(spot.item);
      }
    }

    const items = allItems.filter(item => targets.has(item));
    for (const item of items) {
      const keys = keysOf(item);
      if (now.has(keys[0]!)) continue;
      // A move under way is under each of its item's keys alike.
      const { top, height, left, width } = rectCache.get(item) ?? item.getBoundingClientRect();
      const within = holdersOf(root, item).map(holder => keysOf(holder)[0]!), offs = stop ? new Map<string, number>() : offsets;
      const flow = flowOf(flows, item);
      const drawn = top - flow.by - drawnOff(offs, keys[0]!, within);
      const laid = item.hasAttribute("data-motion-sticky")
        ? (rectCache.get(item.parentElement!) ?? item.parentElement!.getBoundingClientRect()).top - flow.by - drawnOff(offs, "", within)
        : drawn;
      const spot: Spot = { top: laid - base, height, stuck: Math.abs(drawn - laid) >= 1, own: !!item.closest("[data-motion-own]"), item, left: left - place.left, width, within, begun: flow.begun };
      const keep = keepTargets.has(item);
      for (const key of keys) {
        now.set(key, spot);
        if (keep) kept.set(key, spot);
      }
    }
    const column = keeper.current?.column;
    if (column) columnSeen.current = { kept: keptScroll(column), start: startIn(column, base) };
    if (watchesRef.current) {
      boxes.current = movingHeights(root);
      if (syncContents) readContents(root, false);
    }
    seenScroll.current = scrollPosition(root);
    stood.current = root.offsetHeight;
    return { allItems, items, offsets, underWay, now, kept, base };
  };
  // Takes up what is left dirty once the animations in its way are over.
  const settleAfter = (root: HTMLElement, running: readonly Animation[]) => {
    if (dirty.waiting) return;
    dirty.waiting = true;
    void Promise.allSettled(running.map(each => each.finished)).then(() => {
      dirty.waiting = false;
      if ((dirty.height || dirty.scroll) && root.isConnected) scheduleSettle(root, 0);
    });
  };
  // Single owner for deferred re-measurement after passive height transitions, window resizes, or scroll settle.
  const settle = (root: HTMLElement) => {
    clearPendingSettle();
    if (!root.isConnected || !spots.current) { cancelSettle(); return; }
    if (dirty.height) {
      const running: Animation[] = (root.getAnimations?.({ subtree: true }) ?? []).filter(
        each => each.playState === "running" && (each.id === CONTENT_SIZE || each.id === FOLD_CLIP_ID || animatesHeight(each)),
      );
      for (const entry of activeFramedBoxSet) {
        if (entry.animation.playState === "running" && root.contains(entry.shell)) running.push(entry.animation);
      }
      for (const group of activeContentGroupSet) {
        if (group.animation.playState === "running" && root.contains(group.parent)) running.push(group.animation);
      }
      if (running.length) {
        settleAfter(root, running);
        return;
      }
      dirty.height = false;
      dirty.width = false;
      dirty.scroll = false;
      const measured = measure(root, false, true, null, false);
      commitSpots(measured.kept);
      const nextKnown = new Map<string, HTMLElement>();
      for (const item of measured.allItems) for (const k of keysOf(item)) nextKnown.set(k, item);
      knownKeys.current = nextKnown;
      width.current = root.clientWidth;
      return;
    }
    if (dirty.width) {
      dirty.width = false;
      width.current = root.clientWidth;
      // A new width moves the items sideways, and a gone one is drawn from where it was last read. Only that side is read
      // again: their places up and down, which moves are planned from, stay.
      const side = root.getBoundingClientRect().left;
      for (const spot of spots.current.values()) {
        if (!spot.item.isConnected) continue;
        const { left, width } = spot.item.getBoundingClientRect();
        spot.left = left - side;
        spot.width = width;
      }
    }
    if (dirty.scroll) {
      // Read on their way, rows are placed by what is drawn less an estimate of their move, which the next change would
      // then move them from. A scroll moves no row in the list, so they are read once they are there.
      const running = [...[...moves.values()].map(move => move.animation), ...[...reveals.values()].flatMap(revealAnimations)]
        .filter(each => each.playState === "running");
      if (running.length) { settleAfter(root, running); return; }
      dirty.scroll = false;
      commitSpots(measure(root, false, false, null, false).kept);
    }
  };
  const scheduleSettle = (root: HTMLElement, delay: number) => {
    clearPendingSettle();
    if (delay === 0) dirty.frame = requestAnimationFrame(() => { dirty.frame = 0; settle(root); });
    else dirty.timer = setTimeout(() => { dirty.timer = null; settle(root); }, delay);
  };
  const markDirty = (root: HTMLElement, kind: "height" | "width" | "scroll") => {
    if (kind === "height") dirty.height = true;
    else if (kind === "width") dirty.width = true;
    else dirty.scroll = true;
    scheduleSettle(root, RESIZE_SETTLE_MS);
  };
  // Scrolled by a hand while a lit item is held, the list closes up at once: only the rows near the screen were set to
  // move, and others would come into view over them. A scroll the list's own carry makes is no hand's (`hold.scrolled`).
  const closeUpOnScroll = (root: HTMLElement) => {
    const until = hold.until;
    const follow = () => {
      if (Math.abs(scrollPosition(root) - hold.scrolled) < 1) return;
      hold.until = 0;
      for (const each of root.getAnimations({ subtree: true })) {
        const delay = Number(each.effect?.getTiming().delay);
        if (hold.waits.has(delay) && Number(each.currentTime) < delay) each.currentTime = delay;
      }
    };
    document.addEventListener("scroll", follow, { capture: true, passive: true });
    setTimeout(() => {
      document.removeEventListener("scroll", follow, { capture: true });
      // The last hold's end takes what was kept for it.
      if (hold.until === until || hold.until === 0) hold.waits.clear();
    }, duration("read") + duration("base"));
  };
  // A new size nothing is planned for is painted as it lands. Where what is read is kept, the places are read again now,
  // so a change right after starts from them.
  const readResized = (root: HTMLElement) => {
    // A list not drawn has no places to read.
    if (!keeper.current || !root.getClientRects().length) return;
    keeper.current.keep();
    commitSpots(measure(root, false).kept);
    painted.current = null;
  };
  // One change of what the list holds, from any cause: measured, planned, and shown moving or taken quietly.
  // `dropped` says where a hand let go of items (`letGo`): they move from there.
  const changed = (root: HTMLElement, dropped?: ReadonlyMap<HTMLElement, number>) => {
    const hadDirtyHeight = dirty.height;
    cancelSettle();
    // What has been drawn into the list until now is measured here: the mutations it made are this change, not another.
    drainRecords();
    endLeftGroups();
    // How much of each item still showing its new part is hidden now. Every reveal ends here and is planned again from
    // what is drawn, so none outlives the change: an item that shrank, or a change that moves nothing, keeps no clip.
    // One whose item and the item under it land where they did goes on with their moves.
    const hiding = new Map<string, number>(), revealsOn = new Map<string, Reveal & { started: Animation["startTime"] }>();
    const ended: Animation[] = [];
    for (const [key, reveal] of reveals) {
      // Left running (`unread`), a lifted one takes its item along on the way.
      if (revealAnimations(reveal).some(unread)) { if (reveal.inner) runOn(reveal.animation, -liftOff(reveal.box)); continue; }
      ended.push(...revealAnimations(reveal));
      const off = reveal.animation.playState === "finished" ? 0 : asDrawnNow(revealAnimations(reveal), () => (reveal.inner ? liftOff : footOff)(reveal.box));
      for (const each of [key, ...keysOf(reveal.item)]) hiding.set(each, off);
      if (reveal.animation.playState !== "finished") revealsOn.set(key, { ...reveal, started: reveal.animation.startTime });
    }
    for (const animation of ended) animation.cancel();
    reveals.clear();
    const columnDoes = () => {
      const answer = held.current(root);
      return !answer ? { holding: null, put: 0 } : "scrolled" in answer ? { holding: null, put: answer.scrolled } : { holding: answer, put: 0 };
    };
    const { holding, put } = columnDoes();
    const still = holding?.row.closest<HTMLElement>("[data-motion-key]") ?? null;
    const prevKnown = knownKeys.current;
    // The scroll position just before this change, before measuring brings the last seen one up to date.
    const before = seenScroll.current;
    const tall = stood.current;
    // A height kept for the scroll is let go and decided again from what is measured; a scroll on its way there goes on.
    const going = carrying.current?.end() ?? null;
    const column = columnSeen.current;
    keeper.current?.keep();
    // What was last read, before the measure below reads it again.
    const readThen = glidesRead.current, folding = boxes.current;
    let { allItems, items, offsets: drawnNow, underWay: goingNow, now, kept, base } = measure(root, true, false, still, true, readThen);
    const nextKnown = new Map<string, HTMLElement>();
    for (const item of allItems) for (const k of keysOf(item)) nextKnown.set(k, item);
    knownKeys.current = nextKnown;
    if (!spots.current && !allItems.length) return;
    const room = root.clientWidth;
    // A frame is told by the page's timeline time, which moves on as each frame starts (before its animation callbacks)
    // and holds until the next. Changes in tasks before a frame is painted share it; a change made inside a frame's
    // callbacks shares it with tasks after that frame is painted too, so a later change there may plan from that frame's start.
    const frame = frameNow();
    const snap = hadDirtyHeight
      ? { frame, column, known: prevKnown, was: spots.current, width: width.current, tall, offsets: drawnNow, underWay: goingNow, hidden: hiding, revealing: revealsOn }
      : painted.current?.frame === frame
        ? painted.current
        : (painted.current = { frame, column, known: prevKnown, was: spots.current, width: width.current, tall, offsets: drawnNow, underWay: goingNow, hidden: hiding, revealing: revealsOn });
    // How far the column was put on in this frame (`Put`): every change of the frame starts from before that.
    snap.put = (snap.put ?? 0) + put;
    // Do not retain stale pre-height-change coordinates in painted.current for a subsequent change in the same frame.
    if (hadDirtyHeight) painted.current = null;
    // What was there, and where, is what the last painted frame showed: a change drawn twice before it is painted brings
    // the same new items both times.
    const { known, offsets, underWay, hidden, revealing } = snap;
    const painting = snap.was;
    for (const [item, top] of dropped ?? []) for (const key of keysOf(item)) {
      const spot = painting?.get(key);
      if (spot) offsets.set(key, top - base - spot.top);
    }
    const sameWidth = snap.width === room;
    commitSpots(kept);
    width.current = room;
    // The page's own clock, not the wall clock: it runs on whatever the date says.
    if (!painting) { drawnAt.current = performance.now(); return; }
    // The item the column keeps where it stands on the screen (`holds`), if any, stands still: the column moves the
    // list by as much as that item moves in it, so every item is drawn from where it was seen, by that much.
    const internalHold = !!holding && !!still && holding.row !== still;
    const stillKey = still && root.contains(still)
      ? [holding!.key, ...keysOf(still)].find(key => key !== undefined && keysOf(still).includes(key) && painting.has(key)) : undefined;
    // Where the list's top will be on the screen once the column has moved it (whether or not it has yet).
    let screen = base;
    // How far layout has clamped the scroll position for this list having grown shorter, and where that left it.
    let lost = 0, clampedTo = 0;
    const seenFrom = (now: Map<string, Spot>) => {
      const host = keeper.current?.column;
      // How far the column has been scrolled, since what was seen, to keep what is read.
      const kept = host ? keptScroll(host) - snap.column.kept : 0;
      if (host && kept) {
        screen = base;
        const view = host.getBoundingClientRect().top + host.clientTop + (parseFloat(getComputedStyle(host).scrollPaddingTop) || 0) - base;
        return seenAfterScroll(painting, now, kept - (startIn(host, base) - snap.column.start), view);
      }
      const on = snap.put;
      if (on) return new Map([...painting].map(([key, spot]) => [key, { ...spot, top: spot.top + on }]));
      if (stillKey === undefined) {
        // Nothing holds a row: the list is to stand where it was seen, the clamp given back (`carryBack`). The scroller
        // does not anchor, so clamping at its end is the only scrolling layout does, and it leaves the scroller at that
        // end. The end is read in whole pixels while the position may be fractional, so a position within a pixel of it
        // counts as there: a script's scroll in the same commit that lands there counts as clamped too, and is carried.
        // A list takes back no more than it has itself grown shorter by: a clamp is the scroller's, and a list that
        // did not shrink would, kept taller, push down what stands after it.
        if (!holding) {
          clampedTo = scrollPosition(root);
          const back = clampedTo >= scrollLimit(root) - 1 ? Math.min(before - clampedTo, snap.tall - root.offsetHeight) : 0;
          lost = back >= 1 ? back : 0;
          screen = base - lost;
        }
        return painting;
      }
      screen = base - (columnDoes().holding?.shift ?? 0);
      const off = internalHold && holding?.scrollTop !== undefined
        ? holding.scrollTop - before
        : seenAt(now.get(keysOf(still!)[0]!)!) - painting.get(stillKey)!.top;
      return off ? new Map([...painting].map(([key, spot]) => [key, { ...spot, top: spot.top + off }])) : painting;
    };
    let was = seenFrom(now);
    if (!sameWidth || !canAnimate(root) || reducedMotion() || travelling.current()) return;
    // Nothing is seen moving in a tab out of sight, nor under rows a hand holds: they move once it lets go.
    if (root.ownerDocument.hidden || root.querySelector("[data-dragged]")) return;
    // An item standing for several comes from where the first of them that was there was drawn (keys go top down): a
    // group's first row, the first of what a reply takes in, an item React drew anew. The others it took in have gone.
    // The item the column holds comes from the row it was held as, which is where the column keeps it.
    const cameFrom = (item: HTMLElement) => item === still && stillKey !== undefined ? stillKey : keysOf(item).find(key => was.has(key));
    const existed = (item: HTMLElement) => cameFrom(item) !== undefined || keysOf(item).some(key => known.has(key));
    const change = { settled: performance.now() - drawnAt.current >= SETTLING_MS, stayed: allItems.filter(existed) };
    // Avoid forcing content-visibility layout and a second measure when nothing will animate during initial settling.
    if (!change.settled && !items.some(item => !existed(item) && decide.current(item, change))) return;
    const seen = (top: number, height = 0) => top + height + screen > -120 && top + screen < window.innerHeight + 120;
    // An item laid out only once in sight (content-visibility) stands at a stand-in height in the frame it is drawn and
    // takes its own a frame later, which no change tells: one drawn anew in sight (arriving, or taking another's place) is
    // laid out now, so the items under it make room for what it is. It is left to the browser again once it has been drawn.
    const unseen = items.filter(item => {
      if (keysOf(item).some(key => known.get(key) === item)) return false;
      const spot = now.get(keysOf(item)[0]!)!;
      return seen(spot.top, spot.height) && (getComputedStyle(item).contentVisibility === "auto" || item.hasAttribute("data-open-work"));
    });
    if (unseen.length) {
      for (const item of unseen) {
        item.style.contentVisibility = "visible";
        item.setAttribute("data-placing-row", "");
      }
      ({ allItems, items, now, kept, base } = measure(root, true, false, still, true, readThen));
      commitSpots(kept);
      was = seenFrom(now);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        for (const item of unseen) {
          item.style.removeProperty("content-visibility");
          item.removeAttribute("data-placing-row");
        }
      }));
    }
    const plan = () => {
      const arriving: HTMLElement[] = [], glides: [HTMLElement, number, UnderWay | null][] = [], grows: [HTMLElement, number, string][] = [];
      const leaving: [HTMLElement, Spot][] = [];
      // Grown, it shows its new part as the items under it make room; shrunk, its ground (if any) closes up with them.
      // What grows shows its new part as what is under it moves off it, however tall; a foot drawn on past a shrunk
      // ground is kept to less than a screen.
      const grow = (item: HTMLElement, by: number) => { if (by >= 1 || (by <= -1 && -by < window.innerHeight && groundOf(item))) grows.push([item, by, keysOf(item)[0]!]); };
      // How an item that was here before gets from where it was drawn to its place; it glides when it can be seen on the
      // way: within a screen, and not cut away by the disclosure it now stands in (drawn anew in another part of the list).
      // What it stands in takes it along, so its own move is the rest of its way (`by`); `off` is the whole of it.
      const ways = new Map<HTMLElement, { key: string; from: Spot; to: Spot; top: number; by: number; off: number; moves: boolean; anew: boolean; cut: boolean; glides: boolean }>();
      const holderOf = (item: HTMLElement) => holdersOf(root, item)[0];
      const taking = (item: HTMLElement) => { const holder = holderOf(item); return holder ? ways.get(holder)?.off ?? 0 : 0; };
      for (const item of items) {
        const key = cameFrom(item);
        if (key === undefined) continue;
        // Its place and the part of a move it was drawn off by, both under the key it came from.
        const to = now.get(keysOf(item)[0]!)!, from = was.get(key)!, taken = taking(item);
        const top = from.top + drawnOff(offsets, key, from.within), by = top - seenAt(to) - taken;
        // Spots for existing items were stale due to an unsettled passive height change: take their new places quietly
        // while still allowing genuinely new arriving items above to animate in.
        // When the column holds an opened reading target inside this row (e.g. WorkingCard -> WorkRow handoff), keep the
        // container itself completely still so neither a glide nor a foot clip disturbs the text being read.
        const moves = !hadDirtyHeight && !to.own && !from.own && !(item === still && internalHold) && !to.stuck && !from.stuck && Math.abs(by) >= 1, anew = from.item !== item;
        const cut = moves && anew && cutAway(holderOf(item) ?? root, item, to.top + screen + by, to.height);
        // Further than a screen it fades where it was seen, unless one item standing above it is most of the way it was
        // pushed down: that one opens as what is under it goes, so the two move together rather than one over the other.
        const near = Math.abs(by) < window.innerHeight || by < 0 && seen(from.top) && items.some(other => {
          const above = now.get(keysOf(other)[0]!)!;
          return above.top + above.height <= to.top + 1 && above.height * 2 > -by;
        });
        const glides = moves && !cut && near && (seen(from.top) || seen(to.top));
        ways.set(item, { key, from, to, top, by, off: taken + (glides ? by : 0), moves, anew, cut, glides });
      }
      // Where those drawn anew in another part of the list hold or take their place without gliding: a glide from one
      // side of such a place to the other would be drawn over its words (a heading passing a row whose group changed).
      const held = [...ways.values()].flatMap(way => way.anew && !way.glides ? [way.to] : []);
      const crosses = ({ top, to }: { top: number; to: Spot }) => held.some(spot => {
        const above = (at: number) => at + to.height <= spot.top + 1, below = (at: number) => at >= spot.top + spot.height - 1;
        return above(top) && below(to.top) || below(top) && above(to.top);
      });
      // Where an item stands in what it stands in: a move to the same place there goes on as it was.
      const placeIn = (places: ReadonlyMap<string, Spot>, spot: Spot) => spot.top - (places.get(spot.within[0]!)?.top ?? 0);
      // What comes in, or fades where it was seen, takes what stands in it along.
      const whole = new Set<HTMLElement>();
      for (const item of items) {
        const holder = holderOf(item);
        if (holder && whole.has(holder)) { whole.add(item); continue; }
        const to = now.get(keysOf(item)[0]!)!, { stuck } = to, key = cameFrom(item);
        if (to.own) continue;
        // Arriving, it grew from nothing: all of it is new, and shows as the items under it make room.
        if (key === undefined) {
          // Existing offscreen row gaining its first measured coordinates is not an arrival.
          if (existed(item)) continue;
          whole.add(item);
          // What a disclosure unfolding now holds is shown by it.
          const body = disclosureAround(holder ?? root, item);
          if (seen(to.top) && !(body && isFolding(body)) && decide.current(item, change)) { arriving.push(item); grow(item, to.height); }
          continue;
        }
        if (hadDirtyHeight || item === still && internalHold) continue;
        const way = ways.get(item)!, { from, by } = way;
        // It glides, or else fades where it was seen, and appears where it lands: moved further than a screen, or, to fade
        // in there, cut away on the way or drawn across a place held in another part of the list.
        if (way.moves) {
          const cut = way.cut || way.glides && crosses(way);
          if (!cut && way.glides)
            glides.push([item, by, Math.abs(placeIn(was, from) - placeIn(now, to)) < 1 ? underWay.get(key) ?? null : null]);
          else {
            whole.add(item);
            if (seen(from.top)) leaving.push([item, { ...from, top: way.top }]);
            if (cut && seen(to.top) && decide.current(item, change)) { arriving.push(item); grow(item, to.height); continue; }
          }
        }
        // Taller than it is drawn, it shows its new part as the items under it make room, so neither covers the other;
        // shorter, its ground's foot goes up with them. What a disclosure in it is unfolding is shown by that one.
        if (!stuck && seen(to.top)) grow(item, to.height - (from.height - (hidden.get(key) ?? 0)) - ownHeightChange(item, folding));
      }
      return { arriving, glides, grows, leaving, ways };
    };
    let { arriving, glides, grows, leaving, ways } = plan();
    if (!change.settled && !arriving.length) return;
    if (endInside(glides.map(([item]) => item))) {
      // Measured again where the ended changes left them; a move already under way keeps where it was drawn from.
      ({ allItems, items, now, kept, base } = measure(root, true, false, still, true, readThen));
      commitSpots(kept);
      was = seenFrom(now);
      ({ arriving, glides, grows, leaving, ways } = plan());
    }
    // The item another now moves from has not gone; the others it took in fade where they stood, as gone. A card drawn
    // anew as a row (the work going on ending as its History row) has gone too: it folds away as the row comes in.
    const unfolded: HTMLElement[] = [];
    const taken = new Set(allItems.flatMap(item => {
      const key = cameFrom(item);
      if (key === undefined) return [];
      const from = was.get(key)!.item;
      if (item !== still && !from.isConnected && groundOf(from) && !groundOf(item)) { unfolded.push(item); return []; }
      return [from];
    }));
    const gone = new Map<HTMLElement, Spot>(), viewTop = findScrollContainer(root)?.getBoundingClientRect().top ?? 0;
    for (const [key, spot] of was) {
      if (spot.item.isConnected || taken.has(spot.item) || spot.stuck || spot.own || gone.has(spot.item)) continue;
      // Gone on its way, or while its move waits, it is drawn where it was seen, not where it was to land. One scrolled
      // past above the column's view is not drawn going: what comes in above the view would carry it back into sight.
      const top = spot.top + drawnOff(offsets, key, spot.within);
      if (seen(top) && top + spot.height + screen >= viewTop) gone.set(spot.item, { ...spot, top });
    }
    // An item gone inside another that has gone goes with it.
    for (const item of gone.keys()) if ([...gone.keys()].some(other => other !== item && other.contains(item))) gone.delete(item);
    const { wait: surrounding, carried } = surroundingMotion(root);
    // What went with something to say is lit where it stood and held to be read; then it fades and the list closes up.
    const farewells = new Map<HTMLElement, string>();
    // Not while a disclosure made now, its clock not yet set, carries the list: the row left for what it unfolds, and
    // holding it here would part the two halves of one change. One already under way is an earlier change's.
    if (!carried || carried.started !== null) for (const item of gone.keys()) {
      const colour = lit.current(item.dataset.motionKey!);
      if (colour) farewells.set(item, colour);
    }
    if (farewells.size) hold.until = performance.now() + duration("read");
    const holdLeft = Math.max(hold.until - performance.now(), 0), wait = Math.max(surrounding, holdLeft);
    // Read the shared tokens before starting any moves: reading style between row writes flushes it for each row.
    const rise = distance("shift");
    // Moving, an item starts from rest and settles long, so no frame jumps; appearing and going, it fades on ease-out.
    const step: KeyframeAnimationOptions = { delay: wait, fill: "backwards" };
    const timing: KeyframeAnimationOptions = { ...step, ...listPace(), ...carried?.timing };
    const fade: KeyframeAnimationOptions = { ...step, ...appearPace() };
    const since = carried?.started ?? null;
    // Where each item is drawn from as the moves start: its place, and what it and what it stands in have still to go.
    const drawnFrom = (item: HTMLElement) => seenAt(now.get(keysOf(item)[0]!)!) + (ways.get(item)?.off ?? 0);
    const levels = layers(items.flatMap(item => {
      const to = now.get(keysOf(item)[0]!)!;
      return to.stuck ? [] : [{ item, holder: holdersOf(root, item)[0], from: drawnFrom(item), to: to.top }];
    }));
    // Shorter, a list in a disclosure that follows its height leaves the shrink to it, unless its moves wait, which
    // that fold does not; asked before what is cut short is looked for, as that disclosure then clips by its fold.
    let owned = false;
    if (!wait && tall - root.offsetHeight >= 1) {
      const host = scrollHostOf(root);
      for (let at = root.parentElement; at && at !== host && !owned; at = at.parentElement)
        owned = shrinkOwners.get(at)?.(lost) ?? false;
    }
    if (owned) seenScroll.current = scrollPosition(root);
    const cut = cutShort(root, glides.map(([item, by]) => {
      const to = now.get(keysOf(item)[0]!)!;
      return [item, to.top + screen + by + to.height] as const;
    }));
    clipAgain();
    const flows = flowsIn(root);
    // Read once the disclosure that owns a shrink has started its fold (above), which the list's moves are to run with,
    // and before any of those starts, as each read after one lays the page out again.
    const leader = disclosureLeader(root);
    const feet = new Map(grows.map(([item, grown]) => {
      const ground = groundOf(item);
      return [item, { clipped: footDrawn(ground ?? item, ground !== null, grown), lifts: grown > 0 && !ground && clipsItself(item) }] as const;
    }));
    // One change, one clock: with a disclosure folding in it, the list moves over that fold's time and curve too, so an
    // item both of them move goes one way.
    const pace = carried ? undefined : longestFold(root);
    if (pace) Object.assign(timing, pace);
    for (const [item, by, on] of glides) move(moves, item, { by, on }, timing, since, levels.get(item), flows.get(item)?.glides);
    for (const [body, rows] of cut) {
      body.setAttribute(CLOSING_UP, "");
      closingUp.add(body);
      // Taken over, the next change decides again; only a move that arrives clips it here.
      void Promise.all(rows.map(row => moves.get(keysOf(row)[0]!)!.animation.finished))
        .then(() => body.removeAttribute(CLOSING_UP), () => {});
    }
    const shift = arrivalStarts(items, arriving, new Map(glides.map(([item, by, on]) => [item, { by, on }])), rise);
    // A new part shows only where the item under it has gone by: the first item below it that was there before, in what
    // it stands in (what could be drawn over it), is where its foot is cut, on the glides' own step and curve. With
    // nothing below that was there, nothing can be drawn over it: the last row of a card shows as the card's foot does.
    // Only its foot is clipped: what stands out of its sides or top (a mark on the rail) stays drawn.
    const stayed = new Set(change.stayed);
    for (const [item, grown, key] of grows) {
      const holder = holdersOf(root, item)[0];
      const under = items.slice(items.indexOf(item) + 1).find(each => stayed.has(each) && holdersOf(root, each)[0] === holder);
      if (!under) continue;
      const spot = now.get(key)!, underKey = keysOf(under)[0]!, gap = now.get(underKey)!.top - (spot.top + spot.height);
      const same = (each: string) => Math.abs((was.get(each)?.top ?? Infinity) - now.get(each)!.top) < 1
        && Math.abs(was.get(each)!.height - now.get(each)!.height) < 1;
      const on = revealing.get(key), goesOn = on?.under === underKey && same(key) && same(underKey) ? on : null;
      // On one clock with the move it comes in with, unless the item under it moves on another.
      const own = shift.get(item), below = shift.get(under), clock = own?.on && (!below || below.on?.started === own.on.started) ? own.on : null;
      const start = (each: Start | undefined) => (clock && each?.on ? each.on.by : each?.by) ?? 0;
      // Shrunk, what moves is the ground's foot drawn on past it; one going on keeps the foot it had.
      // When a growing ground already clips its own background via `clipFramedBox` (e.g. `moveContentGroup`), skip
      // attaching a second `clip-path` animation on the container itself so interactive rows inside stay hit-testable.
      const ground = groundOf(item), shrunk = goesOn ? goesOn.shrunk : Math.max(0, -grown);
      if (!shrunk && ground && activeClipBoxes.has(ground)) continue;
      // What a fold not yet seen moves them by is part of their way too (`flowsIn`): the item under rides it and the list's move.
      const closing = start(own) + spot.begun - start(below) - now.get(underKey)!.begun;
      const { clipped, lifts } = feet.get(item)!;
      // Lifted only where nothing else moves it by `translate`, whose place the lift would take.
      const lifted = goesOn ? !!goesOn.inner : lifts && !moversOf(item).translate;
      const frames = goesOn ? goesOn.frames : revealFrames(closing, gap, grown, lifted ? liftDrawn(-1) : clipped);
      const back = goesOn ? goesOn.inner?.frames : lifted ? revealFrames(closing, gap, grown, liftDrawn(1)) : null;
      const box = !frames ? null : !shrunk ? ground ?? item : ground ? footUnder(item, ground, shrunk) : null;
      if (!frames || !box) continue;
      const held = goesOn ?? clock, pace = held?.timing ?? timing, started = held ? held.started : since;
      const animation = box.animate(frames, { ...pace, id: REVEAL });
      const inner = back ? { frames: back, animations: [box.animate([{ clipPath: LIFT_CUT }, { clipPath: LIFT_CUT }], { ...pace, id: REVEAL }),
        ...[...box.children].map(child => child.animate(back, { ...pace, id: REVEAL, composite: moversOf(child as HTMLElement).translate ? "add" : "replace" }))] } : null;
      const reveal = { item, box, shrunk, under: underKey, frames, timing: pace, animation, inner };
      if (started !== null) for (const each of revealAnimations(reveal)) each.startTime = started;
      if (shrunk) { const gone = () => box.parentElement?.remove(); void animation.finished.then(gone, gone); }
      reveals.set(key, reveal);
    }
    // A ground's foot put in its item is no change to plan for.
    watcher.current?.takeRecords();
    // Where something is drawn going. What appears fades in whole, except there: its ground stands at once, so no empty
    // place is seen, and its words wait until those going have all but gone, so two sets of words are not read over each
    // other. They begin a quarter of that wait early: begun as the last of the old goes, one frame would have neither.
    let went: readonly Spot[] = [];
    const appear = (item: HTMLElement) => {
      const to = now.get(keysOf(item)[0]!)!;
      const over = went.some(spot => to.top < spot.top + spot.height - 1 && to.top + to.height > spot.top + 1);
      if (!over) item.animate([{ opacity: 0 }, { opacity: 1 }], fade);
      else for (const words of wordsOf(item))
        words.animate([{ opacity: 0 }, { opacity: 1 }], { ...half(fade), delay: Number(half(timing).duration) * 3 / 4, fill: "backwards" });
    };
    // How far what stood under a place closes up: the first item that was below it and stays, or the list's own foot
    // where none does.
    const closes = (spot: Spot) => {
      let under: { top: number; to: Spot } | null = null;
      for (const { top, to } of ways.values())
        if (!to.stuck && to.within[0] === spot.within[0] && top >= spot.top + spot.height - 1 && (!under || top < under.top)) under = { top, to };
      return Math.min(spot.height, Math.max(0, under ? under.top - seenAt(under.to) : tall - root.offsetHeight));
    };
    // What has gone stays drawn where it stood, fading as the items under it close up into its place; so does a picture
    // of what moved too far to be seen going.
    // A card goes so also with nothing under it to close up.
    if (glides.length || leaving.length || farewells.size || lost || [...gone.keys()].some(groundOf)) {
      for (const [item, spot] of leaving) gone.set(pictureOf(item), spot);
      if (gone.size) {
        went = [...gone.values()];
        const crossed = arriving.length > 0 || unfolded.length > 0 || [...gone.values()].some(spot => glides.some(([item]) => {
          const top = drawnFrom(item);
          return top < spot.top + spot.height - 1 && top + now.get(keysOf(item)[0]!)!.height > spot.top + 1;
        }));
        fadeOut(gone, spot => {
          const holder = spot.within.map(key => now.get(key)).find(each => each && getComputedStyle(each.item).position !== "static");
          if (!holder) return { place: root, top: spot.top, left: spot.left };
          const { item } = holder;
          return { place: item, top: spot.top - drawnFrom(item) - item.clientTop, left: spot.left - holder.left - item.clientLeft };
        }, fade, timing, crossed, closes);
        for (const item of unfolded) appear(item);
        // Putting them back in the list is no change to plan for.
        watcher.current?.takeRecords();
        for (const [item, colour] of farewells) flash(item, colour, true);
      }
    }
    carrying.current = lost && !owned ? carryBack(root, lost, timing, going && Math.abs(going.to - clampedTo) < 1 ? going : null,
      top => { seenScroll.current = hold.scrolled = top; }) : null;
    if (lost && !owned) stood.current = root.offsetHeight;
    if (holdLeft) {
      hold.waits.add(wait);
      hold.scrolled = scrollPosition(root);
      if (farewells.size) closeUpOnScroll(root);
    }
    // Arriving is two facts: it appears, which runs to its end whatever comes next, and it comes into its place, a move
    // like the glides that a later change takes over from where it is drawn.
    for (const item of arriving) {
      appear(item);
      const start = shift.get(item)!;
      if (start.by) move(moves, item, start, timing, since);
    }
    followDisclosure(leader, [...moves.values()].flatMap(({ animation, ground }) => ground ? [animation, ground] : [animation])
      .concat([...reveals.values()].flatMap(revealAnimations),
        [...root.querySelectorAll(`[${GONE}]`)].flatMap(pictures => pictures.getAnimations?.({ subtree: true }) ?? [])));
  };
  useLayoutEffect(() => {
    const root = box.current;
    committedDeps.current = deps;
    // A list not drawn now (an editor in its place) starts afresh when it is drawn again.
    if (!root) { forget(); return; }
    const host = keepsReading && !keeper.current ? scrollHostOf(root) : null;
    if (host instanceof HTMLElement) keeper.current = keepReading(host);
    if (watchesDrawing) {
      drainRecords();
      readContents(root, !!spots.current && canAnimate(root), !contentRooms.size);
    }
    changed(root);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  // Single owner for deciding whether a row changed height due to its own content (excluding self-owned height
  // animations inside it). Returns `null` when the row has no recorded baseline in `spots.current`.
  const itemContentResized = (item: HTMLElement, measuredHeight?: number): boolean | null => {
    const spot = spots.current?.get(keysOf(item)[0]!);
    if (!spot) return null;
    const height = measuredHeight ?? item.getBoundingClientRect().height;
    return Math.abs(height - spot.height - ownHeightChange(item, boxes.current)) >= 0.5;
  };
  // In a list that watches what is drawn (`watchesDrawing`), item additions/removals outside `deps` are watched on
  // structural containers only (`childList: true`, stopping at `[data-motion-key]` boundaries — never `subtree` or
  // `characterData` across regular items), while `[data-motion-content]` live sections watch `{ childList: true, subtree: true }`
  // (still without `characterData`) so content height changes run in the same microtask pass before layout.
  useEffect(() => {
    const root = box.current;
    if (!watchesDrawing || !root || typeof MutationObserver === "undefined") { disconnectMutation(); return; }
    if (mutationObserver.current?.root === root) return;
    disconnectMutation();
    const holdsItems = (node: Node) => node instanceof Element && (node.matches("[data-motion-key]") || !!node.querySelector("[data-motion-key]"));
    const observer = new MutationObserver((records) => {
      let addedItems = false, removedItems = false, outsideItem = false, insideContent = false;
      const redrawn = new Set<HTMLElement>();
      for (const record of records) {
        const nodes = [...record.addedNodes, ...record.removedNodes];
        if (nodes.length && nodes.every(isGone)) continue;
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          watchAdded(node);
          if (holdsItems(node)) addedItems = true;
        }
        if ([...record.removedNodes].some(holdsItems)) removedItems = true;
        const at = record.target instanceof Element ? record.target : record.target.parentElement;
        const content = !!at?.closest("[data-motion-content]");
        if (content) insideContent = true;
        const item = at?.closest<HTMLElement>("[data-motion-key]");
        if (!item || !root.contains(item)) outsideItem = true;
        else if (content) redrawn.add(item);
      }
      if (insideContent) readContents(root, canAnimate(root));
      if (addedItems) { changed(root); return; }
      if (!spots.current || !(removedItems || outsideItem || redrawn.size)) return;
      if (performance.now() - drawnAt.current < SETTLING_MS) { markDirty(root, "height"); return; }
      if (removedItems || outsideItem) { changed(root); return; }
      if (dirty.height) { markDirty(root, "height"); return; }
      for (const item of redrawn) if (itemContentResized(item) ?? true) { changed(root); return; }
    });
    watcher.current = observer;
    mutationObserver.current = { root, observer, containers: new WeakSet() };
    watchStructure(root);
    watchContentRoomsIn(root);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  // Single ResizeObserver on `root`, its first child, and (when `watchesDrawing` is set) the visible-window items
  // in `spots.current`, plus passive scroll-settle to refresh the visible window once scrolling stops.
  useEffect(() => {
    const root = box.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const first = root.firstElementChild;
    if (resizeObserver.current?.root === root) {
      if (resizeObserver.current.first !== first) {
        const prev = resizeObserver.current.first;
        if (prev && !(prev instanceof HTMLElement && resizeObserver.current.items.has(prev))) {
          resizeObserver.current.observer.unobserve(prev);
        }
        if (first && !(first instanceof HTMLElement && resizeObserver.current.items.has(first))) {
          resizeObserver.current.observer.observe(first);
        }
        resizeObserver.current.first = first;
      }
      syncObservedItems(spots.current);
      return;
    }
    disconnectResize();
    const items = new Set<HTMLElement>();
    const observer = new ResizeObserver((entries) => {
      const ro = resizeObserver.current;
      if (!ro || ro.root !== root) return;
      let rootHeightChanged = false, rootWidthChanged = false;
      const resizedItems: { item: HTMLElement; height: number }[] = [];
      for (const entry of entries) {
        const size = entrySize(entry);
        if (!size) continue;
        const target = entry.target;
        const wasHeight = observedHeights.get(target);
        const wasWidth = observedWidths.get(target);
        const hChanged = wasHeight !== undefined && Math.abs(wasHeight - size.height) >= 0.5;
        const wChanged = wasWidth !== undefined && Math.abs(wasWidth - size.width) >= 0.5;
        observedHeights.set(target, size.height);
        observedWidths.set(target, size.width);
        if (target === root) {
          if (hChanged) rootHeightChanged = true;
          if (wChanged) rootWidthChanged = true;
        } else if (watchesRef.current && target instanceof HTMLElement && ro.items.has(target)) {
          if (hChanged && !wChanged) resizedItems.push({ item: target, height: size.height });
        } else if (target === ro.first) {
          if (hChanged) rootHeightChanged = true;
          if (wChanged) rootWidthChanged = true;
        }
      }
      if (!spots.current || !(rootWidthChanged || rootHeightChanged || resizedItems.length)) return;
      const settling = !!resizedItems.length && (performance.now() - drawnAt.current < SETTLING_MS || dirty.height);
      if (!rootWidthChanged && !settling && !dirty.scroll
        && resizedItems.some(({ item, height }) => itemContentResized(item, height) ?? false)) {
        readContents(root, canAnimate(root));
        changed(root);
        return;
      }
      readResized(root);
      if (rootWidthChanged) markDirty(root, "width");
      else markDirty(root, resizedItems.length && !settling && dirty.scroll ? "scroll" : "height");
    });
    const scrollHost = scrollHostOf(root);
    const onScroll = () => {
      seenScroll.current = scrollPosition(root);
      if (!spots.current || dirty.height) return;
      markDirty(root, "scroll");
    };
    const onEnd = (event: TransitionEvent) => {
      if (event.propertyName === "height" && dirty.height) settle(root);
    };
    // A height the list moved itself has arrived, so it is read at the next frame rather than after the quiet wait: a
    // change right after is a move of its own, not part of that height.
    const onOwnSettled = (target: Element) => {
      if (!spots.current || !root.contains(target)) return;
      dirty.height = true;
      scheduleSettle(root, 0);
    };
    scrollHost.addEventListener("scroll", onScroll, { passive: true });
    // A part of the list that scrolls by itself (a tree in a card) moves its items too.
    root.addEventListener("scroll", onScroll, { capture: true, passive: true });
    root.addEventListener("transitionend", onEnd);
    root.addEventListener("transitioncancel", onEnd);
    ownHeightSettledListeners.add(onOwnSettled);
    observer.observe(root);
    if (first) observer.observe(first);
    resizeObserver.current = { root, first, items, observer, scrollHost, onScroll, onEnd, onOwnSettled };
    syncObservedItems(spots.current);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useLayoutEffect(() => {
    const listener = (tops: ReadonlyMap<HTMLElement, number>) => {
      const root = box.current;
      if (root && spots.current && [...tops.keys()].some(item => root.contains(item))) changed(root, tops);
    };
    letGoListeners.add(listener);
    return () => { letGoListeners.delete(listener); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Reset measured positions, observers, and animations on layout teardown (unmount or React `<Activity mode="hidden">`)
  // so rows that arrived or shifted while hidden take a fresh baseline on reveal with zero entrance or glide animation.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => forget, []);
}

/**
 * The shape a surface growing out of a button shows now: where it is, its corners, and how much of the button's
 * face shows over it. Each open and fold starts from the shape on screen, so a press during one turns it back from
 * where it is, never from the button or the surface at rest.
 */
type GrowShape = { rect: DOMRect; radius: string; face: number };
/** The button's face over each button's surface while it grows (`growOut`), and the fold under way (`growBack`). */
const faces = new WeakMap<Element, HTMLElement>();
const folds = new WeakMap<Element, { ghost: HTMLElement; face: HTMLElement; animation: Animation }>();
const opacityOf = (element: Element | undefined) => element?.isConnected ? Number(getComputedStyle(element).opacity) : 0;

/** The shape `button`'s surface shows now: its fold under way, or `surface` (the open one), or else the button itself. */
export function shapeOf(button: Element, surface?: Element): GrowShape {
  const fold = folds.get(button);
  const shown = fold?.ghost ?? surface;
  if (!shown) { const rect = button.getBoundingClientRect(); return { rect, radius: `${rect.height / 2}px`, face: 1 }; }
  const live = visualClipShape(shown);
  return {
    rect: live?.rect ?? shown.getBoundingClientRect(),
    radius: live?.radius ?? getComputedStyle(shown).borderRadius,
    face: opacityOf(fold?.face ?? faces.get(button)),
  };
}

/** The button drawn again over a surface growing out of it (its face, without what makes it a control), at `at`. */
function faceOf(button: Element, at: DOMRect, parent: Element, origin: DOMRect, opacity: number) {
  const face = parent.ownerDocument.createElement("div");
  face.className = button.className;
  face.innerHTML = button.innerHTML;
  face.setAttribute("aria-hidden", "true");
  Object.assign(face.style, { position: "absolute", left: `${at.left - origin.left}px`, top: `${at.top - origin.top}px`,
    width: `${at.width}px`, height: `${at.height}px`, margin: "0", pointerEvents: "none", opacity: `${opacity}` });
  parent.appendChild(face);
  return face;
}

/**
 * A surface growing out of the button that opened it: from the shape on screen (`shapeOf`: the button, or a fold
 * still under way), `surface` spreads to its laid-out box via `clipFramedBox` over --motion-slow, out, keeping crisp
 * 1px borders and rounded corners without per-frame layout. `content` stays laid out at its final size and is uncovered
 * by a matching `clip-path` inset on the same clock, so no divider or control overflows the surface edge; the button's
 * face fades over the first part. Under reduced motion the content only fades in.
 */
export function growOut(surface: HTMLElement, content: HTMLElement, button: Element) {
  const from = shapeOf(button);
  // Opened again while it was still folding back: the fold is over, and the surface goes on from where it was.
  endFold(button);
  if (!canAnimate(surface) || !canAnimate(content)) return;
  if (reducedMotion()) { content.animate([{ opacity: 0 }, { opacity: 1 }], { duration: duration("fast"), easing: easing("out") }); return; }
  const parent = surface.offsetParent ?? surface.parentElement!;
  // What is placed absolutely is placed from the parent's padding box.
  const outer = parent.getBoundingClientRect();
  const origin = new DOMRect(outer.left + parent.clientLeft, outer.top + parent.clientTop, outer.width, outer.height);
  stopClipBox(surface);
  const to = surface.getBoundingClientRect(), radius = getComputedStyle(surface).borderRadius;
  const slow = duration("slow"), out = easing("out");
  const fromR = formatRadii(parseRadii(from.radius)), toR = formatRadii(parseRadii(radius));
  clipFramedBox(surface, from.rect, to, { fromRadius: fromR, toRadius: toR, duration: slow, easing: out });
  const box = content.getBoundingClientRect();
  content.animate(
    [
      { clipPath: cutOut(from.rect, box, fromR), opacity: 0 },
      { opacity: 0, offset: 0.5 },
      { clipPath: cutOut(box, box, toR), opacity: 1 },
    ],
    { duration: slow, easing: out },
  );
  const face = faceOf(button, button.getBoundingClientRect(), parent, origin, from.face);
  faces.set(button, face);
  // Gone before what the surface holds shows (it would sit over the form's last button).
  void face.animate([{ opacity: from.face }, { opacity: 0 }], { duration: slow * 0.2 * from.face, easing: out, fill: "forwards" })
    .finished.then(() => face.remove(), () => face.remove());
}

/** Ends `button`'s fold now, if it is folding: its surface and face go and the button shows again. */
function endFold(button: Element) {
  const fold = folds.get(button);
  if (!fold) return;
  folds.delete(button);
  stopClipBox(fold.ghost);
  fold.animation.cancel();
  fold.ghost.remove();
  fold.face.remove();
  (button as HTMLElement).style.opacity = "";
}

/**
 * The reverse, once the surface is gone: from the shape it showed (`was`, `shapeOf` taken as it went; drawn like
 * `surface`) it folds back into the button via `clipFramedBox` over --motion-base, in-out, preserving crisp borders
 * and pill corners without per-frame layout, while the button's face fades back over the last part. The button itself
 * is unseen (still there to take the focus) until then. Nothing travels under reduced motion.
 */
export function growBack(was: GrowShape, surface: Element, button: HTMLElement) {
  endFold(button);
  const at = button.ownerDocument;
  if (reducedMotion() || !button.isConnected || typeof at.body.animate !== "function" || at.hidden) return;
  const to = button.getBoundingClientRect();
  if (!to.width || !was.rect.width || !was.rect.height) return;
  button.style.opacity = "0";
  const ghost = at.createElement("div");
  ghost.className = surface.className;
  ghost.setAttribute("aria-hidden", "true");
  ghost.dataset.growBack = "";
  const union = unionRect(was.rect, to);
  Object.assign(ghost.style, {
    position: "fixed",
    left: `${union.left}px`,
    top: `${union.top}px`,
    right: "auto",
    bottom: "auto",
    width: `${union.width}px`,
    height: `${union.height}px`,
    borderRadius: was.radius,
    pointerEvents: "none",
    zIndex: "var(--layer-popover)",
  });
  at.body.appendChild(ghost);
  const total = duration("base");
  const animation = clipFramedBox(ghost, was.rect, to, {
    fromRadius: was.radius,
    toRadius: `${to.height / 2}px`,
    duration: total,
    easing: easing("in-out"),
    fill: "both",
  });
  if (!animation) {
    ghost.remove();
    button.style.opacity = "";
    return;
  }
  const origin = new DOMRect(0, 0, 0, 0);
  const face = faceOf(button, to, at.body, origin, was.face);
  Object.assign(face.style, { position: "fixed", zIndex: "var(--layer-popover)" });
  // Shown once the surface is nearly the button again, sooner for a face that still showed.
  const hidden = total * 0.7 * (1 - was.face);
  face.animate([{ opacity: was.face }, { opacity: 1 }], { duration: total - hidden, delay: hidden, easing: easing("out"), fill: "both" });
  folds.set(button, { ghost, face, animation });
  // Ended early (endFold), it was cleaned up there; only the fold still under way lands.
  void animation.finished.then(() => { if (folds.get(button)?.animation === animation) endFold(button); }, () => {});
}
