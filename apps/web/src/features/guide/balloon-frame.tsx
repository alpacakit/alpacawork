import { useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { clipFramedBox, duration, easing, type BoxRect } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { windowOver } from "@/lib/escape-layer";
import type { GuideAlign, GuideSide } from "./guide-definition";

/** A part's box on the screen; `radius` is the part's own corner radius, for the ring drawn around it. */
export type Box = { left: number; top: number; width: number; height: number; radius?: string };
export type Placed = { target: Box; x: number; y: number; side: GuideSide; arrow: number };

const MARGIN = 8;
const GAP = 12;
const ARROW_ROOM = 16;
/** How far the ring is drawn outside its part: its offset and its line (ring-offset-2, ring-2). */
const RING = 4;
/** The room a part with no frame of its own gets between what it shows and the ring's offset. */
const ROOM = 4;
/** What is seen as itself, whatever it holds. */
const PICTURES = "svg, img, canvas, video, iframe, input, textarea, select";
/** How much of a part's top counts as its head: where a tall part is looked for when its middle is out of sight. */
const HEAD = 40;
const OPPOSITE: Record<GuideSide, GuideSide> = { top: "bottom", bottom: "top", left: "right", right: "left" };
const ACROSS: Record<GuideSide, GuideSide[]> = { top: ["right", "left"], bottom: ["right", "left"], left: ["top", "bottom"], right: ["top", "bottom"] };
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));

/** Button styles shared by guide balloons (inverted against bg-ink). */
export const BALLOON_PRIMARY = "pointer-events-auto border-raised bg-raised font-semibold text-ink hover:border-raised hover:bg-raised/85 hover:text-ink";
export const BALLOON_SECONDARY = "pointer-events-auto border-raised/40 bg-transparent text-raised hover:bg-raised/15";

/** Where a balloon stands on one side of its part, and how far it had to move away from it (`away`) to stand clear. */
type Standing = { x: number; y: number; side: GuideSide; away: number; inView: boolean };
const overlaps = (x: number, y: number, size: { width: number; height: number }, box: Box) =>
  x < box.left + box.width && x + size.width > box.left && y < box.top + box.height && y + size.height > box.top;

/**
 * A balloon of `size` on `side` of `target`, lined up with it as `align` says and kept inside the view along that side:
 * right by the target, then moved off each box of `clear` it would stand over, along the target where its arrow still
 * lands on it, else away from it, until it stands over none.
 */
function standing(target: Box, size: { width: number; height: number }, view: { width: number; height: number }, side: GuideSide, align: GuideAlign,
  clear: readonly Box[]): Standing {
  const middleX = target.left + target.width / 2, middleY = target.top + target.height / 2;
  const upright = side === "top" || side === "bottom";
  let x: number, y: number;
  if (upright) {
    const along = align === "start" ? target.left : align === "end" ? target.left + target.width - size.width : middleX - size.width / 2;
    x = clamp(along, MARGIN, view.width - size.width - MARGIN);
    y = side === "top" ? target.top - GAP - size.height : target.top + target.height + GAP;
  } else {
    const down = align === "start" ? target.top : align === "end" ? target.top + target.height - size.height : middleY - size.height / 2;
    y = clamp(down, MARGIN, view.height - size.height - MARGIN);
    x = side === "left" ? target.left - GAP - size.width : target.left + target.width + GAP;
  }
  const from = upright ? y : x;
  const over = (atX: number, atY: number) => clear.find(box => overlaps(atX, atY, size, box));
  // Along the target, as far as its arrow still lands on it: to one end of the box in its way or the other, the nearer.
  const along = (box: Box): number | null => {
    const [at, length, low, span, start, end, room] = upright
      ? [x, size.width, box.left, box.width, target.left, target.left + target.width, view.width]
      : [y, size.height, box.top, box.height, target.top, target.top + target.height, view.height];
    const reach = Math.min(2 * ARROW_ROOM, end - start);
    const fits = (each: number) => each >= MARGIN && each + length <= room - MARGIN && Math.min(each + length, end) - Math.max(each, start) >= reach
      && !(upright ? over(each, y) : over(x, each));
    const nearest = (places: number[]) => places.filter(fits).sort((a, b) => Math.abs(a - at) - Math.abs(b - at))[0] ?? null;
    // A gap from the box where there is room for one, else right against it.
    return nearest([low - GAP - length, low + span + GAP]) ?? nearest([low - length, low + span]);
  };
  // Each move takes it clear of one box it stood over: along the target where that is enough, else away from it, past
  // that box; so it is clear of them all within as many moves as there are boxes.
  for (let moves = 0; moves <= clear.length; moves++) {
    const box = over(x, y);
    if (!box) break;
    const slid = along(box);
    if (slid !== null) { if (upright) x = slid; else y = slid; break; }
    if (side === "top") y = box.top - GAP - size.height;
    else if (side === "bottom") y = box.top + box.height + GAP;
    else if (side === "left") x = box.left - GAP - size.width;
    else x = box.left + box.width + GAP;
  }
  const inView = side === "top" ? y >= MARGIN : side === "bottom" ? y + size.height <= view.height - MARGIN
    : side === "left" ? x >= MARGIN : x + size.width <= view.width - MARGIN;
  return { x, y, side, away: Math.abs((upright ? y : x) - from), inView: inView && !clear.some(box => overlaps(x, y, size, box)) };
}

