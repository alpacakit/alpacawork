/**
 * The one beat every sign of work at work keeps (the work mark's three dots, the pulses of what is still going): they
 * move once together, then stand as long, and stand still while the page is not the one in use.
 *
 * Chromium (and so the desktop app) draws the whole screen again on every frame of the display for as long as anything
 * moves, however small and however cheaply it moves; standing between beats, and while another app is in use, is what
 * makes the signs cost nothing most of the time. The sheet declares these motions paused (motion.css), so a sign that
 * appears between beats stands until the next one, then moves in step with the rest.
 */

/** The motions this beat plays, by their keyframes' names in motion.css; each is paused there until a beat plays it. */
const AT_WORK = new Set(["mark-weave-turn", "mark-weave-dot", "motion-pulse"]);
/** One beat: the work mark's whole turn (motion.css), which a pulse fills twice. The pause after it is as long. */
export const BEAT_MS = 3400;

const atWork = (doc: Document) => doc.getAnimations().filter(
  (animation): animation is CSSAnimation => AT_WORK.has((animation as Partial<CSSAnimation>).animationName ?? ""));

/**
 * Starts the beat on the page and returns what stops it. A beat starts only while the page has the focus (in the
 * desktop app: its window is the one in use); one under way when the focus leaves finishes, and the next waits for the
 * focus to come back, starting at once when it does.
 */
export function startWorkBeat(doc: Document = document): () => void {
  const view = doc.defaultView!;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let phase: "moving" | "resting" | "still" = "still";
  const settle = () => {
    // Back to where every beat starts, the pose they stand in between beats.
    for (const animation of atWork(doc)) { animation.pause(); animation.currentTime = 0; }
    phase = "resting";
    timer = setTimeout(next, BEAT_MS);
  };
  const next = () => {
    if (!doc.hasFocus()) { phase = "still"; return; }
    for (const animation of atWork(doc)) { animation.currentTime = 0; animation.play(); }
    phase = "moving";
    timer = setTimeout(settle, BEAT_MS);
  };
  const focused = () => { if (phase === "still") next(); };
  view.addEventListener("focus", focused);
  next();
  return () => {
    view.removeEventListener("focus", focused);
    clearTimeout(timer);
    for (const animation of atWork(doc)) { animation.pause(); animation.currentTime = 0; }
  };
}
