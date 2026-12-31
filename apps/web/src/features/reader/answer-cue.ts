import { useLayoutEffect, useMemo } from 'react';
import { duration, easing, reducedMotion } from '@/lib/motion';
import { answerFace, chipKey, chipSelector, desktopAnswers, slideChips, stopAnswerChips } from '@/features/coordinator/editor/answer-chips';
import { clamp, endOf, lengthFor, resting, retarget, sampleAt, transition, type Box, type Leg } from './answer-cue-motion';
import { become, boxOf, fly, lookOf, shapeOf, stillOf, type Look, type Shape } from './answer-cue-view';

type Press = { button: HTMLElement; task: string; question: string; n: string; answer: string; adds: boolean };
type Session = {
  source: symbol; press: Press; frameId: number; waiting: number; view: Shape | null; leaving: HTMLElement | null; leavingFlight: Animation | null;
  leavingFade: { at: number; opacity: number } | null; hiding: boolean; chip: { box: Box; look: Look } | null;
  leg: Leg | null; start: number; handed: number; pending: boolean; to: Box | null; answer: string | null;
};
/** The compositor draws between these points; at 120 Hz a straight piece of the arc stays within half a pixel. */
const keyframeGap = 8;
/** How far ahead (ms) the compositor is given a page's first flight. */
const lead = 100;
const moved = (a: Box, b: Box) => (['x', 'y', 'width', 'height'] as const).some(key => Math.abs(a[key] - b[key]) > 0.5);

/** One shape per question across the reader and time notes. Each press changes only its destination and source. */
class AnswerCues {
  private sessions = new Map<string, Session>();
  private fades = new Map<Animation, symbol>();
  private watching = false;
  /**
   * Whether this page has shown a whole flight. The first can stop the screen for half a second while the graphics
   * process prepares how to draw it (a newly installed app has none of that prepared), and the compositor's clock runs
   * on: given the whole flight, it would be over before it was seen. So the first is given a little at a time and waits
   * at the end of what it was given; later ones are given whole, which a busy page cannot stop.
   */
  private flown = false;
  private reduced: MediaQueryList | null = null;
  // The chips that carry the hiding mark. The editor may replace a chip, or reuse one for another question, at any
  // time; the marks follow before it is painted.
  private marked = new Set<Element>();
  private replaced = new MutationObserver(() => this.mark());