/**
 * Where a balloon of `size` stands in a view of `view`, pointing at `target`: beside it, clear of every box of `clear`
 * (the parts whose content stays read), on the side where it stands nearest the target; the side asked for when it is
 * as near there as anywhere, then the opposite one, then either side across.
 */
export function placeBalloon(target: Box, size: { width: number; height: number }, view: { width: number; height: number }, asked: GuideSide,
  align: GuideAlign = "middle", clear: readonly Box[] = []): Placed {
  const sides = [asked, OPPOSITE[asked], ...ACROSS[asked]];
  const stands = (boxes: readonly Box[]) => sides.map(side => standing(target, size, view, side, align, boxes)).filter(each => each.inView)
    .reduce<Standing | null>((best, each) => best && best.away <= each.away ? best : each, null);
  const holds = (box: Box) => box.left <= target.left && box.top <= target.top
    && box.left + box.width >= target.left + target.width && box.top + box.height >= target.top + target.height;
  // Over the target's own edge only where the balloon leaves most of it seen (a conversation, not a button).
  const roomy = 2 * size.width <= target.width || 2 * size.height <= target.height;
  const stood = stands(clear) ?? stands(clear.filter(box => !holds(box))) ?? (roomy ? standing(target, size, view, asked, align, []) : null)
    ?? stands([]) ?? standing(target, size, view, asked, align, []);
  const x = clamp(stood.x, MARGIN, view.width - size.width - MARGIN), y = clamp(stood.y, MARGIN, view.height - size.height - MARGIN);
  const middleX = target.left + target.width / 2, middleY = target.top + target.height / 2;
  return stood.side === "top" || stood.side === "bottom"
    ? { target, x, y, side: stood.side, arrow: clamp(middleX - x, ARROW_ROOM, size.width - ARROW_ROOM) }
    : { target, x, y, side: stood.side, arrow: clamp(middleY - y, ARROW_ROOM, size.height - ARROW_ROOM) };
}

/**
 * The first element marked as `selector` that is seen: laid out and shown, and at its middle or at its head (a tall part
 * whose middle is below the fold) it (or what is in it) is what stands in front, so not scrolled out of its pane, under
 * a fixed heading or under another surface. The balloon and its ring take no press, so they never stand in front.
 */
export const shownPart = (selector: string): HTMLElement | null => shownParts(selector)[0] ?? null;

/** Whether `element` is laid out and shown: not hidden, and not on a surface put aside. */
export const laidOut = (element: Element) => !element.closest("[inert], [aria-hidden=true]")
  && (typeof element.checkVisibility !== "function" || element.checkVisibility({ visibilityProperty: true, opacityProperty: true }));

