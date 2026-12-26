import { useTaskReport } from './use-task-report';
import { countUse } from '@/features/telemetry/count';
import { hasNext, useReaderTurnHeld, useReaderCard, type ReaderAdmission } from "./next-question";
import { useLayoutEffect, useRef, type RefObject } from "react";
import { fingerMoved } from "@/lib/later";
import { duration, easing, reducedMotion, settle, settleTime } from "@/lib/motion";
import { setOff, settleDeparture } from "./departure";
import { cardCover, carryBehind, OUT_OF_FOCUS, paperOf, putAway, takeNextCard, type NextCard } from "./next-card";
import { Stamp, stampDrawn, stampPlace } from "./stamp";
import { cn } from "@/lib/utils";
import type { Task } from '@/data/types';
import { useTranslation } from 'react-i18next';
import { userTurn } from '@alpacawork/contract';
import { useReaderPeople } from '@/data/queries';
import { useReaderSend } from '@/features/coordinator/reader-send';
import { useSwipeRefusal } from './swipe-refusal';

type SwipeAction = { kind: 'send' | 'hold' | 'done'; verb: string; run: () => ReaderAdmission };
/**
 * `refuse`: no answer on the right yet; a swipe there is drawn back and says why (what is left to choose) instead of
 * doing nothing.
 */
const SWIPE_USE = { send: 'swipe.send', done: 'swipe.done', hold: 'swipe.hold' } as const;
/** `more`: whether another card comes after this one, asked as a finger takes it. */
type Actions = { more: () => boolean; answer: SwipeAction | null; hold: SwipeAction | null; refuse?: (() => void) | null };
/** What a stamp says: the way of answering it stands for, in words. */
type StampMark = Pick<SwipeAction, 'kind' | 'verb'>;

/**
 * How fast the finger was moving when it let go (px/ms), from its last two moves. Held still before letting go, a finger
 * sends no moves, so a pause longer than 100ms, or than twice the gap between its moves on a slow device, is no movement.
 */
export function releaseSpeed(trail: readonly { x: number; t: number }[], at: number) {
  const [before, last] = trail.length > 1 ? trail.slice(-2) : [undefined, trail[0]];
  const gap = before && last ? last.t - before.t : 0;
  if (!before || !last || gap <= 0 || at - last.t > Math.max(100, 2 * gap)) return 0;
  return (last.x - before.x) / gap;
}

/** How far a card with no answer goes before its swipe is refused: 22% of its width, at most 88px. */
const refusal = (width: number) => Math.min(88, width * 0.22);
/**
 * How far the finger goes to draw the whole stamp, where letting go answers: far enough to see it drawn, 38% of the
 * card's width and at most 150px. A finger that starts nearer the edge it goes to than that has a shorter way (`room`).
 */
const reach = (width: number, room: number) => Math.max(refusal(width), Math.min(150, width * 0.385, room - 16));
/** A stamp once whole is taken back only when the finger has come this far back from the line, so it does not flicker there. */
const SLACK = 10;
/** The card carried `dx` sideways, the same for a swipe that answers and one refused. */
const carried = (dx: number) => `translateX(${dx}px)`;
/**
 * Where a refused card is drawn for a finger `dx` away from a `line`: with the finger, as an answer is, up to half the
 * line, then held back more the further it goes, never past the line; `rate`: how much of the finger's speed it takes.
 */
const heldBack = (dx: number, line: number) => {
  const free = line / 2, past = Math.max(0, Math.abs(dx) - free);
  return Math.sign(dx) * (Math.min(Math.abs(dx), free) + free * (1 - Math.exp(-past / free)));
};
const heldBackRate = (dx: number, line: number) => Math.exp(-Math.max(0, Math.abs(dx) - line / 2) / (line / 2));

/**
 * A press that starts where sideways movement already means something (a field, a wide code block, a slider), or on a
 * diff or a file shown over the reports (UrlViewer), which is read, not the card, or on a sheet's thin handle, which
 * keeps its finger even pinch-zoomed (lib/pinch-zoom.ts). The header and title, grips too, are the card's like the
 * rest: the sheet takes only a press that goes up or down first (sheet-press), so one going sideways is the swipe's.
 */
