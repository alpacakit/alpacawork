import { duration, easing, reducedMotion, stillCopy } from "@/lib/motion";
import { behindPose, behindTransform, OUT_OF_FOCUS, paperOf, putAway, takeNextCard } from "./next-card";
import { unnameReader } from "./reader-copy";
import type { Answer } from "./next-question";
import { LINE_OPEN, stampDrawn, stampLabel, stampPlace } from "./stamp";

/** An answered card on its way out. */
export type Flight = {
  /** The stamp is read no longer: the card gives way to the next one now. */
  leave: () => void;
  /** Everything of it goes at once, and the next card is in its place: a finger or another answer has taken that one. */
  settle: () => void;
};
/**
 * The one answered card still giving way to the next, with how long until the next can be seen, and what waits
 * for its first frame.
 */
let flying: Flight & { untilShown: () => number; afterFirstFrame: (run: () => void) => () => void } | null = null;

/** Takes away at once what is left of one settled a moment ago: the next departure uses the same places. */
let clearSettled: (() => void) | null = null;

/** A card as a finger let go of it: how far its stamp was drawn (0..1), and for how long it had been whole (ms; null: not yet). */
export type Release = { drawn: number; whole: number | null };
/**
 * How the finger let go of the card it carries, or undefined when no finger carries it (swipe-answer
 * writes it in `data-carried`). Captured when submission starts, before the gesture releases the live panel's pose.
 */
export const departureRelease = (): Release | undefined => {
  const carried = document.querySelector('aside[data-reader-mode][data-carried]')?.getAttribute('data-carried');
  if (carried == null) return undefined;
  const [drawn = "1", whole] = carried.split(" ");
  return { drawn: Number(drawn || 1), whole: whole === undefined ? null : Number(whole) };
};

/** What cannot be seen but is drawn all the same: at 0 the browser leaves it undrawn. */
const UNSEEN = 0.01;

/** How far past the screen's edge a carried card goes, its shadow included. */
const AWAY_PAST = 8;

/** The card as it stands: what it is drawn with, how far a finger has carried it, and where it is laid out. */
function poseOf(card: HTMLElement) {
  const style = getComputedStyle(card);
  const transform = style.transform || "none";
  const carried = transform === "none" ? 0 : new DOMMatrix(transform).m41;
  // As laid out, fractions of a pixel included: a rounded copy would shift what stands in its middle and at its right edge.
  const width = Number.parseFloat(style.width) || card.offsetWidth, height = Number.parseFloat(style.height) || card.offsetHeight;
  // Laid out where it is drawn, less what moves it (all about its middle): the copy moves by the same.
  const rect = card.getBoundingClientRect();
  const [tx = 0, ty = 0] = !style.translate || style.translate === "none" ? [] : style.translate.split(" ").map(Number.parseFloat);
  const box = { left: rect.left + (rect.width - width) / 2 - carried - tx, top: rect.top + (rect.height - height) / 2 - ty };
  return { style, transform, carried, width, height, box };
}

/**
 * How an answered card leaves. Where it spans the screen it goes off it (`away`), however it was answered: on the way a
 * finger carried it, else the way a swipe with the same answer goes (Hold to the left, the others to the right). Let go
 * (`thrown`), it keeps the finger's pace; pressed, it starts from rest. Beside other panes and with reduced motion it
 * fades where it is.
 */
function goingOff(answer: Answer, { carried, width, box }: ReturnType<typeof poseOf>, thrown: boolean) {
  const reduced = reducedMotion(), left = (carried || (answer === "hold" ? -1 : 1)) < 0;
  if (reduced || width < innerWidth - 1)
    return { away: false, frames: [{ opacity: 0 }], time: duration(reduced ? "fast" : "fling"), curve: easing("in-out") };
  const to = left ? -(box.left + width + AWAY_PAST) : innerWidth - box.left + AWAY_PAST;
  return { away: true, frames: [{ transform: `translateX(${carried}px)` }, { transform: `translateX(${to}px)` }], time: duration(thrown ? "fling" : "slow"), curve: thrown ? "linear" : easing("in-out") };
}

