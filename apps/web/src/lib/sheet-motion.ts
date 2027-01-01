import { duration, easing, reducedMotion, stillCopy } from './motion';
import { FLICK, letGo, type SheetPress } from './sheet-press';

const screenHeight = () => innerHeight;
export const SHEET_SHARE_RANGE = [0.25, 0.85] as const;

/** One owner of a sheet's drawn height, return and departure. Coordinates grow upwards from its bottom edge (`foot`). */
export function sheetMotion(el: HTMLElement, { most = screenHeight, stand = screenHeight, foot = screenHeight }: {
  most?: () => number; stand?: () => number | null; foot?: () => number;
} = {}) {
  let settling: Animation | undefined;
  let held: { size: number; standing: number; scrolls: HTMLElement[] } | undefined;
  const shift = (height: number) => (held?.size ?? most()) - height;
  const shown = () => foot() - el.getBoundingClientRect().top;
  // Held, the sheet is its own layer (will-change), moved by the compositor: at a fraction of a screen pixel its one-pixel
  // top edge would be shared between two pixel rows and fade out. It moves by whole screen pixels, so the edge stays one
  // row, as it is at rest.
  const follow = (height: number) => {
    const pixel = devicePixelRatio || 1;
    el.style.transform = `translateY(${Math.round(shift(height) * pixel) / pixel}px)`;
  };
  // `fit` is asked once the sheet is no longer held, so it can read the sheet as it stands.
  const release = (fit: () => number | null) => {
    settling?.cancel(); settling = undefined;
    delete el.dataset.sheetHeld;
    const height = fit();
    el.style.height = height === null ? "" : `${Math.round(height)}px`;
    el.style.transform = '';
    // With the temporary room gone, the scrollport clamps its current position to the new bounds.
    el.style.removeProperty('--sheet-scroll-room');
    for (const port of held?.scrolls ?? []) delete port.dataset.sheetScrollHeld;
    held = undefined;
  };
  // `rest`: the height it is on its way to, which what it shows may be put back where it was read for: there is room then.
  const hold = (height: number, rest?: number) => {
    settling = undefined;
    el.getAnimations().forEach(animation => animation.cancel());
    const standing = held?.standing ?? Math.min(rest ?? Infinity, el.getBoundingClientRect().height);
    const scrolls = held?.scrolls ?? [...el.querySelectorAll<HTMLElement>('[data-sheet-scroll]')].filter(port => rest !== undefined || port.scrollTop > 0);
    if (!held) {
      for (const port of scrolls) port.dataset.sheetScrollHeld = '';
    }
    const makeRoom = (height: number) => {
      if (scrolls.length) el.style.setProperty('--sheet-scroll-room', `${Math.max(0, height - standing)}px`);
    };
    const requested = most();
    el.dataset.sheetHeld = '';
    el.style.height = `${requested}px`;
    // Reserve enough scroll range before the measurement can lay out the taller frame.
    makeRoom(requested);
    // The frame can be shorter than the requested height when CSS reserves room for surrounding chrome.
    const size = el.getBoundingClientRect().height;
    held = { size, standing, scrolls };
    if (size !== requested) makeRoom(size);
    follow(height);
    return size;
  };
  const settle = (height: number, then: () => void = () => {}, fit: () => number | null = () => height, speed?: number) => {
    if (reducedMotion() || typeof el.animate !== 'function') {
      release(fit);
      then();
      return;
    }
    const from = shown();
    const size = hold(from, height);
    const target = Math.min(height, size);
    const distance = target - from;
    const motion = el.animate([{ transform: el.style.transform }, { transform: `translateY(${shift(target)}px)` }],
      { ...letGo(distance, speed === undefined ? undefined : Math.sign(distance) * speed), fill: 'forwards' });
    settling = motion;
    void motion.finished.then(() => {
      motion.cancel();
      if (settling !== motion) return;
      release(fit);
      then();
    }, () => {});
  };
  /** Goes from where it is drawn to the height of what it shows now, in place of what it was moving for. */
  const turn = (height: number, speed?: number) => { held = undefined; settle(height, undefined, stand, speed); };
  return { shown, most, foot, hold, follow, settle, turn, settling: () => !!settling,
    stop: () => release(stand),
  };
}

/** Shared timing for a sheet's slide away: carried at the finger's speed when swiped, otherwise the base departure curve. */
export function sheetDepartureTiming(distance: number, speed?: number) {
  if (reducedMotion()) return { duration: duration('fast'), easing: easing('out') };
  return speed === undefined ? { duration: duration('base'), easing: easing('in') } : letGo(distance, -speed);
}

/** A sheet's way off the screen's foot from where it is drawn now. */
function departure(el: HTMLElement, speed?: number) {
  const style = getComputedStyle(el), from = style.transform, opacity = style.opacity;
  const below = Number.parseFloat(style.bottom) || 0;
  const left = innerHeight - el.getBoundingClientRect().top;
  const frames = reducedMotion() ? [{ opacity }, { opacity: 0 }]
    : [{ transform: from === 'none' ? 'translateY(0)' : from }, { transform: `translateY(calc(100% + ${below}px))` }];
  return { frames, timing: { ...sheetDepartureTiming(left, speed), fill: 'forwards' as const } };
}