function ownsSideways(target: EventTarget | null, area: HTMLElement) {
  if (!(target instanceof Element) || target.closest("input, textarea, select, [contenteditable], [data-image-slider], [data-viewer], [data-sheet-handle]")) return true;
  // What scrolls across and lets a finger do it; the reports' own scroller (Reader) lets one only up and down.
  for (let node: Element | null = target; node && node !== area; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (/auto|scroll/.test(style.overflowX) && /auto|manipulation|pan-x/.test(style.touchAction)
      && node.scrollWidth > node.clientWidth + 1) return true;
  }
  return false;
}

/**
 * On a touch screen, the reader's report follows a sideways finger from anywhere it is read (`reading`: its head, title
 * and reports alike): right confirms a review by direct report, or
 * sends a question's answer through the coordinator's input. Left holds by direct report through useHoldAction.
 * Up and down stay the report's scrolling: a press is only taken once it clearly goes sideways (the reader's content
 * leaves the browser only up and down and pinching while its card can be swiped: Reader, `swipeable`). The stamp of that side
 * (SwipeStamp, `stamp`) is drawn in the middle of the screen as the finger goes (stampDrawn), whole at the line: whole, letting go
 * answers, unless the finger is flicked back; short of it, only a flick outward does. A stand-in for the next card shows behind
 * (next-card.tsx). A card let go without answering springs back into place from where it was let go at the finger's speed
 * (settle), and a finger that catches it on the way carries it from where it is. One that answers goes on off the screen
 * at once (departure.ts, setOff) and is answered as soon as that has been drawn, or at once if anything else comes first;
 * it is told how far its stamp was drawn in `data-carried`. With no answer on the right (`refuse`), the card
 * follows the finger up to half its own shorter line, then is held back more the further it goes, with no stamp; let go past that line or
 * flicked as it would answer, it springs back and says why as it settles. Let go short of the line, it only comes back.
 */
