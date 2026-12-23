import { duration, easing, reducedMotion, stillCopy } from "@/lib/motion";
import { behindPose, coverCard, paperOf, putAway, takeNextCard } from "./next-card";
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
/** The one answered card still giving way to the next, with how long the next is still covered. */
let flying: Flight & { untilShown: () => number } | null = null;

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

/** How far past the screen's edge a carried card goes, its shadow included. */
const AWAY_PAST = 8;

/**
 * The answered card gives way to the next in one rhythm (motion.css, Stamp): the stamp is made whole and rests, still in
 * the middle, over what is left of the card; then it goes and the next card rises from behind. The real reader already
 * shows the next card under all of this, so nothing waits on delivery. A pressed answer's card stays under its stamp,
 * out of focus, and fades with it; one let go by a finger (`letGo`: departureRelease) goes on off the screen the way it
 * was carried, leaving a blank one, or fades where it was let go when panes stand beside it, its stamp staying where it
 * is and finishing whatever was left to draw. With reduced motion the stamp is whole at once, held to be read, and goes,
 * and nothing moves.
 * All of it runs on one time line, so cutting the hold short is only moving that line on.
 * The leaving card and its stamp are decoration: they take no input and remove themselves. Until the next card can be seen,
 * nothing answers it, however the one before was answered: a second click of the same button does nothing, and a press or a
 * finger after that, or a key outside a field, only sends the stamp off at once.
 */