/**
 * Starts a sheet let go to be closed on its way at once, on the live sheet: closing it takes long enough to hold back
 * the frames a picture of it (`leaveSheet`, which takes this fall over) would start in. Null where nothing is moved.
 */
export function fallSheet(el: HTMLElement, speed?: number) {
  if (typeof el.animate !== 'function' || document.hidden || reducedMotion()) return null;
  const way = departure(el, speed), asked = document.timeline?.currentTime ?? null;
  return { ...way, asked, motion: el.animate(way.frames, way.timing) };
}

/**
 * The live sheet closes immediately; an inert copy completes the same departure for both surfaces. `unname` takes from
 * the copy what makes the surfaces it carries findable.
 */
export function leaveSheet(el: HTMLElement, speed?: number, unname?: (copy: HTMLElement) => void,
  fall?: ReturnType<typeof fallSheet>) {
  if (!el.isConnected || typeof el.animate !== 'function' || document.hidden) return;
  // A fall goes on from the same start: the live sheet's place read now is as old as the last frame the page drew, while
  // the screen has gone on moving it. The screen may be moving it before the page is told its start; when it was asked
  // for is never later than that, so the copy is not drawn higher than the sheet was. One called off has no start.
  const start = fall && fall.motion.playState !== 'idle' ? fall.motion.startTime ?? fall.asked : null;
  // Read the original and its motion tokens before appending the picture invalidates page style.
  const { frames, timing } = start === null ? departure(el, speed) : fall!;
  const { copy: ghost, place, remove } = stillCopy(el);
  // These identify live surfaces, including in document-wide :has selectors. The copy is only their picture.
  ghost.removeAttribute('data-sheet');
  ghost.removeAttribute('data-coordinator-panel');
  unname?.(ghost);
  // React removes the live sheet in this commit. Removing its focused control can flush layout;
  // attach the picture afterwards, before the next paint, so that flush does not lay out both trees.
  queueMicrotask(() => {
    place();
    const motion = ghost.animate(frames, timing);
    if (start !== null) motion.startTime = start;
    void motion.finished.then(remove, remove);
  });
}

/** How far a slow pull must have gone to close a sheet, so that one standing at its least is not closed by a nudge. */
const LET_GO = 48;

/** Where a sheet let go goes: whole, away, or resting at a height between (px from the screen's foot). */
export type SheetLanding = { to: "whole" } | { to: "away" } | { to: "rest"; height: number };

/**
 * Where a sheet let go at `height` (px tall, taken from `from`) at `speed` (px/ms, up is positive) goes, one rule for
 * every sheet: carried on by the finger's speed a little, it goes whole near the screen's top or on a clear flick up,
 * away on a clear flick down or under the least it can stand at (and a nudge's room under where it was taken from),
 * else it rests where it comes to. `rests`: the least and most it may stand at below whole; a surface that is whole
 * or nothing (a phone's diff) has none, and where a sheet would rest, it goes away.
 */
export function sheetLanding({ height, from, speed, screen, rests }: {
  height: number; from: number; speed: number; screen: number; rests: readonly [number, number] | null;
}): SheetLanding {
  const projected = height + speed * 160;
  if (speed > FLICK || projected >= screen * 0.9) return { to: "whole" };
  if (!rests || speed < -FLICK || projected <= Math.min(rests[0], from - LET_GO)) return { to: "away" };
  return { to: "rest", height: Math.min(rests[1], Math.max(rests[0], projected)) };
}

/**
 * A press on a sheet (sheet-press) as its hand: it follows the finger (expandable sheets give way slowly past the top;
 * fixed-height sheets with `rests: null` accept only downward pulls and stop cleanly at `most()`), and let go it goes
 * where sheetLanding says (`land`, with the finger's speed); a press taken back (a second finger, the browser) puts it
 * back where it stood (`stand`), then does what the sheet does back at rest (`rested`). `pull`: a press from what the
 * sheet shows rather than its grip.
 */
export function sheetHand(motion: ReturnType<typeof sheetMotion>, { pull, stand, rests, land, rested = () => {} }: {
  pull: boolean; stand: () => number | null; rests: null | ((from: number) => readonly [number, number] | null);
  land: (landing: SheetLanding, speed: number, from: number) => void;
  rested?: () => void;
}): SheetPress {
  const dismissOnly = rests === null;
  return {
    pull,
    downOnly: dismissOnly,
    take: () => {
      // The pointer reports viewport coordinates. Keep the original edge in that space
      // when browser chrome or orientation changes the distance from the bottom.
      const top = motion.foot() - motion.shown();
      let rise = 0;
      const from = () => motion.foot() - top;
      const height = () => {
        const max = motion.most();
        const raw = from() + rise;
        if (raw > max) return dismissOnly ? max : max + (raw - max) / 4;
        return Math.max(0, raw);
      };
      const resize = () => motion.hold(height());
      motion.hold(from());
      addEventListener("resize", resize);
      return {
        follow: (next) => {
          rise = next;
          motion.follow(height());
        },
        release: (speed) => {
          removeEventListener("resize", resize);
          const start = from();
          if (speed === undefined) return motion.settle(stand() ?? start, rested, stand);
          land(sheetLanding({ height: height(), from: start, speed, screen: motion.most(), rests: rests ? rests(start) : null }), speed, start);
        },
      };
    },
  };
}
