import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Sentences } from "@/components/ui/sentences";
import { cn } from "@/lib/utils";
import { clipFramedBox, duration, easing, type BoxRect } from "@/lib/motion";
import { useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { giveFocusBack } from "@/lib/focus-return";
import { showHowReach, useShowHow } from "@/lib/show-how";
import { notify } from "@/lib/notify";
import { useDeviceValue } from "@/lib/device-storage";
import { closeGuide, going, guideStages, moveGuide, putAway, type GoingStage } from "./guide-state";
import { PARTS, SCREENS, shownAgainAt, stepsLeft, type GuideAlign, type GuideEntry, type GuideFacts, type GuideScreen, type GuideSide } from "./guide-definition";
import { RolesPicture } from "./RolesPicture";
import { PhoneSwipePicture } from "./PhoneSwipePicture";
import { useGoingGuide, useGuide, useGuideScreen, useGuideStart } from "./use-guide";

/**
 * Says that the computer's guide is over when it is read to its end: it never just stops showing (no other guide is
 * ever over by being read: SCREENS). Said once, where the person read its last step: on a computer's screen (`shown`),
 * saw it going and then read to its end (whichever tab stored that), and is the window they are working in. Closed by
 * hand, the close mark says so itself, there alone.
 */
function useOverNotice(shown: boolean) {
  const { t } = useTranslation("tree");
  const stage = useDeviceValue(guideStages.computer);
  const was = useRef(stage);
  useEffect(() => {
    const before = was.current;
    was.current = stage;
    if (stage?.stage === "done" && stage.read && going(before) && shown && document.hasFocus())
      notify.info(t("guide.over", shownAgainAt(t as TFunction)), { id: "guide-closed" });
  }, [stage]);
}

function GuideExitDialog({ screen, dismiss, returnFocus }: { screen: GuideScreen; dismiss: () => void; returnFocus: () => void }) {
  const { t } = useTranslation("tree");
  const continueButton = useRef<HTMLButtonElement>(null);
  const canRestart = screen === "computer";
  const endTutorial = () => {
    const before = going(guideStages[screen].get());
    dismiss();
    if (!before) return;
    closeGuide(screen);
    notify.info(SCREENS[screen].closed(t as TFunction),
      { id: "guide-closed", action: { label: t("guide.reopen"), run: () => { moveGuide(screen, { stage: "done" }, before); notify.hide("guide-closed"); } } });
  };
  return <Dialog open onOpenChange={open => { if (!open) dismiss(); }}>
    <DialogContent {...(canRestart ? {} : { "aria-describedby": undefined })}
      onOpenAutoFocus={event => {
        event.preventDefault();
        continueButton.current?.focus();
      }}
      onCloseAutoFocus={event => {
        if (!going(guideStages[screen].get())) return;
        event.preventDefault();
        returnFocus();
      }}>
      <DialogHeading title={t("guide.confirmExitTitle")}
        description={canRestart ? t("guide.confirmExitDescription", shownAgainAt(t as TFunction)) : undefined} />
      <DialogBody>
        <DialogFooter className="mt-2 flex-wrap narrow:mt-2">
          <Button variant="outline" onClick={endTutorial}>{t("guide.end")}</Button>
          <DialogClose asChild><Button ref={continueButton}>{t("guide.continue")}</Button></DialogClose>
        </DialogFooter>
      </DialogBody>
    </DialogContent>
  </Dialog>;
}

type Box = { left: number; top: number; width: number; height: number };
type Placed = { target: Box; x: number; y: number; side: GuideSide; arrow: number };
const MARGIN = 8, GAP = 12, ARROW_ROOM = 16;
/** How far the ring is drawn outside its part: its offset and its line (ring-offset-2, ring-2). */
const RING = 4;
/** How long a balloon stands before the motion of its step (`show`) begins: its words are read first. */
const SHOW_AFTER_MS = 1000;
/** How much of a part's top counts as its head: where a tall part is looked for when its middle is out of sight. */
const HEAD = 40;
const OPPOSITE: Record<GuideSide, GuideSide> = { top: "bottom", bottom: "top", left: "right", right: "left" };
const ACROSS: Record<GuideSide, GuideSide[]> = { top: ["right", "left"], bottom: ["right", "left"], left: ["top", "bottom"], right: ["top", "bottom"] };
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));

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
 * as near there as anywhere, then the opposite one, then either side across. Lined up with the target as `align` says,
 * kept inside the view whatever happens, its arrow on the target's middle. With no side to stand clear on, it stands
 * clear of the boxes the target is not in (a detail taking the whole screen holds the target: it stands by the target
 * alone, never pushed back over the very part it points at); with none of those either (a conversation taking all the
 * room over the input), it stands on the asked side as far as the view lets it, over the target's own edge rather than
 * over a part it was told to keep clear, where it leaves most of the target seen; over a target it would hide (a
 * button), it stands by the target alone, as with a detail taking the whole screen.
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
const shownPart = (selector: string): HTMLElement | null => shownParts(selector)[0] ?? null;
/** Every element marked as `selector` that is seen (shownPart). */
function shownParts(selector: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(selector)].filter(element => {
    if (element.closest("[inert], [aria-hidden=true]")) return false;
    if (typeof element.checkVisibility === "function" && !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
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
/**
 * `element`'s box as seen: in the pane it scrolls in (seenPart; its whole box where it scrolls in none), less what
 * stands over it there (frontPart: a detail widened over the list), from its middle or its head, whichever is in front.
 */
function seenBoxOf(element: HTMLElement): Box {
  const pane = scrollerOf(element.parentElement);
  const box = pane ? seenPart(boxOf(element), seenArea(pane)) : boxOf(element);
  const across = box.left + box.width / 2, front = (x: number, y: number) => inFront(element, x, y);
  const down = [box.top + box.height / 2, box.top + Math.min(box.height, HEAD) / 2].find(y => front(across, y));
  return down === undefined ? box : frontPart(box, { x: across, y: down }, front);
}
/**
 * What of a part (`box`) stands in front (`front`), from a point of it that does (`from`): as far across and down from
 * that point, each way, as it still does, to the pixel; where something stands over it, kept the ring's own width
 * (RING) short of that. The ring goes round that and the balloon points at it, never over a surface lying over the rest
 * of the part.
 */
export function frontPart(box: Box, from: { x: number; y: number }, front: (x: number, y: number) => boolean): Box {
  // The edge of what is in front between a point in front (`seen`) and the box's edge (`edge`): the box's own where
  // no more than the ring's width of it is hidden (a neighbour touching it, a frame drawn over its border), else where
  // it stops being in front.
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
 * (seenArea): its head scrolled out of it, within the room the part keeps clear at its top for what stays there (its
 * scroll margin: a heading that stays at the top takes no press, so it is not seen by what stands in front), or not in
 * front; or, where it would fit there whole, reaching past its end. A part to bring into view; one taller than that is
 * left where the person has it while its head is seen.
 */
function outOfPane(selector: string): HTMLElement | null {
  for (const element of document.querySelectorAll<HTMLElement>(selector)) {
    if (element.closest("[inert], [aria-hidden=true]")) continue;
    if (typeof element.checkVisibility === "function" && !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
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
function bringIn(element: HTMLElement) {
  const pane = scrollerOf(element.parentElement);
  element.scrollIntoView({ block: bringInAt(element.getBoundingClientRect().height, pane ? seenArea(pane) : null) });
}
/** Whether a part of `height` fits whole in what its pane shows (`seen`, seenArea). */
const fitsIn = (height: number, seen: { top: number; bottom: number }) => height <= seen.bottom - seen.top;
/** Where a part of `height` is brought in its pane (`seen`, seenArea; none where it scrolls in none): whole where it fits, else from its head. */
export const bringInAt = (height: number, seen: { top: number; bottom: number } | null): ScrollLogicalPosition =>
  seen && !fitsIn(height, seen) ? "start" : "nearest";
/** The moves carrying a part now: those of what it stands in that come to an end. */
function movesOf(element: Element): Animation[] {
  const moves: Animation[] = [];
  for (let box: Element | null = element; box; box = box.parentElement)
    moves.push(...(box.getAnimations?.() ?? []).filter(each => each.playState === "running" && Number.isFinite(Number(each.effect?.getComputedTiming().endTime))));
  return moves;
}
const boxOf = (element: Element): Box => {
  const box = element.getBoundingClientRect();
  return { left: box.left, top: box.top, width: box.width, height: box.height };
};
const same = (a: Placed | null | undefined, b: Placed | null) => a === b || !!a && !!b && a.x === b.x && a.y === b.y && a.side === b.side && a.arrow === b.arrow
  && a.target.left === b.target.left && a.target.top === b.target.top && a.target.width === b.target.width && a.target.height === b.target.height;

/**
 * The guide's balloon, put once on the page: for the step that holds now (guide-definition.ts), beside the part it
 * names, with an arrow to it and a quiet ring round it. Nothing covers the page and nothing is held: only its buttons
 * take a press, so what is under the balloon stays pressable. It follows the part as the window is resized, scrolled or
 * redrawn, and is not drawn while that part is not seen or another dialog is over the page. Read out as a status;
 * focus returns to it when its exit confirmation is dismissed. It also starts the guide (useGuideStart), stores the
 * stage as it moves (useGuideStage) and says when it is over (useOverNotice); while no guide goes on, nothing else is read for it.
 */
export function GuideBalloon() {
  useGuideStart();
  // Each screen draws its own guide alone (useGuideScreen); one begun on another screen keeps its stage for it.
  const screen = useGuideScreen();
  const stage = useGoingGuide(screen ?? "computer");
  useOverNotice(screen === "computer");
  // With no step left to say, nothing is read for it (stepsLeft).
  return stage && screen && stepsLeft(screen, stage.seen).length > 0 && <GoingBalloon key={screen} screen={screen} stage={stage} />;
}

function GoingBalloon({ screen, stage }: { screen: GuideScreen; stage: GoingStage }) {
  const reads = useMemo(() => new Set(stepsLeft(screen, stage.seen).flatMap(entry => entry.reads ?? [])), [screen, stage]);
  const [placement, setPlaced] = useState<(Placed & { step: string; restoreFocus: boolean }) | null>(null);
  const { entry, again, acknowledge, facts } = useGuide(screen, stage, reads, placement?.step ?? null);
  const placed = placement && placement.step === entry?.id ? placement : null;
  const dialog = useDialogStore((state) => state.dialog);
  const part = entry?.part && !(dialog && dialog.kind !== "input") ? PARTS[entry.part] : null;
  const balloon = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const prevTargetRef = useRef<BoxRect | null>(null);
  const [confirmExit, setConfirmExit] = useState(false);
  const returnToGuide = useRef(false);
  const covered = useRef(false);
  // Keep the balloon in place behind its own dialog, which makes the target temporarily unavailable to hit testing.
  useLayoutEffect(() => { covered.current = confirmExit; }, [confirmExit]);
  // Return focus only after the position check has found a visible target since the dialog closed.
  useLayoutEffect(() => {
    if (!placed?.restoreFocus || !returnToGuide.current || confirmExit) return;
    const close = balloon.current?.querySelector<HTMLButtonElement>("[data-guide-close]");
    if (!close) return;
    returnToGuide.current = false;
    giveFocusBack([close]);
  }, [confirmExit, placed]);
  // While the step's motion plays (useShowStep), the balloon and its ring stay where they stood.
  const showing = useShowStep(entry ?? null, placed !== null && !confirmExit);
  useLayoutEffect(() => {
    if (!part || !entry) { setPlaced(null); return; }
    // Not looked at yet for this step: its first look is always kept, so a step whose part is not on the screen never
    // stands where the step before it stood.
    let last: Placed | null | undefined;
    // A part not wholly in its pane is brought into view once, when its step begins and the part is there; after that
    // the person scrolls.
    let settled = false;
    // The box the balloon stands over and scrolls (its room, below).
    let roomed: HTMLElement | null = null;
    // A part still on its way in (the sheet rising) is stood beside once it rests.
    let over = false;
    const update = () => {
      if (showing.current || covered.current || over) return;
      let target = shownPart(part);
      const moves = target ? movesOf(target) : [];
      if (moves.length) { void Promise.allSettled(moves.map(each => each.finished)).then(update); return; }
      if (!settled) {
        const away = outOfPane(part);
        if (away) { bringIn(away); target = shownPart(part); }
        settled = !!away || !!target;
      }
      const own = balloon.current?.getBoundingClientRect();
      // Each part stood clear of is the one holding the part pointed at, else those of its kind seen beside it.
      const clear = target ? (entry.clear ?? []).flatMap(name => {
        const holder = target.closest(PARTS[name]);
        return (holder ? [holder] : shownParts(PARTS[name])).map(boxOf);
      }) : [];
      // It stands clear of all the step's motion may take its part through (as far as the sheet grows or shrinks), its
      // ring on the part.
      const seen = target ? seenBoxOf(target) : null, reach = entry.show ? showHowReach(entry.show) : 0;
      const next = seen && own ? { ...placeBalloon({ ...seen, top: seen.top - reach, height: seen.height + 2 * reach }, { width: own.width, height: own.height },
        { width: innerWidth, height: innerHeight }, entry.side ?? "top", entry.align, clear), target: seen } : null;
      const restoreFocus = next !== null && returnToGuide.current;
      if (!same(last, next) || restoreFocus) {
        last = next;
        setPlaced(next && { ...next, step: entry.id, restoreFocus });
      }
      roomed = keepRoom(roomed, next && own ? own : null);
    };
    update();
    // A part comes and goes with the data, and moves with layout and motion no event reports, so it is looked at again
    // a few times a second too.
    const timer = setInterval(update, 250);
    addEventListener("resize", update);
    addEventListener("scroll", update, true);
    document.addEventListener("visibilitychange", update);
    return () => {
      over = true;
      clearInterval(timer); removeEventListener("resize", update); removeEventListener("scroll", update, true);
      document.removeEventListener("visibilitychange", update);
      keepRoom(roomed, null);
    };
  }, [part, entry?.id, entry?.side, entry?.align]);
  const ringTarget = entry && part && placed ? placed.target : null;
  useLayoutEffect(() => {
    const prev = prevTargetRef.current;
    prevTargetRef.current = ringTarget;
    if (prev && ringTarget && ringRef.current) {
      const radius = getComputedStyle(ringRef.current).borderRadius;
      clipFramedBox(ringRef.current, prev, ringTarget, {
        fromRadius: radius,
        toRadius: radius,
        duration: duration("fast"),
        easing: easing("in-out"),
      });
    }
  }, [ringTarget?.left, ringTarget?.top, ringTarget?.width, ringTarget?.height]);
  return createPortal(<>
    {entry && part && <>
      {placed && <div ref={ringRef} aria-hidden="true" data-guide-ring className="pointer-events-none fixed z-(--layer-guide) rounded-md ring-2 ring-turn ring-offset-2 ring-offset-bg"
        style={{ left: placed.target.left, top: placed.target.top, width: placed.target.width, height: placed.target.height }} />}
      <div ref={balloon} data-guide-balloon={entry.id} data-guide-again={again || undefined} data-guide-side={placed?.side}
        className={cn("pointer-events-none fixed z-(--layer-guide) w-max max-w-[min(31rem,calc(100vw-16px))]", !placed && "invisible")}
        style={placed ? { left: placed.x, top: placed.y } : { left: 0, top: 0 }}>
        <BalloonBody screen={screen} entry={entry} facts={facts} again={again} acknowledge={acknowledge} placed={placed}
          onExit={() => setConfirmExit(true)} />
      </div>
    </>}
    {confirmExit && <GuideExitDialog screen={screen} dismiss={() => setConfirmExit(false)} returnFocus={() => { returnToGuide.current = true; }} />}
  </>, document.body);
}

/**
 * The motion of a step with one (`show`), played by its part's owner (show-how) a moment after its balloon stands and
 * the owner offers it (a finger lifted, the part able to do it again: offerWhileFree): once each time the balloon stands
 * on a card, stopped or not. Stopped when the balloon goes, the step changes or another card is opened. Returns whether
 * it plays now.
 */
function useShowStep(entry: GuideEntry | null, standing: boolean) {
  const showing = useRef(false);
  const card = useViewStore((state) => state.selected);
  const kind = entry?.show;
  const offered = useShowHow((state) => !!kind && !!state[kind]);
  // The standing it was played in: the step, on the card; none while no balloon with a motion stands.
  const key = kind && standing ? `${entry!.id}:${card ?? ""}` : null;
  const played = useRef<string | null>(null);
  useEffect(() => {
    if (!key) { played.current = null; return; }
    if (!offered || played.current === key) return;
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      const play = useShowHow.getState()[kind!];
      if (!play) return;
      played.current = key;
      showing.current = true;
      stop = play(() => { showing.current = false; });
    }, SHOW_AFTER_MS);
    return () => { clearTimeout(timer); stop?.(); showing.current = false; };
  }, [key, offered]);
  return showing;
}

/**
 * While the balloon (at `balloon`, or none) stands over a box that scrolls, that box gets room at its end as tall as
 * the balloon reaches into it (`data-guide-room`, parts.css), so what the balloon covers can be scrolled out from under
 * it. The room leaves the box it was in (`before`) as soon as the balloon moves off it or is gone. Returns the box that
 * has the room now.
 */
function keepRoom(before: HTMLElement | null, balloon: DOMRect | null): HTMLElement | null {
  // What is under its middle, the balloon's own buttons aside, is what it stands over.
  const under = balloon ? scrollerOf(document.elementsFromPoint(balloon.left + balloon.width / 2, balloon.top + balloon.height / 2)
    .find(element => !element.closest("[data-guide-balloon]")) ?? null) : null;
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

/** The balloon's words and buttons, under the step's picture of who does what the first time: the step's first words, or (`again`) its words for coming round again, which wait for no "Got it". */
const BALLOON_PRIMARY = "pointer-events-auto border-bg bg-bg font-semibold text-ink hover:border-bg hover:bg-bg/85 hover:text-ink";
const BALLOON_SECONDARY = "pointer-events-auto border-bg/40 bg-transparent text-bg hover:bg-bg/15";

function BalloonBody({ screen, entry, facts, again, acknowledge, placed, onExit }: { screen: GuideScreen; entry: GuideEntry; facts: GuideFacts; again: boolean; acknowledge: boolean; placed: Placed | null; onExit: () => void }) {
  const { t } = useTranslation("tree");
  const side = placed?.side ?? "top";
  const say = again && entry.again ? entry.again(t as TFunction) : entry.say(t as TFunction, facts);
  const next = (!!entry.next || acknowledge) && !again;
  // The balloon is as wide as its longest line: words broken at a sentence's or a phrase's end (Sentences) leave no
  // empty room at their right.
  const words = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const lines = words.current;
      if (!lines) return;
      lines.style.maxWidth = "";
      const boxes = [...lines.querySelectorAll("span")].flatMap(sentence => {
        const range = document.createRange();
        range.selectNodeContents(sentence);
        return [...range.getClientRects()];
      });
      if (boxes.length) lines.style.maxWidth = `${Math.ceil(Math.max(...boxes.map(box => box.right)) - Math.min(...boxes.map(box => box.left)))}px`;
    };
    fit();
    // The lines break anew when the window's width or the font changes.
    let live = true;
    void document.fonts?.ready.then(() => { if (live) fit(); });
    addEventListener("resize", fit);
    return () => { live = false; removeEventListener("resize", fit); };
  }, [say]);
  // Read and put away, by "Got it" or by doing what the step offers: the guide goes on.
  const read = () => { putAway(screen, entry.id); };
  // The arrow on the edge facing the part, a square turned to a point, as the balloon's own colour.
  const arrow: CSSProperties = side === "top" ? { top: "100%", left: placed?.arrow } : side === "bottom" ? { bottom: "100%", left: placed?.arrow }
    : side === "left" ? { left: "100%", top: placed?.arrow } : { right: "100%", top: placed?.arrow };
  return <div role="status" className="relative rounded-lg bg-ink py-2 pr-1 pl-3 text-bg shadow-float">
    <i aria-hidden="true" style={arrow} className={cn("absolute size-3 rotate-45 bg-ink",
      side === "top" || side === "bottom" ? "-translate-x-1/2" : "-translate-y-1/2", side === "top" ? "-translate-y-1/2" : side === "bottom" ? "translate-y-1/2" : side === "left" ? "-translate-x-1/2" : "translate-x-1/2")} />
    {/* At Send, the picture stands over the buttons over the input: a press on it stops there, never reaching them. */}
    {entry.roles && !again && <div className={cn(entry.part === "send" && "pointer-events-auto")}><RolesPicture lit={entry.roles} /></div>}
    <div className="flex items-start gap-1">
      {/* A little room between sentences, so a sentence's own second line reads as part of it; a lead bold as a whole
          stands a little further apart. */}
      <p ref={words} className="m-0 flex-1 py-1.5 text-sm [&>span]:py-0.5 [&>span[data-bold]:first-child]:mb-1">
        <Sentences words={say} />
      </p>
      <Button variant="quiet" size="icon" data-guide-close aria-haspopup="dialog" aria-label={t("guide.close")} title={t("guide.close")}
        className="pointer-events-auto flex-none text-bg/60 hover:bg-bg/15 hover:text-bg"
        onClick={event => { event.currentTarget.focus({ preventScroll: true }); onExit(); }}>
        <Icon name="close" className="size-3.5" />
      </Button>
    </div>
    {entry.picture === "phone-swipe" && !again && <PhoneSwipePicture />}
    {/* Its buttons side by side at the right; one under the other where they do not fit beside each other. */}
    {(next || entry.action) && <div className="mt-1.5 flex flex-wrap justify-end gap-2 pr-1">
      {entry.action && <Button variant={next ? "outline" : "default"} data-guide-action
        className={next ? BALLOON_SECONDARY : BALLOON_PRIMARY}
        onClick={() => { read(); entry.action!.run(t as TFunction); }}>{entry.action.label(t as TFunction)}</Button>}
      {next && <Button data-guide-next className={BALLOON_PRIMARY} onClick={read}>{t("guide.next")}</Button>}
    </div>}
  </div>;
}