export function flyAway(answer: Answer, words: string, letGo?: Release): Flight | null {
  const card = document.querySelector<HTMLElement>("aside[data-reader-mode]");
  if (!card) return null;
  flying?.settle();
  if (document.visibilityState === 'hidden') return null;
  // Everything is read before anything is placed on the page: a read after that would lay out the copy in the middle of
  // starting the departure.
  const style = getComputedStyle(card);
  const viewWidth = innerWidth;
  const transform = style.transform || "none";
  const carried = transform === "none" ? 0 : new DOMMatrix(transform).m41;
  // As laid out, fractions of a pixel included: a rounded copy would shift what stands in its middle and at its right edge.
  const width = Number.parseFloat(style.width) || card.offsetWidth, height = Number.parseFloat(style.height) || card.offsetHeight;
  // Laid out where it is drawn, less what moves it (all about its middle): the copy moves by the same.
  const rect = card.getBoundingClientRect();
  const [tx = 0, ty = 0] = !style.translate || style.translate === "none" ? [] : style.translate.split(" ").map(Number.parseFloat);
  const box = { left: rect.left + (rect.width - width) / 2 - carried - tx, top: rect.top + (rect.height - height) / 2 - ty };
  const reduced = reducedMotion(), paper = paperOf(card);
  // The overview beside it tells of the same card, so it goes over to the next one with it, not under the stamp.
  const beside = reduced ? null : [...document.querySelectorAll<HTMLElement>("[data-widget-right]")].find(each => !card.contains(each) && each.offsetWidth) ?? null;
  const besideBox = beside?.getBoundingClientRect(), besidePaper = beside && paperOf(beside);
  const fast = duration("fast"), base = duration("base"), read = duration("read");
  const draw = duration("stamp"), fling = duration("fling"), rise = duration("rise");
  const outCurve = easing("out"), turnCurve = easing("in-out"), landCurve = easing("pop"), riseCurve = easing("rise");
  // A card still coming in (opened, or risen from behind, a moment ago) goes on coming in as its copy.
  const coming = Math.max(0, ...(card.getAnimations?.() ?? []).map(each => Number(each.effect?.getComputedTiming().endTime ?? 0) - Number(each.currentTime ?? 0))
    .filter(Number.isFinite));

  // When each part comes, from the answer on. Under a finger the stamp is drawn already: what is left closes first (the less
  // was left, the sooner), then its disc lands, and it rests as long as a pressed one.
  const from = letGo ? stampDrawn(letGo.drawn, letGo.whole !== null) : null;
  const closing = letGo && letGo.drawn < 1 ? fling / 3 + base * (1 - letGo.drawn) : 0;
  const landing = letGo ? closing - (letGo.whole ?? 0) : 0;
  const go = reduced ? fast + read : letGo ? Math.max(closing, landing + fling / 3) + draw + fast : fast * 0.75 + draw + base;
  const up = reduced ? go : go + fling / 2, end = reduced ? go + fast : up + rise;
  // From when what the reader shows next can be seen under its fading cover.
  const seen = reduced ? go + fling / 2 : up + rise / 3;

  const { copy: ghost, place, remove: removeCopy } = stillCopy(card);
  unnameReader(ghost);
  ghost.setAttribute("data-flying-card", answer);
  const layer = { position: "fixed", inset: "auto", left: `${box.left}px`, top: `${box.top}px`, width: `${width}px`, height: `${height}px`,
    margin: "0", zIndex: "var(--layer-flying-card)" };
  Object.assign(ghost.style, layer, { transform, transition: "none", borderRadius: style.borderRadius, borderColor: style.borderColor, boxShadow: style.boxShadow });
  const veil = document.createElement("div");
  // A pressed answer's card stays where it is, so it keeps its colors and shapes, only out of focus: under plain paper the
  // whole pane would be one empty color until the next card's words come.
  veil.className = `absolute inset-0 z-50 ${letGo ? "[background:var(--card-paper)]" : "backdrop-blur-[4px] [background:color-mix(in_oklab,var(--card-paper)_45%,transparent)]"}`;
  ghost.append(veil);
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
  for (const each of [ghost, over]) each.style.setProperty("--card-paper", paper);
  const told = beside && stillCopy(beside);
  if (told) Object.assign(told.copy.style, layer, { left: `${besideBox!.left}px`, top: `${besideBox!.top}px`, width: `${besideBox!.width}px`, height: `${besideBox!.height}px`, backgroundColor: besidePaper });
  place(); told?.place();
  ghost.after(over);

  clearSettled?.();
  const own = {}, next = reduced ? null : takeNextCard(card, own);
  // A card let go stands aside from its place, so with reduced motion too a blank one is under it as it fades.
  const cover = next || letGo ? coverCard(card) : null;
  const blank = cover?.firstElementChild as HTMLElement | undefined;
  if (next) next.sheet.hidden = true;
  const running: Animation[] = [];
  /** One part of the time line: `at` and `time` in ms from the answer. What comes in is there from the start; what goes waits as it was. */
  const play = (element: Element, frames: Keyframe[], at: number, time: number, curve: string, comes = true, rest = 0) => {
    const animation = element.animate(frames, { delay: at, duration: time, endDelay: rest, easing: curve, fill: comes ? "both" : "forwards" });
    void animation.finished.catch(() => {}); // Cancelled with the rest.
    running.push(animation);
    return animation;
  };
  const part = (name: string) => mark.querySelector(`[data-stamp-${name}]`)!;
  if (coming > 0) play(ghost, [{ opacity: ghost.style.opacity || 1, translate: ghost.style.translate || "none", scale: style.scale || "none" },
    { opacity: 1, translate: "none", scale: "none" }], 0, coming, outCurve);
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
  // The card's own words are not read any more under the stamp.
  play(veil, [{ opacity: from?.veil ?? 0 }, { opacity: letGo ? 0.95 : 1 }], 0, letGo ? fling / 3 : fast, outCurve);
  const away = letGo && !reduced && width >= viewWidth - 1 ? (carried || (answer === "hold" ? -1 : 1)) < 0 ? -(box.left + width + AWAY_PAST) : viewWidth - box.left + AWAY_PAST : 0;
  const left = away ? play(ghost, [{ transform }, { transform: `translateX(${away}px)` }], 0, fling, "linear")
    : play(ghost, [{ opacity: 0 }], letGo ? 0 : go, reduced ? fast : letGo ? fling : base, turnCurve, false);
  play(mark, [{ opacity: 1 }, { opacity: 0 }], go, letGo || reduced ? fast : fling, "linear", false);
  if (told) play(told.copy, [{ opacity: 1 }, { opacity: 0 }], up, fast, "linear", false);
  if (reduced && blank) play(blank, [{ opacity: 1 }, { opacity: 0 }], go, fast, "linear", false);
  if (next && blank) {
    const start = behindPose(Math.min(1, Math.abs(carried) / width)), waits = behindPose(1);
    for (const each of [card, blank]) {
      play(each, letGo ? [start, waits] : [waits, waits], 0, fling, "linear");
      play(each, [waits, { translate: "0px 0px", scale: "1" }], up, rise, riseCurve, false);
    }
    // Under a pressed answer's card the next one's words come as that one's go, with no empty moment between them.
    if (letGo) play(blank, [{ opacity: 1 }, { opacity: 0 }], up + rise * 0.07, rise * 0.8, riseCurve, false);
    else play(blank, [{ opacity: 1 }, { opacity: 0 }], go, base * 1.3, "linear", false);
    play(next.behind, [{ opacity: 1 }, { opacity: 0 }], up, rise * 2 / 3, turnCurve, false);
  }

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
    const acts = event.key.length === 1 || ["Enter", "Escape", "Backspace", "Delete"].includes(event.key);
    if (!acts || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.target instanceof Element
      && event.target.closest("input, textarea, select, [contenteditable=true], [contenteditable='']")) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (!again()) flight.leave();
  };
  window.addEventListener("keydown", key, true);
  let timer: ReturnType<typeof setTimeout> | undefined, deadline: ReturnType<typeof setTimeout> | undefined;
  let removed = false;
  /** The next card can be seen: it takes presses and keys again. */
  const release = () => {
    clearTimeout(timer);
    shield.remove();
    window.removeEventListener("keydown", key, true);
  };
  const remove = () => {
    if (removed) return;
    removed = true;
    clearTimeout(deadline);
    release();
    if (flying === flight) flying = null;
    if (clearSettled === remove) clearSettled = null;
    window.removeEventListener('pagehide', remove);
    document.removeEventListener('visibilitychange', visibility);
    for (const each of running) each.cancel();
    putAway(next, own);
    if (cover) cover.hidden = true;
    over.remove(); removeCopy(); told?.remove();
  };
  const visibility = () => { if (document.visibilityState === 'hidden') remove(); };
  /** The shield and the end follow the time line; the end is also bounded when that never runs (paused, or no time line). */
  const follow = () => {
    clearTimeout(timer); clearTimeout(deadline);
    const wait = () => { const rest = seen - now(); if (rest > 0) timer = setTimeout(wait, rest); else release(); };
    wait();
    deadline = setTimeout(remove, Math.max(0, end - now()) + duration("slow"));
  };
  const flight: NonNullable<typeof flying> = {
    untilShown: () => Math.max(0, seen - now()),
    leave() {
      if (removed || now() >= go) return;
      for (const each of running) if (Number(each.currentTime ?? 0) < go) each.currentTime = go;
      follow();
    },
    settle() {
      if (removed) return;
      const pose = blank && getComputedStyle(card), covered = blank && getComputedStyle(blank).opacity;
      const at = pose && { translate: pose.translate, scale: pose.scale }, still = { translate: "0px 0px", scale: "1" };
      const ground = next && getComputedStyle(next.behind).opacity;
      const [gone, stamped] = [getComputedStyle(ghost).opacity, getComputedStyle(mark).opacity];
      // From where each part is seen now: the leaving ones fade there, the next card comes the rest of its way.
      for (const each of running) if (each !== left || !away) each.cancel();
      if (flying === flight) flying = null;
      release(); clearTimeout(deadline); told?.remove();
      if (!away) play(ghost, [{ opacity: gone }, { opacity: 0 }], 0, fast, outCurve);
      const last = play(mark, [{ opacity: stamped }, { opacity: 0 }], 0, fast, outCurve);
      if (blank && at) {
        if (next) play(next.behind, [{ opacity: ground! }, { opacity: 0 }], 0, fast, outCurve);
        play(card, [at, still], 0, fast, outCurve);
        play(blank, [{ ...at, opacity: covered! }, { ...still, opacity: 0 }], 0, fast, outCurve);
      }
      void last.finished.then(remove, () => {});
      deadline = setTimeout(remove, fast + duration("slow"));
      clearSettled = remove;
    },
  };
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', remove);
  flying = flight;
  follow();
  void clock.ready?.then(() => { if (!removed && flying === flight) follow(); }, () => {});
  void clock.finished.then(remove, () => {});
  return flight;
}
/** A finger takes the card shown: one still giving way to it is out of the way at once. */
export const settleDeparture = () => flying?.settle();

/** How long until the next card, or what the reader shows with none left, can be seen (0 when nothing covers it). */
export const untilShown = () => flying?.untilShown() ?? 0;

/** The next card is not answered before it can be seen, by controls outside its panel either. */
export const readerActionsHeld = () => untilShown() > 0;