  private watch() {
    if (this.watching) return;
    this.watching = true;
    window.addEventListener('resize', this.clear);
    document.addEventListener('visibilitychange', this.clear);
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)');
    this.reduced.addEventListener('change', this.clear);
    this.replaced.observe(document.body, { childList: true, subtree: true, attributeFilter: ['data-answer-task', 'data-answer-question', 'data-answer-n'] });
  }

  clear = () => {
    for (const [key, session] of this.sessions) this.finish(key, session);
    stopAnswerChips();
    this.release();
  };

  private release() {
    for (const animation of this.fades.keys()) animation.cancel();
    this.fades.clear();
    window.removeEventListener('resize', this.clear);
    document.removeEventListener('visibilitychange', this.clear);
    this.reduced?.removeEventListener('change', this.clear);
    this.reduced = null;
    this.replaced.disconnect();
    this.watching = false;
  }

  private idle() {
    if (!this.sessions.size && !this.fades.size) this.release();
  }

  private finish(key: string, session: Session) {
    cancelAnimationFrame(session.frameId);
    for (const animation of [...session.view?.flight ?? [], ...(session.leavingFlight ? [session.leavingFlight] : [])]) animation.cancel();
    session.view?.shape.remove(); session.leaving?.remove();
    this.conceal(session, false);
    this.sessions.delete(key);
    this.idle();
  }

  clearSource(source: symbol) {
    for (const [key, session] of this.sessions) if (session.source === source) this.finish(key, session);
    for (const [animation, owner] of this.fades) if (owner === source) { animation.cancel(); this.fades.delete(animation); }
    if (!this.sessions.size && !this.fades.size) stopAnswerChips();
    this.idle();
  }

  press = (press: Press, source: symbol) => {
    if (!desktopAnswers() || document.hidden) return;
    const key = chipKey(press.task, press.question, press.n), existing = this.sessions.get(key);
    if (existing) {
      existing.press = press;
      existing.source = source;
      existing.waiting = 0;
      this.conceal(existing, press.adds);
      slideChips(key, press.adds ? 0 : duration('fast'));
      return;
    }
    const face = answerFace(press.task, press.question, press.n);
    const session: Session = { source, press, frameId: 0, waiting: 0, view: null, leaving: null, leavingFlight: null, leavingFade: null, hiding: false,
      chip: face ? { box: boxOf(face), look: lookOf(face) } : null, leg: null, start: 0, handed: 1, pending: false, to: null, answer: null };
    this.sessions.set(key, session);
    this.watch();
    if (!reducedMotion()) {
      this.conceal(session, press.adds);
      if (press.adds && face) session.leaving = stillOf(face, key);
      slideChips(key, press.adds ? 0 : duration('fast'));
    }
    session.frameId = requestAnimationFrame(now => this.step(key, session, now));
  };

  /**
   * The answer's chip stays hidden under its flight. A mark on the chip, not a style sheet: WebKit takes about 70 ms to
   * drop a removed sheet's rules, a stall the landing would show.
   */
  private conceal(session: Session, hide: boolean) {
    session.hiding = hide;
    this.mark();
  }

  private mark() {
    const hidden = new Set<Element>();
    for (const { hiding, press: { task, question, n } } of this.sessions.values())
      if (hiding) for (const chip of document.querySelectorAll(chipSelector(task, question, n))) hidden.add(chip);
    for (const chip of this.marked) if (!hidden.has(chip)) chip.removeAttribute('data-answer-cue-hidden');
    for (const chip of hidden) if (!this.marked.has(chip)) chip.setAttribute('data-answer-cue-hidden', '');
    this.marked = hidden;
  }

  private step(key: string, session: Session, stamp: number) {
    const { press } = session;
    if (!press.button.isConnected) { this.finish(key, session); return; }
    const face = answerFace(press.task, press.question, press.n, press.answer);
    const destination = press.adds && face ? boxOf(face) : null;
    // The draft commits after the press. Only this loop waits for its current destination, never an old callback.
    if (press.adds && (!destination || destination.width === 0)) {
      if (session.view || ++session.waiting > 30) { this.finish(key, session); return; }
      session.frameId = requestAnimationFrame(time => this.step(key, session, time));
      return;
    }
    if (reducedMotion()) {
      if (face && press.adds) {
        const fade = face.animate([{ opacity: 0 }, { opacity: 1 }], { duration: duration('fast'), easing: easing('out') });
        this.fades.set(fade, session.source);
        const finished = () => { this.fades.delete(fade); this.idle(); };
        void fade.finished.then(finished, finished);
      }
      this.finish(key, session); return;
    }
    // The timeline's time, which the flight's animations start from.
    const now = Number(document.timeline?.currentTime ?? stamp), toward = press.adds ? 1 : 0;
    const to = press.adds ? destination! : boxOf(press.button);
    // A new shape is drawn once at its start, then moves from at most a frame before now: a slow first frame (the
    // press's own work) is not skipped, as it would be if the flight began when the shape was made.
    if (session.pending) {
      session.start = Math.max(session.start, now - 1000 / 60);
      session.pending = false;
      for (const animation of [...session.view!.flight, ...(session.leavingFlight ? [session.leavingFlight] : [])]) animation.startTime = session.start;
    }
    // No frame came before the shape reached the end of what the compositor was given: it goes on from there.
    if (session.leg && session.handed < endOf(session.leg)) {
      const waited = Math.max(0, now - session.start - session.handed * session.leg.length);
      session.start += waited;
      if (session.leavingFade) session.leavingFade.at += waited;
    }
    // A destination that moves is joined like a changed answer, from where the shape is and how fast it goes.
    const changes = transition(session.leg?.toward ?? null, toward, session.answer !== null && session.answer !== press.answer);
    const action = changes === 'continue' && session.to && moved(session.to, to) ? 'retarget' : changes;
    if (action === 'start') {
      const from = press.adds ? boxOf(press.button) : session.chip?.box;
      const chip = press.adds ? lookOf(face!) : session.chip?.look;
      if (!from || !chip) { this.finish(key, session); return; }
      session.view = shapeOf(key, lookOf(press.button), chip);
      // The shape already holds this answer's chip: it is not read again below.
      if (press.adds) session.answer = press.answer;
      session.leg = { from: resting(from, press.adds ? 0 : 1), toward, velocity: null, correction: null, length: lengthFor(duration('slow'), from, to) };
      session.start = now;
      session.pending = true;
    } else if (action === 'turn' || action === 'retarget') {
      // Where the shape is now and how fast it moves, from the path it is on.
      const leg = session.leg!, at = (now - session.start) / leg.length, step = 1 / leg.length;
      const current = sampleAt(leg, session.to!, Math.min(endOf(leg), at)), before = sampleAt(leg, session.to!, Math.min(endOf(leg), at) - step).box;
      const velocity = { x: current.box.x - before.x, y: current.box.y - before.y, width: current.box.width - before.width, height: current.box.height - before.height };
      if (action === 'turn') {
        if (toward === 0 && session.leaving && !session.leavingFade) session.leavingFade = { at: now, opacity: this.leavingOpacity(session, current.box) };
        session.leg = { from: current, toward, velocity, correction: null, length: lengthFor(duration('slow'), current.box, to) };
        session.start = now;
      } else {
        session.leg = retarget(leg, to, at, current.box, velocity, duration('fast'));
      }
    }
    let changed = action !== 'continue';
    if (press.adds && session.answer !== press.answer) { become(session.view!, face!); session.answer = press.answer; changed = true; }
    const { leg, handed } = session;
    if (handed < endOf(leg!) && session.start + handed * leg!.length - now < lead / 2) changed = true;
    if (changed) { session.to = to; this.fly(session, now); }
    if (session.leavingFade && now >= session.leavingFade.at + duration('fast')) { session.leaving?.remove(); session.leaving = null; }
    if (now - session.start >= endOf(leg!) * leg!.length) { this.flown = true; this.finish(key, session); return; }
    session.frameId = requestAnimationFrame(time => this.step(key, session, time));
  }

  /** The chip being replaced shows through as the shape moves away from it. */
  private leavingOpacity(session: Session, box: Box) {
    const to = session.to!;
    return clamp(Math.hypot(box.x - to.x, box.y - to.y) / (to.height * 1.5));
  }

  /** Give the compositor the flight from now, whole or its next piece: the shape and the chip it replaces, on the same clock. */
  private fly(session: Session, now: number) {
    const leg = session.leg!, last = endOf(leg), at = Math.min(last, (now - session.start) / leg.length);
    const end = session.handed = this.flown ? last : Math.min(last, at + lead / leg.length);
    const span = (end - at) * leg.length, count = Math.max(1, Math.ceil(span / keyframeGap));
    const times = Array.from({ length: count + 1 }, (_, i) => at + (end - at) * i / count);
    const samples = times.map(progress => sampleAt(leg, session.to!, progress));
    const start = session.pending ? null : now;
    fly(session.view!, samples, start, span);
    const { leaving, leavingFade: fade } = session;
    if (!leaving) return;
    // The copy is the chip as it was pressed (session.chip), so its size is known without reading layout.
    if (!fade && session.chip) {
      const to = session.to!, { width, height } = session.chip.box;
      leaving.style.transform = `translate3d(${to.x - width / 2}px, ${to.y - height / 2}px, 0)`;
    }
    const opacities = samples.map((sample, i) => fade
      ? fade.opacity * (1 - clamp((now + (times[i]! - at) * leg.length - fade.at) / duration('fast')))
      : this.leavingOpacity(session, sample.box));
    session.leavingFlight?.cancel();
    session.leavingFlight = leaving.animate(opacities.map(opacity => ({ opacity })), { duration: Math.max(1, span), fill: 'forwards', easing: 'linear' });
    if (start === null) session.leavingFlight.pause(); else session.leavingFlight.startTime = start;
  }
}

const cues = new AnswerCues();

/** A source that disappears or becomes unavailable releases its pending presses and flights. */
export function useCueAnswer(disabled: boolean) {
  const source = useMemo(() => Symbol(), []);
  useLayoutEffect(() => () => cues.clearSource(source), [source, disabled]);
  return useMemo(() => (press: Press) => cues.press(press, source), [source]);
}

/** Closing, changing task/pane, or unmounting releases every decoration before the next paint. */
export function useAnswerCueLifetime(task: string | null, pane: string) {
  useLayoutEffect(() => cues.clear, [task, pane]);
}
