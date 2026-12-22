import { duration, easing, reducedMotion, stillCopy } from "@/lib/motion";
import { unnameReader } from "./reader-copy";
import type { Answer } from "./next-question";
import { RING_OPEN, stampLabel, stampPlace } from "./stamp";

/** Which way the answered card leaves the screen, as x and y. */
const AWAY: Record<Answer, [number, number]> = { send: [1, 0], done: [1, 0], stop: [0, 1], hold: [-1, 0] };

/** A stamped copy still holding: `leave` sends it off now. */
export type Flight = { leave: () => void; untilLeaving: () => number };
/** The one stamped copy that has not yet started to leave: stamping another sends it off at once. */
let holding: Flight | null = null;

/**
 * The answered card is copied where it stands, stamped, and held still while the stamp says what was done, one part
 * moving at a time: the stamp appears with its words, its ring closes, its glyph lands, all rests, and only then does
 * the copy leave the way the answer went, off the next card, which the real reader already shows still under it
 * (motion.css, Stamp). Every way of answering leaves through here, in the same rhythm; nothing waits on delivery. The
 * submission was saved locally before this copy was made. A card carried by a finger goes on at once from where it was
 * let go, at the finger's speed, its stamp going on from where the finger had brought it. With reduced motion the
 * stamp fades in whole, is held to be read, and the copy fades. The copy
 * is decoration: it takes no input and removes itself; while it holds, it keeps presses from reaching the next card it
 * covers: a second click of the same button does nothing, and a press after that, or a key outside a
 * field, sends the copy off at once.
 * Returns the hold, to cut short (`leave`: the card was left).
 */
let flights = 0;
/** Whether an answered card's copy is on the page now, held or flying: the reader has already shown it leaving. */
export const cardFlying = () => flights > 0;

/** A card as a finger let go of it: its speed (px/ms), and how far its stamp had come, in ms of the ring closing and the glyph landing. */
export type Release = { speed: number; stamped: number };
/**
 * How the finger let go of the card it carries, or undefined when no finger carries it (swipe-answer
 * writes it in `data-carried`). Captured when submission starts, before the gesture releases the live panel's pose.
 */
export const departureRelease = (): Release | undefined => {
  const carried = document.querySelector('aside[data-reader-mode][data-carried]')?.getAttribute('data-carried');
  if (carried == null) return undefined;
  const [speed = 0, stamped = 0] = carried.split(" ").map(Number);
  return { speed, stamped };
};