/** The card a finger has let go of, on its way while what answers it waits for that to be drawn. */
let setting: { card: HTMLElement; running: Animation[] } | null = null;

/** Ends what setOff has going on `card`, and says since when it has gone (null: not drawn yet, or nothing was set off). */
function endSetOff(card: HTMLElement) {
  if (setting?.card !== card) return null;
  const since = setting.running[0]?.startTime ?? null;
  for (const each of setting.running) each.cancel();
  setting = null;
  return since;
}

/**
 * Times `animations` from the next frame, by the page itself. Left to the compositor, their start is not told here while
 * the next card is being drawn: the time line reads as not begun, and what takes a move over would set off again.
 */
function timeFromNextFrame(animations: Animation[], wanted: () => boolean) {
  requestAnimationFrame(at => {
    if (wanted()) for (const each of animations) if (!each.currentTime && each.playState !== "paused" && each.playState !== "idle") each.startTime ??= at;
  });
}

/**
 * Sends a card a finger has let go of on its way at once, as its departure then carries on (flyAway): answering
 * takes longer than a frame on a phone, and it would stand where it was let go meanwhile. `veil` lies on it
 * and goes with it; `sheet`, of the stand-in behind, comes nearer as it goes. Returns what stops this for a card that
 * was not answered after all, saying how far it has gone (null: its departure has taken it over).
 */
export function setOff(card: HTMLElement, answer: Answer, veil: HTMLElement | null, sheet: HTMLElement | null) {
  const pose = poseOf(card), off = goingOff(answer, pose, true);
  const timing: KeyframeAnimationOptions = { duration: off.time, easing: off.curve, fill: "forwards" };
  const running = [card, veil].flatMap(each => each ? [each.animate(off.frames, timing)] : []);
  if (sheet) running.push(sheet.animate([{ transform: behindTransform(Math.min(1, Math.abs(pose.carried) / pose.width)) },
    { transform: behindTransform(1) }], { duration: duration("fling"), easing: "linear", fill: "forwards" }));
  for (const each of running) void each.finished.catch(() => {});
  const begun = setting = { card, running };
  timeFromNextFrame(running, () => setting === begun);
  return () => {
    if (setting !== begun) return null;
    const at = poseOf(card).carried;
    endSetOff(card);
    return at;
  };
}

/**
 * The answered card gives way to the next in one rhythm (motion.css, Stamp): the stamp is made whole and rests, still in
 * the middle, over a card out of focus (next-card.tsx); then it goes, and only then the next card rises from behind, so
 * its coming is what there is to look at. The real reader draws the next card unseen (`conceal`) once the first frame is
 * up (afterFirstFrame), so nothing waits on delivery, and the card does not wait on the next one to leave.
 * A card that spans the screen goes off it itself (goingOff), pressed or let go by a finger (`letGo`: departureRelease)
 * alike, and the reader turns to the next card once it is gone: nothing the size of the screen is made at that moment. A phone whose graphics memory
 * runs out shows a frame without what is new, so the answered card is never put back in the middle under something that
 * has yet to be drawn. Beside other panes it leaves as a copy: a pressed answer's stays under its stamp and fades with it, one
 * let go fades where it was let go. With reduced motion the stamp is whole at once, held to be read, and goes,
 * and nothing moves. `more`: another card comes after this one.
 * All of it runs on one time line, so cutting the hold short is only moving that line on.
 * The copy and the stamp are decoration: they take no input and remove themselves. Until the next card can be seen,
 * nothing answers it, however the one before was answered: a second click of the same button does nothing, and a press or a
 * finger after that, or a key outside a field, only sends the stamp off at once.
 */