/** Every element marked as `selector` that is seen (shownPart). */
export function shownParts(selector: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(selector)].filter(element => {
    if (!laidOut(element)) return false;
    const box = element.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) return false;
    const across = box.left + box.width / 2;
    return [box.top + box.height / 2, box.top + Math.min(box.height, HEAD) / 2].some(down => inFront(element, across, down));
  });
}

/** The nearest box `element` (itself included) scrolls in: one that lets its content overflow and scroll. */
function scrollerOf(element: Element | null): HTMLElement | null {
  for (let at = element instanceof HTMLElement ? element : element?.parentElement ?? null; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (overflowY === "auto" || overflowY === "scroll") return at;
  }
  return null;
}

/**
 * Whether `element` (or what is in it) is what stands in front at this point of the screen. The guide's own buttons
 * are looked through: the balloon only points at what is there.
 */
const inFront = (element: Element, across: number, down: number) => {
  if (typeof document.elementsFromPoint !== "function") return false;
  const front = document.elementsFromPoint(across, down).find(each => !each.closest("[data-guide-balloon]"));
  return !!front && element.contains(front);
};

/**
 * Where what a pane scrolls is seen in it: its box, less the room it keeps clear at its ends for what stands over them
 * there (its scroll padding: the list's head, the input and its row over a detail's foot).
 */
function seenArea(pane: HTMLElement) {
  const box = pane.getBoundingClientRect(), room = getComputedStyle(pane);
  return { top: box.top + (parseFloat(room.scrollPaddingTop) || 0), bottom: box.bottom - (parseFloat(room.scrollPaddingBottom) || 0) };
}

/**
 * What of a part (`box`) is seen in the pane it scrolls in (`seen`, seenArea): the ring goes round that and the balloon
 * points at it, never over what stands at the pane's ends. All of the part where none of it is seen there.
 */
export function seenPart(box: Box, seen: { top: number; bottom: number }): Box {
  const top = Math.max(box.top, seen.top), bottom = Math.min(box.top + box.height, seen.bottom);
  return bottom > top ? { ...box, top, height: bottom - top } : box;
}

const SIDES = ["top", "right", "bottom", "left"] as const;
const borderOf = (style: CSSStyleDeclaration, side: typeof SIDES[number]) =>
  parseFloat(style.getPropertyValue?.(`border-${side}-width`) ?? "") || 0;
const unfilled = (color: string) => color === "transparent" || /[,/]\s*0\)$/.test(color);

/**
 * Whether `element` shows an edge of its own: a shadow, a border all round, a box it clips or scrolls in, or a fill
 * other than the one it stands on.
 */
function framed(element: Element, style: CSSStyleDeclaration): boolean {
  const shadow = style.getPropertyValue?.("box-shadow");
  if (shadow && shadow !== "none" || SIDES.every(side => borderOf(style, side) > 0)) return true;
  if (style.overflowY && style.overflowY !== "visible") return true;
  if (!style.backgroundColor || unfilled(style.backgroundColor)) return false;
  for (let at = element.parentElement; at; at = at.parentElement) {
    const under = getComputedStyle(at).backgroundColor;
    if (under && !unfilled(under)) return under !== style.backgroundColor;
  }
  return true;
}

/**
 * How much further out than its box the ring goes on each side of `element`, so that it never runs into what the
 * element shows: nothing round one with its own frame, whose padding is that room, and up to ROOM round one without,
 * wherever its words, pictures, framed boxes or lines come closer than that to its edge.
 */