export function useSwipeAnswer(card: RefObject<HTMLElement | null>, reading: RefObject<HTMLElement | null>,
  stamp: RefObject<HTMLElement | null>, on: boolean, actions: Actions, identity: string) {
  const latest = useRef({ ...actions, identity });
  latest.current = { ...actions, identity };
  useLayoutEffect(() => {
    const area = reading.current, aside = card.current, mark = stamp.current;
    if (!on || !area || !aside || !mark) return;
    let start: { x: number; y: number; id: number } | null = null;
    // `dx`: how far the finger has gone, which alone decides what letting go does; `from`: where the card was when the
    // finger took it (0, or on its way back), which it is drawn off by; `drawn`: where it is drawn now.
    let sideways = false, dx = 0, from = 0, drawn = 0, armed = false, refusing = false;
    // When the line was last passed, on the page's clock.
    let armedAt = 0;
    // A refusal's reason waits for the card to come back; a new press, or the card gone, takes it back.
    let telling: number | undefined;
    let trail: { x: number; t: number }[] = [];
    let action: SwipeAction | null = null;
    // The card's width and the line do not change while a finger carries it; read once per gesture rather than on every move.
    let cardWidth = 0, line = 0;
    // The stand-in for the next card, behind the one carried.
    const own = {};
    let next: NextCard | null = null;
    const putNextAway = () => { putAway(next, own); next = null; };
    // Answers a card let go, while it still waits for the frame that shows it going.
    let sending: (() => void) | null = null;
    const veil = mark.querySelector<HTMLElement>("[data-swipe-veil]");
    // The card on its way back, and where it is on that way at a time on the page's clock.
    let settling: { animation: Animation; path: number[] } | null = null;
    // The stamp of a card let go without answering, fading as the card comes back.
    let fading: Animation[] = [];
    // The next gesture's veil comes in from clear, not from where this one was left.
    const hide = () => {
      for (const each of fading) each.cancel(); fading = [];
      delete mark.dataset.swipe; delete mark.dataset.armed; veil?.style.removeProperty("opacity");
    };
    /** How far the finger has gone the way it took the card, 0..1 of the way to the line; back past its start is none. */
    const way = () => Math.min(1, Math.max(0, (action?.kind === "hold" ? -dx : dx) / line));
    /** The stamp as drawn so far, over the card it dims. It stays in the middle of the screen. */
    const show = () => {
      const side = action?.kind === "hold" ? "left" : "right", look = stampDrawn(way(), armed);
      mark.dataset.swipe = side;
      const at = mark.querySelector<HTMLElement>(`[data-swipe-side="${side}"]`);
      const set = (name: string, style: Partial<CSSStyleDeclaration>) => Object.assign(at?.querySelector<HTMLElement>(name)?.style ?? {}, style);
      set("[data-stamp-halo]", { opacity: String(look.seen) });
      set("[data-stamp-outline] > svg", { opacity: String(look.seen), scale: String(look.scale) });
      set("[data-stamp-ring]", { strokeDashoffset: String(look.ring) });
      set("[data-stamp-line]", { strokeDashoffset: String(look.line) });
      set("[data-stamp-words]", { opacity: String(look.seen * look.words) });
      if (veil) { veil.style.transform = carried(drawn); veil.style.opacity = String(look.veil); }
      if (next) carryBehind(next.sheet, Math.min(1, Math.abs(drawn) / cardWidth));
    };
    // The card is carried by the finger: let go, it goes on at once (departure.ts), its words shown with the finger.
    const carry = (on: boolean) => aside.toggleAttribute("data-carried", on);
    const draw = (x: number) => {
      drawn = x; aside.style.transform = carried(x);
      // Taken as it was still coming in, it goes with what is left of its cover.
      const cover = cardCover(aside);
      if (cover && !cover.hidden) cover.style.transform = carried(x);
    };
    /** Where a card on its way back is now; it stops there. */
    const catchUp = () => {
      if (!settling) return 0;
      const { animation, path } = settling;
      const frame = Math.min(path.length - 1, Math.max(0, Number(animation.currentTime ?? 0)) / settleTime(path) * (path.length - 1));
      const below = Math.floor(frame), x = path[below]! + (path[Math.ceil(frame)]! - path[below]!) * (frame - below);
      animation.cancel(); settling = null;
      return x;
    };
    const reset = () => {
      const pointer = start?.id;
      start = null; sideways = false;
      clearTimeout(telling);
      if (pointer !== undefined && area.hasPointerCapture?.(pointer)) area.releasePointerCapture(pointer);
      settling?.animation.cancel(); settling = null;
      aside.style.removeProperty('transform'); cardCover(aside)?.style.removeProperty('transform');
      aside.style.removeProperty('transition');
      carry(false); hide();
    };
    /** Let go: the card springs back into place from where it is drawn, moving at `speed` (px/ms) as it starts. */
    const back = (speed = 0) => {
      const x = drawn, side = mark.dataset.swipe, shade = veil?.style.opacity ?? "";
      reset(); drawn = 0;
      if (Math.abs(x) < 0.5 || reducedMotion() || typeof aside.animate !== "function") return putNextAway();
      const path = settle(x, speed);
      const animation = aside.animate(path.map(each => ({ transform: carried(each) })), { duration: settleTime(path), easing: "linear" });
      settling = { animation, path };
      if (side) {
        mark.dataset.swipe = side;
        if (veil) veil.style.opacity = shade;
        const fade = mark.animate([{ opacity: 1 }, { opacity: 0 }], { duration: duration("fast"), easing: easing("out"), fill: "forwards" });
        fading = [fade, ...veil ? [veil.animate(path.map(each => ({ transform: carried(each) })), { duration: settleTime(path), easing: "linear" })] : []];
        void fade.finished.then(hide, () => {});
      }
      void animation.finished.then(() => { if (settling?.animation === animation) { settling = null; putNextAway(); } }, () => {});
    };
    const down = (event: PointerEvent) => {
      if (event.pointerType !== "touch" || !event.isPrimary || ownsSideways(event.target, area)) return;
      settleDeparture();
      start = { x: event.clientX, y: event.clientY, id: event.pointerId };
      sideways = false; armed = false; refusing = false; action = null; cardWidth = 0;
      clearTimeout(telling);
      // A card still coming back stays where the finger caught it.
      dx = 0; from = catchUp();
      if (from) draw(from); else drawn = 0;
      trail = [{ x: event.clientX, t: event.timeStamp }];
    };
    const move = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      const mx = event.clientX - start.x, my = event.clientY - start.y;
      if (!sideways) {
        // Taken at 6px when it goes plainly sideways; a start that leans up or down waits for 12px, as a scroll's arc may.
        const way = Math.hypot(mx, my);
        if (way < 6 || way < 12 && Math.abs(mx) < Math.abs(my) * 2.5) return;
        // Only a clearly sideways start is taken; a slanted one is the report's scrolling.
        const actions = latest.current;
        action = mx > 0 ? actions.answer : actions.hold;
        refusing = !action && mx > 0 && !!actions.refuse;
        if (Math.abs(mx) < Math.abs(my) * 1.5 || !action && !refusing || getSelection()?.toString()) { back(); return; }
        sideways = true;
        area.setPointerCapture(event.pointerId);
        // A refused card is not carried off (departure.ts) and shows no stamp.
        cardWidth = aside.offsetWidth;
        line = refusing ? refusal(cardWidth) : reach(cardWidth, mx > 0 ? innerWidth - start.x : start.x);
        if (!refusing) { carry(true); mark.style.setProperty("--card-paper", paperOf(aside)); next ??= reducedMotion() ? null : takeNextCard(aside, own, latest.current.more()); }
      }
      event.preventDefault();
      fingerMoved();
      dx = mx;
      trail = [...trail.slice(-1), { x: event.clientX, t: event.timeStamp }];
      aside.style.transition = "none";
      if (refusing) {
        // Carried as an answer is up to half the line, then held back, never past the line.
        draw(from + heldBack(dx, line));
        const now = dx >= line;
        if (now !== armed) { armed = now; if (now) navigator.vibrate?.(8); }
        return;
      }
      // The card follows the finger as it is: no curve while it is held.
      draw(from + dx);
      // Whole at the line, and until the finger has come back a little from it.
      const now = way() >= 1 - (armed ? SLACK / line : 0);
      if (now !== armed) { armed = now; mark.toggleAttribute("data-armed", now); if (now) { armedAt = performance.now(); navigator.vibrate?.(8); } }
      show();
    };
    const up = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      if (!sideways) return back();
      const speed = releaseSpeed(trail, event.timeStamp);
      const outward = speed * Math.sign(dx);
      const go = armed ? outward > -0.35 : Math.abs(dx) > 24 && outward > 0.35;
      if (refusing) {
        // Held back, the card moves slower than the finger by as much as it is held.
        back(speed * heldBackRate(dx, line));
        // Past the line (held there or not) or flicked, it says why as the card settles.
        if (armed || go) { countUse('swipe.refused'); telling = window.setTimeout(() => latest.current.refuse?.(), duration("fast")); }
        return;
      }
      const side = dx > 0 ? 'answer' : 'hold', released = latest.current[side];
      if (!go || !action || released?.kind !== action.kind) return back(speed);
      answerWith(side, released, speed);
    };
    /**
     * The finger is done with the card: it goes at once, and is answered when that has been drawn. Answering takes long
     * enough on a phone that the card would otherwise stand where it was let go until it was done.
     */
    const answerWith = (side: 'answer' | 'hold', released: SwipeAction, speed: number) => {
      start = null; sideways = false;
      clearTimeout(telling);
      const stop = setOff(aside, released.kind, veil, next?.sheet ?? null);
      const home = () => { drawn = stop() ?? drawn; back(speed); };
      let task: number | undefined;
      const send = () => {
        if (sending !== send) return;
        sending = null;
        cancelAnimationFrame(frame); clearTimeout(task);
        window.removeEventListener('pointerdown', send, true); window.removeEventListener('keydown', send, true);
        // Eligibility may have changed since the finger came down (recording, upload, sending, task update). Another
        // card's actions are not this one's: its own, as let go, check again for themselves.
        const current = latest.current.identity === identity ? latest.current[side] : released;
        if (current?.kind !== released.kind) return home();
        // The gesture owns the live transform only while the finger is down. Sending owns its eventual admission;
        // a copy already made by a synchronous retirement keeps its own geometry independently of this cleanup.
        // The copy goes on with its stamp as it is now, read from here when it is made.
        aside.dataset.carried = armed ? `1 ${performance.now() - armedAt}` : String(way());
        hide();
        let admission: ReaderAdmission = 'rejected';
        try { admission = current.run(); } finally {
          if (admission === 'retired') { stop(); reset(); drawn = 0; putNextAway(); } else home();
        }
        // As the button and Enter count, only a swipe that was taken; one refused is swipe.refused's.
        if (admission !== 'rejected') countUse(SWIPE_USE[current.kind]);
      };
      sending = send;
      // A frame's callbacks run before it is painted; a task queued from them runs after. A press or a key meanwhile
      // finds the card answered already.
      const frame = requestAnimationFrame(() => { task = window.setTimeout(send); });
      window.addEventListener('pointerdown', send, true); window.addEventListener('keydown', send, true);
    };
    const cancel = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      back();
    };
    const lost = (event: PointerEvent) => { if (event.target === area) cancel(event); };
    // Once the card has the finger, the browser does not also take it as a pan of what it started on (a strip of tabs
    // that scrolls across, a link): told so on every move, listened to all along, as a sheet's press is (sheet-press).
    const keep = (event: TouchEvent) => { if (sideways && event.cancelable) event.preventDefault(); };
    // Hidden, left or turned to another card, what was let go is still answered.
    const leave = () => { sending?.(); reset(); putNextAway(); };
    const visibility = () => { if (document.visibilityState === 'hidden') leave(); };
    area.addEventListener("pointerdown", down);
    area.addEventListener("pointermove", move, { passive: false });
    area.addEventListener("pointerup", up);
    area.addEventListener("pointercancel", cancel);
    area.addEventListener("lostpointercapture", lost);
    area.addEventListener("touchmove", keep, { passive: false });
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', leave);
    return () => {
      leave();
      area.removeEventListener("pointerdown", down);
      area.removeEventListener("pointermove", move);
      area.removeEventListener("pointerup", up);
      area.removeEventListener("pointercancel", cancel);
      area.removeEventListener("lostpointercapture", lost);
      area.removeEventListener("touchmove", keep);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', leave);
    };
  }, [card, reading, stamp, on, identity]);
}