/** `letGo`: how a finger let go of a card it carried (departureRelease); a card let go is not held. */
export function flyAway(answer: Answer, stamp: string, letGo?: Release): Flight | null {
  const card = document.querySelector<HTMLElement>("aside[data-reader-mode]");
  if (!card) return null;
  holding?.leave();
  if (document.visibilityState === 'hidden') return null;
  const style = getComputedStyle(card);
  const parsedOpacity = Number.parseFloat(style.opacity);
  const cardOpacity = Number.isNaN(parsedOpacity) ? 1 : parsedOpacity;
  // The viewport is read before the copy is placed: reading it afterwards would lay the newly placed copy out.
  const viewWidth = innerWidth, viewHeight = innerHeight;
  const transform = style.transform || "none";
  // As laid out, fractions of a pixel included: a rounded copy would shift what stands in its middle and at its right edge.
  const width = Number.parseFloat(style.width) || card.offsetWidth, height = Number.parseFloat(style.height) || card.offsetHeight;
  // The phone's sheet is a positioned ancestor. Convert the transformed card to viewport coordinates before
  // placing its decorative copy on the page; offsetTop/Left belong to that ancestor, not to the screen.
  const rect = card.getBoundingClientRect();
  const [ox, oy] = (style.transformOrigin || "0 0").split(" ").map(Number.parseFloat);
  const matrix = transform === "none" ? null : new DOMMatrix(transform);
  const corners = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) =>
    matrix ? new DOMPoint(x! - ox!, y! - oy!).matrixTransform(matrix) : { x: x! - ox!, y: y! - oy! });
  // Where it is laid out: the drawn box without its transform, nor its own translate (a card still coming in from the
  // side), which the copy keeps as it was drawn and lets go of as it arrives.
  const [tx = 0, ty = 0] = style.translate === "none" ? [] : style.translate.split(" ").map(Number.parseFloat);
  const box = { left: rect.left - Math.min(...corners.map(p => p.x + ox!)) - tx,
    top: rect.top - Math.min(...corners.map(p => p.y + oy!)) - ty, width, height };
  // The timing tokens are read before anything is placed on the page: reading the page's style after that would lay out
  // the copy it was just given, in the middle of starting the departure.
  const reduced = reducedMotion();
  const cross = duration("fling"), fast = duration("fast"), base = duration("base"), slow = duration("slow");
  const close = duration("stamp"), rest = duration("stamp-rest"), read = duration("read");
  const outCurve = easing("out"), closeCurve = easing("in-out"), landCurve = easing("stamp"), flingCurve = easing("fling");
  // A card still coming in (opened a moment ago) goes on coming in as its copy: from as it was seen to whole and in
  // place, in the time the card had left, so its stamp is read on the whole card and it leaves from there. Read before
  // anything is placed on the page, so reading it does not lay out the copy.
  const coming = Math.max(0, ...(card.getAnimations?.() ?? []).map(each => Number(each.effect?.getComputedTiming().endTime ?? 0) - Number(each.currentTime ?? 0))
    .filter(Number.isFinite));
  // Copied as it is seen, what was still moving in it (its column coming into place) held where it was.
  const { copy: ghost, place, remove: removeCopy } = stillCopy(card);
  unnameReader(ghost);
  ghost.setAttribute("data-flying-card", answer);
  Object.assign(ghost.style, { position: "fixed", inset: "auto", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`,
    height: `${box.height}px`, margin: "0", transform, transition: "none", borderRadius: style.borderRadius, borderColor: style.borderColor, boxShadow: style.boxShadow, zIndex: "var(--layer-flying-card)", transformOrigin: style.transformOrigin });
  const mark = document.createElement("div");
  mark.setAttribute("data-stamp", "");
  mark.className = `${stampPlace} z-50`;
  // In the middle of what still shows of a card carried aside, as the swipe's preview is.
  mark.style.translate = `calc(-50% - ${(matrix?.m41 ?? 0) / 2}px) 0`;
  mark.append(stampLabel(answer, stamp));
  ghost.append(mark);
  place();
  flights++;
  const arrival = coming > 0 ? ghost.animate([{ opacity: ghost.style.opacity || 1, translate: ghost.style.translate || "none" }, { opacity: 1, translate: "none" }],
    { duration: coming, easing: outCurve, fill: "forwards" }) : null;
  if (arrival) void arrival.finished.catch(() => {}); // Freezing the arrival cancels its owned animation.
  /** As much of the copy as shows now: what it leaves from, its arrival ended where it is. */
  const shown = () => {
    if (arrival && arrival.playState !== 'finished') {
      // Freeze only the properties this arrival owns. commitStyles can throw after a surface has been detached.
      const drawn = getComputedStyle(ghost);
      ghost.style.opacity = drawn.opacity;
      ghost.style.translate = drawn.translate;
      arrival.cancel();
      const opacity = Number.parseFloat(drawn.opacity);
      return Number.isNaN(opacity) ? 1 : opacity;
    }
    // A finished arrival ends whole; otherwise the copy has the opacity its card had, already read when copied.
    return arrival ? 1 : cardOpacity;
  };
  // Departure starts at local submission; this hold only makes a button's stamp readable. Under a finger the stamp is
  // already there, and what is left of it plays as the card goes.
  const appear = letGo ? 0 : fast;
  const showing = mark.animate([{ opacity: 0 }, { opacity: 1 }],
    { duration: appear, easing: outCurve, fill: "both" });
  // The ring's line is drawn by its dash offset, which the compositor does not move alone: one 38px circle, for less than 0.3s.
  const drawn = reduced ? [] : [
    mark.querySelector("[data-stamp-ring]")!.animate([{ strokeDashoffset: RING_OPEN }, { strokeDashoffset: 0 }],
      { duration: close, delay: appear, easing: letGo ? "linear" : closeCurve, fill: "both" }),
    mark.querySelector("[data-stamp-glyph]")!.animate([{ opacity: 0, scale: 0.4 }, { opacity: 1, scale: 1 }],
      { duration: base, delay: appear + close, easing: landCurve, fill: "both" }),
  ];
  if (letGo) for (const each of drawn) each.currentTime = letGo.stamped;
  const hold = letGo ? 0 : reduced ? appear + read : appear + close + base + rest, called = performance.now();
  // Counted on the stamp's own time line: a stamp that starts showing late (the next card being drawn first) is
  // still held whole; before it starts, all of the hold is still to come. (Something
  // with no time line, such as a test's stand-in, is counted from now.)
  const left = () => showing.startTime === undefined ? hold - (performance.now() - called)
    : showing.startTime === null ? hold : hold - (Number(document.timeline.currentTime) - Number(showing.startTime));
  // A press this soon is the same click again.
  const shield = hold ? document.createElement("div") : null, again = () => left() > hold - base;
  if (shield) {
    shield.setAttribute("aria-hidden", "true");
    Object.assign(shield.style, { position: "fixed", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`,
      zIndex: "var(--layer-flying-card)", touchAction: "none" });
    for (const kind of ["pointerdown", "pointerup", "click", "dblclick", "contextmenu"]) shield.addEventListener(kind, event => {
      event.preventDefault(); event.stopPropagation();
      // A later press is the person moving on: the copy goes now.
      if (kind === "pointerdown" && !again()) handle.leave();
    });
    document.body.append(shield);
  }
  // A key that acts (a letter such as H, Space, Enter, Escape, Delete) is not taken by the next card hidden under the
  // stamp: like a press, it sends the copy off. Typing in a field, moving the focus (Tab,
  // Shift+Tab) and the browser's own keys go on as they are.
  const key = (event: KeyboardEvent) => {
    const acts = event.key.length === 1 || ["Enter", "Escape", "Backspace", "Delete"].includes(event.key);
    if (!acts || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.target instanceof Element
      && event.target.closest("input, textarea, select, [contenteditable=true], [contenteditable='']")) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (!again()) handle.leave();
  };
  if (shield) window.addEventListener("keydown", key, true);
  let gone: Animation | null = null, timer: ReturnType<typeof setTimeout> | undefined, deadline: ReturnType<typeof setTimeout> | undefined;
  let removed = false;
  const visibility = () => { if (document.visibilityState === 'hidden') remove(); };
  /** The stamp's hold ends: the next card takes presses and keys again, whether the copy flies off or is taken away. */
  const release = () => {
    clearTimeout(timer);
    shield?.remove();
    window.removeEventListener("keydown", key, true);
    if (holding === handle) holding = null;
  };
  const remove = () => {
    if (removed) return;
    removed = true;
    clearTimeout(deadline);
    release();
    window.removeEventListener('pagehide', remove);
    document.removeEventListener('visibilitychange', visibility);
    flights--;
    arrival?.cancel(); showing.cancel(); for (const each of drawn) each.cancel(); gone?.cancel();
    removeCopy();
  };
  const end = (animation: Animation) => {
    release();
    gone = animation;
    void animation.finished.then(remove, remove);
  };
  const [x, y] = AWAY[answer], past = 8;
  const awayX = x > 0 ? viewWidth - box.left + past : x < 0 ? -(box.left + width + past) : 0;
  const awayY = y > 0 ? viewHeight - box.top + past : 0;
  // A card as wide as the screen, or one going down, goes whole. One going over the panes beside it fades on its way.
  const beside = x !== 0 && width < viewWidth - 1;
  const handle: Flight = {
    untilLeaving: () => gone ? 0 : Math.max(0, left()),
    leave() {
      if (removed || gone) return;
      const from = shown();
      // Let go by a finger, it goes on evenly at the finger's speed, within fast..base.
      const way = Math.abs(awayX - (matrix?.m41 ?? 0));
      const time = letGo?.speed ? Math.min(base, Math.max(fast, way / Math.abs(letGo.speed))) : cross;
      // What is left of its stamp is hurried to be whole by half the way, so a short flick is seen answered too.
      if (letGo) for (const each of drawn) each.playbackRate = Math.max(1, (close + base - letGo.stamped) / (time / 2));
      end(ghost.animate(reduced ? [{ opacity: from }, { opacity: 0 }]
        : [{ transform, opacity: from }, { opacity: from, offset: beside ? 0.25 : 0.5 }, { transform: `translate(${awayX}px, ${awayY}px)`, opacity: beside ? 0 : from }],
        { duration: reduced ? cross : time, easing: reduced ? outCurve : letGo ? "linear" : flingCurve, fill: "forwards" }));
    },
  };
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', remove);
  // Decoration has a bounded lifetime even if its animation is cancelled, paused or never acquires a timeline.
  const recovery = cross + slow;
  const guard = () => {
    clearTimeout(deadline);
    deadline = setTimeout(remove, coming + Math.max(0, left()) + recovery);
  };
  guard();
  // The stamp's native animation can acquire its timeline after creation. Its bounded recovery follows the same clock as
  // the hold, rather than collecting a still-readable copy while the hold is legitimately waiting for it.
  void showing.ready?.then(() => { if (!removed) guard(); }, remove);
  void showing.finished.catch(remove);
  for (const each of drawn) void each.finished.catch(() => {}); // Cancelled with the copy.
  if (!hold) handle.leave();
  else {
    holding = handle;
    const wait = () => { if (removed) return; const rest = left(); if (rest > 0) timer = setTimeout(wait, rest); else handle.leave(); };
    timer = setTimeout(wait, hold);
  }
  return handle;
}

/** How long until the stamped copy on screen starts to leave (0 when none holds): what follows it waits as long. */
export const untilLeaving = () => holding?.untilLeaving() ?? 0;

/** A resting copy shields the next reader action, including controls outside its panel. A carried swipe holds none. */
export const readerActionsHeld = () => untilLeaving() > 0;