function roomFor(element: Element) {
  const room = { top: 0, right: 0, bottom: 0, left: 0 };
  const own = getComputedStyle(element);
  if (framed(element, own)) return room;
  const box = element.getBoundingClientRect();
  const short = (rect: DOMRect) => ({ top: ROOM - (rect.top - box.top), right: ROOM - (box.right - rect.right),
    bottom: ROOM - (box.bottom - rect.bottom), left: ROOM - (rect.left - box.left) });
  const keep = (rect: DOMRect) => {
    if (!rect.width || !rect.height) return;
    const each = short(rect);
    for (const side of SIDES) room[side] = Math.max(room[side], Math.min(ROOM, each[side]));
  };
  const look = (parent: Element) => {
    for (const node of parent.childNodes) {
      if (node instanceof Text) {
        if (!node.data.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects?.() ?? []) keep(rect);
      } else if (node instanceof Element) {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
        if (style.display !== "contents") {
          const rect = node.getBoundingClientRect();
          // Nothing of what a box holds well inside the edges can reach them.
          if (rect.width <= 1 || rect.height <= 1 || Object.values(short(rect)).every(each => each <= 0)) continue;
          // A box with a line of its own (a divider between rows) reaches as far as the line does.
          if (node.matches(PICTURES) || framed(node, style) || SIDES.some(side => borderOf(style, side) > 0)) { keep(rect); continue; }
        }
        look(node);
      }
    }
  };
  look(element);
  // A line along a side is thinner than words: half the room keeps it apart without reaching over to what stands beyond.
  for (const side of SIDES) if (borderOf(own, side) > 0) room[side] = Math.max(room[side], ROOM / 2);
  return room;
}

/**
 * The inner edges of the box bordered at both sides that `element` fills from one side to the other (none otherwise):
 * a ring outside `element` would run along those borders.
 */
function filledFrame(element: Element): { left: number; right: number } | null {
  const own = element.getBoundingClientRect();
  for (let at = element.parentElement; at; at = at.parentElement) {
    const style = getComputedStyle(at), box = at.getBoundingClientRect();
    const borders = { left: borderOf(style, "left"), right: borderOf(style, "right") };
    const inner = { left: box.left + borders.left, right: box.right - borders.right };
    if (own.left - inner.left >= RING || inner.right - own.right >= RING) return null;
    if (borders.left && borders.right) return inner;
  }
  return null;
}

/**
 * What of a part is seen (`seen`) as the ring goes round it: out to the room its element needs (roomFor) on each side
 * that is the element's own, not cut off there, and never past the screen; inside the borders of a box it fills.
 */