/**
 * What letting go would do, as the stamp the card then leaves with, in the same place (useSwipeAnswer draws it and names
 * the side in `data-swipe`; `data-armed` once it is whole: styles/parts.css). Its box keeps the card's borders, unseen, so the
 * stamp stands where the leaving card's does. The veil goes with the card and takes it out of focus under the stamp.
 */
export function SwipeStamp({ box, stamp, right, left }: { right: StampMark | null; left: StampMark | null; box: string; stamp: RefObject<HTMLDivElement | null> }) {
  return (
    <div ref={stamp} aria-hidden="true" data-swipe-stamp
      className={cn(box, "group/swipe pointer-events-none invisible border-transparent bg-transparent shadow-none data-swipe:visible")}>
      <div data-swipe-veil className={cn("absolute inset-0 opacity-0", OUT_OF_FOCUS)} />
      {([["right", right], ["left", left]] as const).map(([side, action]) => action && (
        <div key={side} data-swipe-side={side} data-swipe-mark={action.kind}
          className={cn(stampPlace, "hidden", side === "right" ? "group-data-[swipe=right]/swipe:block" : "group-data-[swipe=left]/swipe:block")}>
          <Stamp answer={action.kind} words={action.verb} />
        </div>
      ))}
    </div>
  );
}

/**
 * Inside ReaderCardContext, so Review OK, Hold and the draft's send leave the card as the buttons do: a review's right
 * swipe and the left swipe write the state report, and the card leaves at local admission.
 */
