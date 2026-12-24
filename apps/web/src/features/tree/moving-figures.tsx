/**
 * The folded In progress heading's figures moving as output is counted: the number's changed digits turn over, and the
 * minute's bars step on and grow. Only a value that changed moves, once, and what is first drawn stands as it is; at rest
 * nothing runs. Timed by the names in styles/motion.css ("Figures").
 */
import { useLayoutEffect, useRef, type RefObject } from "react";
import { canAnimate, duration, easing, reducedMotion } from "@/lib/motion";

/**
 * The digits of `was` turning into those of `now` over `words`, which stay in place for readers, unseen, until the turn is
 * over. Digits are matched from the right, where they line up; one that stays the same stands still.
 */
function turnDigits(words: HTMLElement, was: string, now: string, up: boolean): Promise<unknown> {
  const over = document.createElement("span"), length = Math.max(was.length, now.length), way = up ? 1 : -1;
  const timing: KeyframeAnimationOptions = { duration: duration("sweep"), easing: easing("out"), fill: "both" };
  const gone = (to: number) => ({ transform: `translateY(${to * 90}%)`, opacity: 0 }), there = { transform: "none", opacity: 1 };
  over.ariaHidden = "true";
  over.className = "absolute top-0 right-0 flex overflow-clip [overflow-clip-margin:1px]";
  const digit = (place: HTMLElement, text: string, frames: Keyframe[] | null, className = "block") => {
    const drawn = document.createElement("span");
    drawn.className = className;
    drawn.textContent = text;
    place.append(drawn);
    if (frames) drawn.animate(frames, timing);
  };
  for (let i = 0; i < length; i++) {
    const old = was[was.length - length + i], next = now[now.length - length + i], place = document.createElement("span");
    place.className = "relative";
    over.append(place);
    if (old === next) { digit(place, next!, null); continue; }
    // A digit the number no longer has leaves without holding a place at the number's start.
    if (old) digit(place, old, [there, gone(-way)], next ? "absolute top-0 right-0" : "block");
    if (next) digit(place, next, [gone(way), there]);
  }
  words.after(over);
  return words.animate([{ opacity: 0 }, { opacity: 0 }], timing.duration as number).finished.finally(() => over.remove());
}

/** A number whose changed digits turn over: up as it rises, down as it falls. One that changes again meanwhile turns once more after. */
export function TurningNumber({ value, text }: { value: number; text: string }) {
  const words = useRef<HTMLSpanElement>(null), latest = useRef({ value, text }), said = useRef(latest.current), turning = useRef(false);
  useLayoutEffect(() => {
    latest.current = { value, text };
    const turn = () => {
      const was = said.current, now = latest.current, element = words.current;
      if (turning.current || was.text === now.text) return;
      said.current = now;
      if (!canAnimate(element) || reducedMotion()) return;
      turning.current = true;
      void turnDigits(element as HTMLElement, was.text, now.text, now.value > was.value).then(() => { turning.current = false; turn(); });
    };
    turn();
  }, [value, text]);
  return <span className="relative inline-block"><span ref={words}>{text}</span></span>;
}

/** One bar as last drawn, with what moves it: `grow` its height and place, `light` its brightness. */
type Bar = { rect: SVGRectElement; value: number; x: number; height: number; opacity: number; grow?: Animation; light?: Animation };
const running = (animation?: Animation) => animation?.playState === "running";
/** Where a bar stands on the screen now: as last drawn, or on its way there. */
function seen({ rect, x, height, opacity, grow, light }: Bar) {
  const style = getComputedStyle(rect), way = running(grow) ? new DOMMatrix(style.transform) : null;
  return { x: x + (way?.e ?? 0), height: height * (way?.d ?? 1), opacity: running(light) ? Number(style.opacity) : opacity };
}

/**
 * The bars of a chart moving to what it now draws. `slot` is the clock's five seconds the last bar counts, and each bar
 * says its own (`data-bar`), so a bar stays the same element as the chart steps on. All go one place left when a new
 * slot begins; a bar whose output grew springs up, and a past one is lit for a moment, as counts arrive late. One
 * changed on its way goes on from where it is.
 */
export function useMovingBars(chart: RefObject<SVGSVGElement | null>, values: readonly number[], slot: number) {
  const before = useRef<{ slot: number; bars: Map<number, Bar> } | null>(null);
  useLayoutEffect(() => {
    const root = chart.current;
    if (!root) return;
    const was = before.current, bars = new Map<number, Bar>(), first = slot - values.length + 1;
    for (const rect of root.querySelectorAll<SVGRectElement>("[data-bar]")) {
      const at = Number(rect.dataset.bar), said = (name: string) => Number(rect.getAttribute(name));
      bars.set(at, { rect, value: values[at - first]!, x: said("x"), height: said("height"), opacity: said("opacity") });
    }
    before.current = { slot, bars };
    // Out of sight for longer than a step, the chart is simply what it is now; an empty one had nothing to step on meanwhile.
    if (!was || slot < was.slot || was.bars.size && slot > was.slot + 1 || !canAnimate(root) || reducedMotion()) return;
    const step = slot > was.slot && was.bars.size ? 4 : 0, glide = { duration: duration("sweep"), easing: easing("out") };
    const from = ({ x, height }: { x: number; height: number }, to: Bar) =>
      `translateX(${x - to.x}px) scaleY(${Math.max(height / to.height, 0.01)})`;
    for (const [at, bar] of bars) {
      const { rect } = bar, old = was.bars.get(at), grew = bar.value > (old?.value ?? 0);
      const start = old ? seen(old) : { x: bar.x + step, height: 0, opacity: bar.opacity };
      if (old?.x === bar.x && old.height === bar.height) bar.grow = old.grow;
      else {
        old?.grow?.cancel();
        bar.grow = rect.animate([{ transform: from(start, bar) }, { transform: "none" }],
          grew && start.height < bar.height ? { duration: duration("slow") * 1.6, easing: easing("pop") } : glide);
      }
      const { opacity } = bar;
      if (grew && at < slot) {
        old?.light?.cancel();
        bar.light = rect.animate([{ opacity: start.opacity, easing: easing("out") }, { opacity: 1, offset: 0.1 },
          { opacity: 1, offset: 0.2, easing: easing("unfold") }, { opacity }], duration("tint") * 0.7);
      } else if (old && old.opacity !== opacity) {
        old.light?.cancel();
        bar.light = rect.animate([{ opacity: start.opacity }, { opacity }], glide);
      } else bar.light = old?.light;
    }
    // A bar that has left, past the minute or with its agent, is put back to go the same step on, fading.
    for (const [at, old] of was.bars) if (!bars.has(at)) {
      const { rect } = old;
      rect.removeAttribute("data-bar");
      root.append(rect);
      const start = seen(old);
      old.grow?.cancel();
      old.light?.cancel();
      void rect.animate([{ transform: from(start, old), opacity: start.opacity }, { transform: `translateX(${-step}px)`, opacity: 0 }], { ...glide, fill: "forwards" })
        .finished.finally(() => rect.remove());
    }
  }, [chart, values, slot]);
}
