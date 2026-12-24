import { duration } from "./motion";

/**
 * The one beat every sign of work at work keeps (the work mark's three dots, the light over the words beside it, the
 * pulses of what is still going): they move together for a beat (--motion-beat), then stand as long, and stand still
 * while the page is not the one in use.
 *
 * Chromium (and so the desktop app) draws the whole screen again on every frame of the display for as long as anything
 * moves, however small and however cheaply it moves; standing between beats, and while another app is in use, is what
 * makes the signs cost nothing most of the time. The sheet declares these motions paused (motion.css): a sign that
 * appears during a beat joins it where the others are, and one that appears between beats stands until the next.
 *
 * A beat ends on a timer while its motion runs on the compositor: a page held up past the end of a beat lets the signs
 * run into their next turn, and they go back to their first pose when the timer comes. Only a hold-up of about half a
 * second or more shows.
 */

/** The motions this beat plays, by their keyframes' names in motion.css; each is paused there until a beat plays it. */
const AT_WORK = new Set(["mark-weave-turn", "mark-weave-dot", "motion-pulse", "passing-light", "passing-light-words", "plane-glide"]);

const atWork = (doc: Document) => doc.getAnimations().filter(
  (animation): animation is CSSAnimation => AT_WORK.has((animation as Partial<CSSAnimation>).animationName ?? ""));

/**
 * Starts the beat on the page. A beat starts only while the page has the focus (in the desktop app: its window is the
 * one in use); one under way when the focus leaves finishes. Without the focus the page is asked again each beat, and
 * the window's focus starts the next beat at once: a page given back its focus inside a frame hears no focus of its
 * own, so the asking is what finds it.
 */
export function startWorkBeat(doc: Document = document) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let phase: "moving" | "resting" | "waiting" = "waiting";
  let began = 0;
  const after = (ms: number, then: () => void) => { clearTimeout(timer); timer = setTimeout(then, ms); };
  const next = () => {
    const beat = duration("beat");
    // The sheet not read yet: nothing moves rather than a beat of no length coming again and again.
    if (!beat) return;
    if (!doc.hasFocus()) { phase = "waiting"; after(beat, next); return; }
    for (const animation of atWork(doc)) { animation.currentTime = 0; animation.play(); }
    phase = "moving";
    began = Date.now();
    after(beat, settle);
  };
  const settle = () => {
    // Back to where every beat starts, the pose they stand in between beats.
    for (const animation of atWork(doc)) { animation.pause(); animation.currentTime = 0; }
    phase = "resting";
    after(duration("beat"), next);
  };
  // A sign that appears during a beat joins it where the others are; one whose motion is over by then waits for the
  // next beat, as playing it past its end would start it over.
  doc.addEventListener("animationstart", event => {
    if (phase !== "moving" || !AT_WORK.has((event as AnimationEvent).animationName)) return;
    const passed = Date.now() - began;
    for (const animation of atWork(doc)) if (animation.playState !== "running") {
      animation.currentTime = passed;
      if (passed < Number(animation.effect?.getComputedTiming().endTime)) animation.play();
    }
  });
  doc.defaultView?.addEventListener("focus", () => { if (phase === "waiting") next(); });
  next();
}