export function ReaderSwipe({ task, box, reading, content, className, enabled }: { task: Task; box: RefObject<HTMLElement | null>;
  reading: RefObject<HTMLElement | null>; content: RefObject<HTMLElement | null>; className: string; enabled: boolean }) {
  const { t } = useTranslation('reader');
  const people = useReaderPeople(task.id);
  const send = useReaderSend(state => state.action);
  const missing = useReaderSend(state => state.missing);
  const refuse = useSwipeRefusal(content, missing);
  const card = useReaderCard();
  const report = useTaskReport(task, people, card);
  const ready = report.ready;
  const stamp = useRef<HTMLDivElement>(null);
  const turn = userTurn(task.ball);
  // Retiring a card ends the gesture's ownership of its transform, even when the last card keeps the same task/hash.
  const departed = useReaderTurnHeld(task);
  const on = enabled && !departed;
  const actions: Actions = {
    more: () => hasNext(task.id),
    answer: turn?.reason === 'review' ? ready ? { kind: 'done', verb: t('nextQuestion.done'), run: () => report.complete().admission } : null
      : send?.tasks.includes(task.id) ? { kind: 'send', verb: t('swipe.send'), run: send.run } : null,
    hold: ready && task.state !== 'held' ? { kind: 'hold', verb: t('swipe.hold'), run: () => report.submit('hold').admission } : null,
  };
  // With no answer on the right to a question asked of the person, a swipe says why: the question left.
  if (!actions.answer && turn?.reason === 'question' && missing?.task === task.id) actions.refuse = refuse;
  useSwipeAnswer(box, reading, stamp, on, actions, `${task.id}:${task.hash}:${turn?.key ?? ""}`);
  return on ? <SwipeStamp box={className} stamp={stamp} right={actions.answer} left={actions.hold} /> : null;
}