function ringed(element: Element, seen: Box): Box {
  const own = boxOf(element), room = roomFor(element), frame = filledFrame(element);
  const whole = (at: number, edge: number) => Math.abs(at - edge) < 1;
  // One pixel clear of the border, then the ring's own width.
  const inside = RING + 1;
  const left = Math.max(seen.left - (whole(seen.left, own.left) ? room.left : 0), RING, frame ? frame.left + inside : RING);
  const top = Math.max(seen.top - (whole(seen.top, own.top) ? room.top : 0), RING);
  const right = Math.min(seen.left + seen.width + (whole(seen.left + seen.width, own.left + own.width) ? room.right : 0), innerWidth - RING,
    frame ? frame.right - inside : innerWidth);
  const bottom = Math.min(seen.top + seen.height + (whole(seen.top + seen.height, own.top + own.height) ? room.bottom : 0), innerHeight - RING);
  return { ...seen, left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/**
 * `element`'s box as seen: in the pane it scrolls in (seenPart; its whole box where it scrolls in none), less what
 * stands over it there (frontPart: a detail widened over the list), from its middle or its head, whichever is in front;
 * with the room round it that its ring needs (ringed).
 */
export function seenBoxOf(element: HTMLElement): Box {
  const pane = scrollerOf(element.parentElement), { borderRadius: radius, pointerEvents } = getComputedStyle(element);
  const box = { ...pane ? seenPart(boxOf(element), seenArea(pane)) : boxOf(element), radius };
  // A hit test passes through what takes no presses (a label's face in the input), so it cannot say what stands over it.
  if (pointerEvents === "none") return ringed(element, box);
  const across = box.left + box.width / 2, front = (x: number, y: number) => inFront(element, x, y);
  const down = [box.top + box.height / 2, box.top + Math.min(box.height, HEAD) / 2].find(y => front(across, y));
  return ringed(element, down === undefined ? box : { ...frontPart(box, { x: across, y: down }, front), radius });
}

/**
 * What of a part (`box`) stands in front (`front`), from a point of it that does (`from`): as far across and down from
 * that point, each way, as it still does, to the pixel; where something stands over it, kept the ring's own width
 * (RING) short of that.
 */
export function frontPart(box: Box, from: { x: number; y: number }, front: (x: number, y: number) => boolean): Box {
  const reach = (seen: number, edge: number, inFrontAt: (at: number) => boolean) => {
    const toward = edge > seen ? 1 : -1, last = edge - toward * 0.5;
    if (inFrontAt(last)) return edge;
    let hidden = last;
    while (Math.abs(hidden - seen) > 1) { const middle = (seen + hidden) / 2; if (inFrontAt(middle)) seen = middle; else hidden = middle; }
    const stop = toward > 0 ? Math.ceil(seen) : Math.floor(seen);
    return Math.abs(edge - stop) <= RING ? edge : stop - toward * RING;
  };
  const left = reach(from.x, box.left, x => front(x, from.y)), right = reach(from.x, box.left + box.width, x => front(x, from.y));
  const top = reach(from.y, box.top, y => front(from.x, y)), bottom = reach(from.y, box.top + box.height, y => front(from.x, y));
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/**
 * The first element marked as `selector` that is laid out and shown in a box it scrolls in, but out of sight there
 * (seenArea).
 */
export function outOfPane(selector: string): HTMLElement | null {
  for (const element of document.querySelectorAll<HTMLElement>(selector)) {
    if (!laidOut(element)) continue;
    const scroller = scrollerOf(element.parentElement);
    if (!scroller) continue;
    const box = element.getBoundingClientRect(), pane = seenArea(scroller);
    const kept = parseFloat(getComputedStyle(element).scrollMarginTop) || 0;
    const head = box.top + Math.min(box.height, HEAD) / 2;
    const seen = box.top >= pane.top + kept - 1 && head <= pane.bottom && inFront(element, box.left + box.width / 2, head);
    if (!seen || fitsIn(box.height, pane) && box.bottom > pane.bottom + 1) return element;
  }
  return null;
}

/** Brings `element` into what the box it scrolls in shows (seenArea): whole where it fits there, else from its head. */
export function bringIn(element: HTMLElement) {
  const pane = scrollerOf(element.parentElement);
  element.scrollIntoView({ block: bringInAt(element.getBoundingClientRect().height, pane ? seenArea(pane) : null) });
}

/** Whether a part of `height` fits whole in what its pane shows (`seen`, seenArea). */
const fitsIn = (height: number, seen: { top: number; bottom: number }) => height <= seen.bottom - seen.top;

/** Where a part of `height` is brought in its pane (`seen`, seenArea; none where it scrolls in none): whole where it fits, else from its head. */
export const bringInAt = (height: number, seen: { top: number; bottom: number } | null): ScrollLogicalPosition =>
  seen && !fitsIn(height, seen) ? "start" : "nearest";

/** The moves carrying a part now: those of what it stands in that come to an end. */
export function movesOf(element: Element): Animation[] {
  const moves: Animation[] = [];
  for (let box: Element | null = element; box; box = box.parentElement)
    moves.push(...(box.getAnimations?.() ?? []).filter(each => each.playState === "running" && Number.isFinite(Number(each.effect?.getComputedTiming().endTime))));
  return moves;
}

export const boxOf = (element: Element): Box => {
  const box = element.getBoundingClientRect();
  return { left: box.left, top: box.top, width: box.width, height: box.height };
};

export const samePlaced = (a: Placed | null | undefined, b: Placed | null) => a === b || !!a && !!b && a.x === b.x && a.y === b.y && a.side === b.side && a.arrow === b.arrow
  && a.target.left === b.target.left && a.target.top === b.target.top && a.target.width === b.target.width && a.target.height === b.target.height && a.target.radius === b.target.radius;

/**
 * While the balloon (at `balloon`, or none) stands over a box that scrolls, that box gets room at its end as tall as
 * the balloon reaches into it (`data-guide-room`, parts.css), so what the balloon covers can be scrolled out from under
 * it. Measured where the balloon is placed, not where it still is: a box it is moving clear of would grow under it, push
 * it further, and grow again. Returns the box that has the room now.
 */
export function keepRoom(before: HTMLElement | null, balloon: DOMRect | null): HTMLElement | null {
  const under = balloon && typeof document.elementsFromPoint === "function"
    ? scrollerOf(document.elementsFromPoint(balloon.left + balloon.width / 2, balloon.top + balloon.height / 2)
      .find(element => !element.closest("[data-guide-balloon]")) ?? null)
    : null;
  const room = under && balloon ? roomUnder(under.getBoundingClientRect(), balloon) : 0;
  if (before && (before !== under || !room)) { before.removeAttribute("data-guide-room"); before.style.removeProperty("--guide-room"); }
  if (!under || !room) return null;
  under.setAttribute("data-guide-room", "");
  under.style.setProperty("--guide-room", `${room}px`);
  return under;
}

/** The room a box needs at its end for what a balloon over it covers to be scrolled clear: from the balloon's top to the box's foot. */
export const roomUnder = (box: Pick<DOMRect, "top" | "bottom">, balloon: Pick<DOMRect, "top" | "bottom">) =>
  balloon.bottom > box.top && balloon.top < box.bottom ? Math.round(box.bottom - balloon.top) : 0;

/** What the person does on the page that may move it. */
const ACTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * Tracks a target element matching `selector`, scrolls it into view if outside its scroll pane (again when
 * what arrives later pushes it out, until the person moves the page),
 * places the balloon clear of `clear` selectors, reserves scroll room under the balloon, and keeps following
 * layout, scroll, resize, and animations until unmounted or paused.
 */
export function useBalloonPlacement({
  balloonRef,
  active,
  stepId,
  selector,
  side = "top",
  align,
  clear,
  isPaused,
  onMeasured,
}: {
  balloonRef: RefObject<HTMLDivElement | null>;
  active: boolean;
  stepId: string | null;
  selector: string | null;
  side?: GuideSide;
  align?: GuideAlign;
  clear?: readonly string[];
  isPaused?: () => boolean;
  onMeasured?: (placed: Placed | null, stepId: string | null) => void;
}): Placed | null {
  const [placement, setPlacement] = useState<(Placed & { step: string }) | null>(null);
  const latest = useRef({ clear, isPaused, onMeasured });
  latest.current = { clear, isPaused, onMeasured };

  useLayoutEffect(() => {
    if (!active || !selector || !stepId) {
      setPlacement(null);
      latest.current.onMeasured?.(null, null);
      return;
    }
    // Not looked at yet for this step: its first look is always kept, so a step whose part is not on the screen never
    // stands where the step before it stood.
    let last: Placed | null | undefined;
    // A part not wholly in its pane is brought into view, also as what arrives later pushes it out (a report landing
    // over it), until the person does something on the page themselves, or it cannot be brought in.
    let settled = false;
    const settle = () => { settled = true; };
    // The box the balloon stands over and scrolls (keepRoom).
    let roomed: HTMLElement | null = null;
    let over = false;
    const update = () => {
      if (over || latest.current.isPaused?.()) return;
      // While a popup or a dialog lies over the page no balloon stands over it, whatever its step points at.
      const covered = windowOver();
      let target = covered ? null : shownPart(selector);
      const away = settled || covered ? null : outOfPane(selector);
      // A part still being carried (a sheet sliding in) is neither pointed at nor scrolled to until it has arrived.
      const carried = away ?? target;
      const moves = carried ? movesOf(carried) : [];
      if (moves.length) { void Promise.allSettled(moves.map(each => each.finished)).then(update); return; }
      if (away) { bringIn(away); target = shownPart(selector); settled = outOfPane(selector) === away; }
      const own = balloonRef.current?.getBoundingClientRect();
      // Each part stood clear of is the one holding the part pointed at, else those of its kind seen beside it.
      const clearBoxes = target ? (latest.current.clear ?? []).flatMap(item => {
        const holder = target.closest(item);
        return (holder ? [holder] : shownParts(item)).map(boxOf);
      }) : [];
      const seen = target ? seenBoxOf(target) : null;
      const next = seen && own
        ? { ...placeBalloon(seen, { width: own.width, height: own.height }, { width: innerWidth, height: innerHeight }, side, align, clearBoxes), target: seen }
        : null;
      if (!samePlaced(last, next)) {
        last = next;
        setPlacement(next && { ...next, step: stepId });
      }
      latest.current.onMeasured?.(next, next ? stepId : null);
      roomed = keepRoom(roomed, next && own ? new DOMRect(next.x, next.y, own.width, own.height) : null);
    };
    update();
    // A part comes and goes with the data, and moves with layout and motion no event reports, so it is looked at again
    // a few times a second too.
    const timer = setInterval(update, 250);
    addEventListener("resize", update);
    addEventListener("scroll", update, true);
    for (const act of ACTS) addEventListener(act, settle, { capture: true, passive: true });
    document.addEventListener("visibilitychange", update);
    return () => {
      over = true;
      clearInterval(timer);
      removeEventListener("resize", update);
      removeEventListener("scroll", update, true);
      for (const act of ACTS) removeEventListener(act, settle, true);
      document.removeEventListener("visibilitychange", update);
      keepRoom(roomed, null);
    };
  }, [active, balloonRef, stepId, selector, side, align]);

  return placement && placement.step === stepId ? placement : null;
}

/** The quiet highlight ring around the active guide target, animated smoothly when moving between targets. */
export function GuideRing({ target }: { target: Box | null }) {
  const ringRef = useRef<HTMLDivElement>(null);
  const drawnRef = useRef<{ box: BoxRect; radius: string } | null>(null);
  useLayoutEffect(() => {
    const prev = drawnRef.current, radius = ringRef.current && getComputedStyle(ringRef.current).borderRadius;
    drawnRef.current = target && radius !== null ? { box: target, radius } : null;
    if (prev && target && ringRef.current && radius !== null) {
      clipFramedBox(ringRef.current, prev.box, target, {
        fromRadius: prev.radius,
        toRadius: radius,
        duration: duration("fast"),
        easing: easing("in-out"),
      });
    }
  }, [target?.left, target?.top, target?.width, target?.height, target?.radius]);
  if (!target) return null;
  return <div ref={ringRef} aria-hidden="true" data-guide-ring
    className="pointer-events-none fixed z-(--layer-guide) rounded-control ring-2 ring-turn ring-offset-2 ring-offset-bg"
    // The part's own corners, so the gap stays even all round; a part drawn without any keeps the control's.
    style={{ left: target.left, top: target.top, width: target.width, height: target.height, borderRadius: target.radius === "0px" ? undefined : target.radius }} />;
}

/** A balloon's × : muted on the balloon's ink, and pressable although the balloon lets presses through. */
export function BalloonClose(props: Omit<ComponentProps<typeof Button>, "variant" | "size" | "className" | "children">) {
  return <Button variant="quiet" size="icon" {...props} className="pointer-events-auto text-raised/60 hover:bg-raised/15 hover:text-raised">
    <Icon name="close" className="size-3.5" />
  </Button>;
}

/** Inverted guide balloon surface with an optional directional arrow pointing at the anchored target. */
export function BalloonSurface({ placed, children, className }: { placed: Placed | null; children: ReactNode; className?: string }) {
  const side = placed?.side ?? "top";
  const arrow: CSSProperties | null = placed
    ? side === "top" ? { top: "100%", left: placed.arrow }
    : side === "bottom" ? { bottom: "100%", left: placed.arrow }
    : side === "left" ? { left: "100%", top: placed.arrow }
    : { right: "100%", top: placed.arrow }
    : null;
  return <div role="status" className={cn("relative rounded-box bg-ink py-2 pr-1 pl-3 text-raised shadow-float", className)}>
    {arrow && <i aria-hidden="true" style={arrow} className={cn("absolute size-3 rotate-45 bg-ink",
      side === "top" || side === "bottom" ? "-translate-x-1/2" : "-translate-y-1/2",
      side === "top" ? "-translate-y-1/2" : side === "bottom" ? "translate-y-1/2" : side === "left" ? "-translate-x-1/2" : "translate-x-1/2")} />}
    {children}
  </div>;
}