export function flyAway(answer: Answer, words: string, more: boolean, letGo?: Release): Flight | null {
  const card = document.querySelector<HTMLElement>("aside[data-reader-mode]");
  if (!card) return null;
  flying?.settle();
  const since = endSetOff(card);
  if (document.visibilityState === 'hidden') return null;
  // Everything is read before anything is placed on the page: a read after that would lay out the copy in the middle of
  // starting the departure.
  const pose = poseOf(card), { style, transform, carried, width, height, box } = pose;
  const reduced = reducedMotion(), paper = paperOf(card);
  const going = goingOff(answer, pose, !!letGo), away = going.away;
  // Pressed beside other panes, it stays under its stamp and goes with it.
  const off = letGo || away ? going : null;
  const standing = { opacity: style.opacity || 1, translate: style.translate || "none", scale: style.scale || "none" };
  // The overview beside it tells of the same card, so it goes over to the next one with it, not under the stamp.
  const beside = reduced ? null : [...document.querySelectorAll<HTMLElement>("[data-widget-right]")].find(each => !card.contains(each) && each.offsetWidth) ?? null;
  const besideBox = beside?.getBoundingClientRect(), besidePaper = beside && paperOf(beside);
  const fast = duration("fast"), base = duration("base"), read = duration("read"), slow = duration("slow");
  const draw = duration("stamp"), fling = duration("fling"), rise = duration("rise");
  const outCurve = easing("out"), turnCurve = easing("in-out"), landCurve = easing("pop"), riseCurve = easing("rise");
  // A card still coming in (opened, or risen from behind, a moment ago) goes on coming in as it leaves.
  const coming = Math.max(0, ...(card.getAnimations?.() ?? []).map(each => Number(each.effect?.getComputedTiming().endTime ?? 0) - Number(each.currentTime ?? 0))
    .filter(Number.isFinite));

  // When each part comes, from the answer on. Under a finger the stamp is drawn already: what is left closes first (the less
  // was left, the sooner), then its disc lands, and it rests as long as a pressed one.
  const from = letGo ? stampDrawn(letGo.drawn, letGo.whole !== null) : null;
  const closing = letGo && letGo.drawn < 1 ? fling / 3 + base * (1 - letGo.drawn) : 0;
  const landing = letGo ? closing - (letGo.whole ?? 0) : 0;
  const go = reduced ? fast + read : letGo ? Math.max(closing, landing + fling / 3) + draw + fast : fast * 0.75 + draw + base;
  const up = reduced ? go : go + fast, end = reduced ? go + fast : up + rise;
  // Until then the stamp's strokes are being drawn (none are left of one the finger drew whole), and a card going off the
  // screen, on its way since it was let go (`since`), is the reader itself. Only the page's own work draws the strokes, so
  // the next card waits for both.
  const goneIn = away ? going.time - (since === null ? 0 : performance.now() - Number(since)) : 0;
  const drawnBy = letGo ? Math.max(closing, goneIn) : reduced ? 0 : fast * 0.75 + draw;
  // From when what the reader shows next can be seen.
  const seen = reduced ? go + fling / 2 : up + rise / 3;

  const layer = { position: "fixed", inset: "auto", left: `${box.left}px`, top: `${box.top}px`, width: `${width}px`, height: `${height}px`,
    margin: "0", zIndex: "var(--layer-flying-card)" };
  const still = away ? null : stillCopy(card), leaving = still?.copy ?? card;
  if (still) {
    unnameReader(leaving);
    leaving.setAttribute("data-flying-card", answer);
    Object.assign(leaving.style, layer, { transform, transition: "none", borderRadius: style.borderRadius, borderColor: style.borderColor, boxShadow: style.boxShadow,
      backgroundColor: paper });
  }
  const veil = document.createElement("div");
  veil.className = `absolute inset-0 z-50 ${OUT_OF_FOCUS}`;
  veil.style.setProperty("--card-paper", paper);
  veil.setAttribute("aria-hidden", "true");
  leaving.append(veil);
  // The stamp stands over the card, not on it: it does not go where the card goes.
  const over = document.createElement("div");
  over.setAttribute("aria-hidden", "true");
  // Its box has the card's borders, unseen, as the swipe's own stamp's has, so it stands where that one stood.
  Object.assign(over.style, layer, { pointerEvents: "none", border: "0 solid transparent", borderWidth: style.borderWidth });
  const mark = document.createElement("div");
  mark.setAttribute("data-stamp", "");
  mark.className = stampPlace;
  mark.append(stampLabel(answer, words));
  over.append(mark);
  over.style.setProperty("--card-paper", paper);
  const told = beside && stillCopy(beside);
  if (told) Object.assign(told.copy.style, layer, { left: `${besideBox!.left}px`, top: `${besideBox!.top}px`, width: `${besideBox!.width}px`, height: `${besideBox!.height}px`, backgroundColor: besidePaper });
  clearSettled?.();
  // The next card is put behind before the copies go on the page: it reads this card, and a read after that would
  // first style and lay out the copies.
  const own = {}, next = takeNextCard(card, own, more);
  still?.place(); told?.place();
  if (still) leaving.after(over); else document.body.append(over);
  const running: Animation[] = [];
  // What comes once the stamp has rested (from `go`) waits for the next card to be drawn under it: the compositor would
  // run it on while that drawing holds the page, and uncover what is not there yet.
  const resting: Animation[] = [];
  let held = true;
  /** One part of the time line: `at` and `time` in ms from the answer. What comes in is there from the start; what goes waits as it was. */
  const play = (element: Element, frames: Keyframe[], at: number, time: number, curve: string, comes = true, rest = 0) => {
    const animation = element.animate(frames, { delay: at, duration: time, endDelay: rest, easing: curve, fill: comes ? "both" : "forwards" });
    void animation.finished.catch(() => {}); // Cancelled with the rest.
    running.push(animation);
    if (at >= go) { animation.pause(); resting.push(animation); }
    return animation;
  };
  /** Cancels parts and takes them off the time line: moved on with it (`leave`), a cancelled one would play again. */
  const drop = (parts: readonly Animation[]) => {
    for (const each of [...parts]) { each.cancel(); running.splice(running.indexOf(each), 1); }
  };
  /** What setOff has begun goes on from where it has got to, not from the start again. */
  const goOn = (animation: Animation) => { if (since !== null) animation.startTime = since; };
  const part = (name: string) => mark.querySelector(`[data-stamp-${name}]`)!;
  if (coming > 0) play(leaving, [standing, { opacity: 1, translate: "none", scale: "none" }], 0, coming, outCurve);
  // The stamp's first part is the clock of the whole: it lasts to the end.
  const clock = play(mark, [{ opacity: letGo ? 1 : 0 }, { opacity: 1 }], 0, fast, outCurve, true, end - fast);
  if (from && !reduced) {
    play(part("outline"), [{ opacity: 1 }, { opacity: 0 }], landing, fast, "linear");
    play(part("outline").firstElementChild!, [{ opacity: from.seen, scale: from.scale }, { opacity: 1, scale: 0.84 }], 0, closing || 1, turnCurve);
    play(part("ring"), [{ strokeDashoffset: from.ring }, { strokeDashoffset: 0 }], 0, closing || 1, turnCurve);
    play(part("line"), [{ strokeDashoffset: from.line }, { strokeDashoffset: 0 }], 0, closing || 1, turnCurve);
    play(part("disc"), [{ opacity: 0 }, { opacity: 1 }], landing, fling / 3, "linear");
    play(part("disc"), [{ scale: 0.84 }, { scale: 1 }], landing, draw, landCurve);
    play(part("words"), [{ opacity: from.words * from.seen }, { opacity: 1 }], 0, closing + fast, "linear");
  } else if (!reduced) {
    play(part("disc"), [{ scale: 0.7 }, { scale: 1 }], 0, draw, landCurve);
    play(part("glyph"), [{ strokeDashoffset: LINE_OPEN }, { strokeDashoffset: 0 }], fast * 0.75, draw, turnCurve);
  }
  play(veil, [{ opacity: from?.veil ?? 0 }, { opacity: 1 }], 0, letGo ? fling / 3 : fast, outCurve);
  const left = off ? play(leaving, off.frames, 0, off.time, off.curve, off.away) : play(leaving, [{ opacity: 0 }], go, reduced ? fast : base, turnCurve, false);
  goOn(left);
  play(mark, [{ opacity: 1 }, { opacity: 0 }], go, letGo || reduced ? fast : fling, "linear", false);
  if (told) play(told.copy, [{ opacity: 1 }, { opacity: 0 }], up, fast, "linear", false);
  const waits = reduced ? { translate: "none", scale: "none" } : behindPose(1), home = { translate: "0px 0px", scale: "1" };
  if (next) {
    if (!reduced) {
      goOn(play(next.sheet, [{ transform: behindTransform(off ? Math.min(1, Math.abs(carried) / width) : 1) }, { transform: behindTransform(1) }], 0, going.time, "linear"));
      // The ground goes only as the card has all but covered it: sooner, what lies under the reader would show round the card.
      play(next.behind, [{ opacity: 1 }, { opacity: 0 }], up + rise * 0.6, rise * 0.4, turnCurve, false);
    }
  }
  let removed = false, concealed = false;
  /**
   * From here on the reader is the next card: unseen where the stand-in for it stands, until it rises from there. Not wholly
   * clear, or it would be drawn only once it is to be seen, which on a phone is a frame or two after that.
   */
  const conceal = () => {
    if (concealed || removed) return;
    concealed = true;
    if (!still) { drop([left]); veil.remove(); }
    if (!reduced) play(card, [waits, home], up, rise, riseCurve);
    play(card, [{ opacity: UNSEEN }, { opacity: 1 }], up, fast, "linear");
  };

  const called = performance.now();
  /** Where the time line is: the stamp's own, which starts late when the next card is being drawn first. (Something with no
   * time line, such as a test's stand-in, is counted from the call.) */
  const now = () => clock.currentTime === undefined ? performance.now() - called : Number(clock.currentTime ?? 0);
  // A press this soon is the same click again.
  const again = () => now() < base;
  const shield = document.createElement("div");
  shield.setAttribute("aria-hidden", "true");
  Object.assign(shield.style, layer, { touchAction: "none" });
  for (const kind of ["pointerdown", "pointerup", "click", "dblclick", "contextmenu"]) shield.addEventListener(kind, event => {
    event.preventDefault(); event.stopPropagation();
    // A later press is the person moving on: the card goes now.
    if (kind === "pointerdown" && !again()) flight.leave();
  });
  document.body.append(shield);
  // A key that acts (a letter such as H, Space, Enter, Escape, Delete) is not taken by the next card hidden under the
  // stamp: like a press, it sends the card off. Typing in a field, moving the focus (Tab,
  // Shift+Tab) and the browser's own keys go on as they are.
  const key = (event: KeyboardEvent) => {
    // Whatever the page does with a key, it does over the next card: a shortcut that takes the reader's place (the
    // settings) before the card had turned would be closed again by its turning.
    show();
    const acts = event.key.length === 1 || ["Enter", "Escape", "Backspace", "Delete"].includes(event.key);
    if (!acts || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.target instanceof Element
      && event.target.closest("input, textarea, select, [contenteditable=true], [contenteditable='']")) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (!again()) flight.leave();
  };
  window.addEventListener("keydown", key, true);
  let timer: ReturnType<typeof setTimeout> | undefined, deadline: ReturnType<typeof setTimeout> | undefined;
  let shown = false;
  let waiting: (() => void) | null = null;
  /** What waits for the first frame is taken before it runs, so it runs once however it is called. */
  const runWaiting = () => {
    const run = waiting;
    waiting = null;
    run?.();
  };
  /** The first frame is up and a card going off the screen is gone, or this flight ends before it: the reader draws the next card. */
  const show = () => {
    if (shown) return;
    shown = true;
    conceal();
    runWaiting();
    requestAnimationFrame(() => setTimeout(goAhead));
  };
  /** The next card is drawn: what waited for it goes on, the stamp having rested for as long as the drawing took. */
  const goAhead = () => {
    if (!held || removed) return;
    held = false;
    // The time line starts over from `go` if the drawing took it past that. Counted on the page's clock: the animations'
    // own still says when the last frame was, from before the drawing.
    const started = clock.startTime == null ? performance.now() - now() : Number(clock.startTime);
    const from = Math.max(started, performance.now() - go);
    clock.startTime = from;
    for (const each of resting) { each.play(); each.startTime = from; }
    follow();
    // One that ran out during the drawing has just been moved back: its end is still to come.
    void clock.finished.then(remove, () => {});
  };
  /** The next card is being drawn: what is left of the flight waits for that, however long it takes. */
  const drawing = () => held && shown;
  /** The next card can be seen: it takes presses and keys again. */
  const release = () => {
    clearTimeout(timer);
    shield.remove();
    window.removeEventListener("keydown", key, true);
  };
  const remove = () => {
    if (removed) return;
    removed = true;
    show();
    clearTimeout(deadline);
    release();
    if (flying === flight) flying = null;
    if (clearSettled === remove) clearSettled = null;
    window.removeEventListener('pagehide', remove);
    document.removeEventListener('visibilitychange', visibility);
    drop(running);
    putAway(next, own);
    veil.remove(); over.remove(); still?.remove(); told?.remove();
  };
  const visibility = () => { if (document.visibilityState === 'hidden') remove(); };
  /** The shield and the end follow the time line; the end is also bounded when that never runs (paused, or no time line). */
  const follow = () => {
    clearTimeout(timer); clearTimeout(deadline);
    const wait = () => { const rest = seen - now(); if (rest > 0) timer = setTimeout(wait, rest); else if (!held) release(); };
    wait();
    deadline = setTimeout(() => drawing() ? goAhead() : remove(), Math.max(0, end - now()) + slow);
  };
  const flight: NonNullable<typeof flying> = {
    untilShown: () => Math.max(0, seen - now()),
    afterFirstFrame(run) {
      if (shown) run();
      else waiting = run;
      return () => { if (waiting === run) runWaiting(); };
    },
    leave() {
      show();
      goAhead();
      // Settled or removed, it has no time line left to move on.
      if (flying !== flight || now() >= go) return;
      for (const each of running) if (Number(each.currentTime ?? 0) < go) each.currentTime = go;
      follow();
    },
    settle() {
      show();
      if (removed) return;
      held = false;
      const { translate, scale, opacity } = getComputedStyle(card), at = { translate, scale, opacity };
      const ground = next && getComputedStyle(next.behind).opacity;
      const [gone, stamped] = [still && getComputedStyle(leaving).opacity, getComputedStyle(mark).opacity];
      // From where each part is seen now: the leaving ones fade there, the next card comes the rest of its way.
      drop(running);
      if (flying === flight) flying = null;
      release(); clearTimeout(deadline); told?.remove();
      if (still) play(leaving, [{ opacity: gone! }, { opacity: 0 }], 0, fast, outCurve);
      const last = play(mark, [{ opacity: stamped }, { opacity: 0 }], 0, fast, outCurve);
      if (next) play(next.behind, [{ opacity: ground! }, { opacity: 0 }], 0, fast, outCurve);
      play(card, [at, { ...home, opacity: 1 }], 0, fast, outCurve);
      void last.finished.then(remove, () => {});
      deadline = setTimeout(remove, fast + slow);
      clearSettled = remove;
    },
  };
  // One let go beside panes fades as a copy where it was let go, and its place is the next card's already.
  if (letGo && still) conceal();
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', remove);
  flying = flight;
  follow();
  timeFromNextFrame(running, () => !removed);
  // A frame's callbacks run before it is painted; a task queued from them runs after.
  requestAnimationFrame(() => setTimeout(show, Math.max(0, drawnBy - now())));
  void clock.ready?.then(() => { if (!removed && flying === flight) follow(); }, () => {});
  void clock.finished.then(() => { if (!drawing()) remove(); }, () => {});
  return flight;
}
/**
 * Runs `run` once the flight's first frame is up, or at once with none in the air. Drawing the next card takes long
 * enough on a phone that the answered one would stand still under the finger until it was done. Returns what runs it at
 * once if it still waits, for a caller that is going away: either way it runs, and once.
 */
export function afterFirstFrame(run: () => void): () => void {
  if (flying) return flying.afterFirstFrame(run);
  run();
  return () => {};
}

/** A finger takes the card shown: one still giving way to it is out of the way at once. */
export const settleDeparture = () => flying?.settle();

/** How long until the next card, or what the reader shows with none left, can be seen (0 with no card giving way to it). */
export const untilShown = () => flying?.untilShown() ?? 0;

/** The next card is not answered before it can be seen, by controls outside its panel either. */
export const readerActionsHeld = () => untilShown() > 0;
