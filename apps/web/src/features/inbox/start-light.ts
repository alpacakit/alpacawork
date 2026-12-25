import { duration, easing, flash, LIT_UNTIL, reducedMotion } from "@/lib/motion";

/** The light standing round a task's place, and the agent's mark it goes to. */
type Lit = { place: HTMLElement; light: Animation; mark: Element; colour: string };

/** Where a place says which agents are at work: a row's figures, or the folded heading's, or the heading's line for what has just come in. */
const FIGURES = "[data-row-running-runs], [data-heading-agents]", SAID = `:is(${FIGURES}, [data-heading-arrival])`;
const drawn = (element: Element) => element.getClientRects().length > 0;

/**
 * "An agent has taken this up": the frame round a task's place lights in the agent's colour, and that light gathers into
 * the agent's mark there, which it lights; what is left of it runs on through the place's speed (motion.css, Signal).
 * A place says its agents a moment after one is known to run, so the frame stands lit until what it says of them
 * changes, or, where that says it already, until the light would go. With no mark of the agent drawn (a phone's title)
 * or with reduced motion, the frame only lights and goes. `kind` is what the agent's mark is drawn for (data-agent-mark).
 */
export function startLight(place: HTMLElement, colour: string, kind: string): void {
  const light = flash(place, colour, true);
  if (!light || reducedMotion()) return;
  // It stands lit until it leaves, rather than dimming from the start as a light nothing follows does.
  light.effect?.updateTiming({ easing: "linear" });
  const markOf = () => [...place.querySelectorAll(`${SAID} [data-agent-mark="${CSS.escape(kind)}"]`)].filter(drawn).at(-1);
  const said = () => place.querySelector(FIGURES)?.textContent;
  const before = said(), arriving = !markOf();
  const leave = () => {
    const mark = markOf();
    if (!mark) return;
    stop();
    gather({ place, light, mark, colour }, arriving);
  };
  const watch = new MutationObserver(() => { if (said() !== before) leave(); });
  watch.observe(place, { childList: true, characterData: true, subtree: true });
  const late = setTimeout(leave, duration("tint") * LIT_UNTIL);
  const stop = () => { watch.disconnect(); clearTimeout(late); };
  void light.finished.then(stop, stop);
}

const SVG = "http://www.w3.org/2000/svg";
function shape(name: string, attributes: Record<string, string | number>) {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

/** The frame's corner radius, as --radius-control draws it. */
const CORNER = 8;
/** The heights the light lifts an empty chart's 12 bars to as it runs through them, in the chart's own 9px. */
const WAVE = [3, 5, 7, 9, 8, 6, 8, 9, 7, 5, 4, 3];
/** How long after one bar the next is lifted. */
const WAVE_STEP = 24;

/** The light runs round both sides of the place to the mark. `arriving`: the place's figures have just been drawn, and come in with it. */
function gather({ place, light, mark, colour }: Lit, arriving: boolean) {
  const slow = duration("slow"), run = slow * 1.4, hop = duration("fast");
  const begins = Math.max(0, duration("read") - Number(light.currentTime ?? 0)), leaves = begins + run, lands = leaves + hop / 2;
  const speed = place.querySelector(`:is(${FIGURES}) ~ [data-token-speed]`);
  // Every place is read before anything is drawn over the place.
  const box = place.getBoundingClientRect(), at = mark.getBoundingClientRect();
  // A full row wraps its chart under the mark's line and clips it there (TaskRow); this layer is not clipped, so it leaves that chart alone.
  const chart = [...place.querySelectorAll("[data-minute-bars]")].find(each => drawn(each) && each.getBoundingClientRect().top <= at.bottom);
  const floor = chart?.getBoundingClientRect();
  const x = at.left - box.left + at.width / 2, y = at.top - box.top + at.height / 2;
  const { width, height } = box, foot = height - 0.5, r = CORNER, arc = `A${r - 0.5},${r - 0.5} 0 0`;

  // What is drawn is one layer over the place, so nothing is put into what the place itself draws. What moves by transform is a
  // box of its own there: a shape moved inside a drawing would be laid out again on every frame.
  const sky = document.createElement("span");
  sky.dataset.signalGather = "";
  sky.setAttribute("aria-hidden", "true");
  sky.style.color = colour;
  const lines = sky.appendChild(shape("svg", {}));
  const part = (name: string, left: number, top: number, width: number, height: number) => {
    const element = sky.appendChild(document.createElement("i"));
    element.dataset.light = name;
    Object.assign(element.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    return element;
  };
  const moves: Animation[] = [];
  const move = (element: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) => { moves.push(element.animate(frames, timing)); };

  // Two lights leave the corner the words came in by and meet under the mark. They are the one thing here the compositor
  // cannot draw: a dash moved along a line repaints this small drawing for under half a second and lays nothing out.
  for (const path of [
    `M${r},.5 H${width - r} ${arc} 1 ${width - 0.5},${r} V${height - r} ${arc} 1 ${width - r},${foot} H${x}`,
    `M${r},.5 ${arc} 0 .5,${r} V${height - r} ${arc} 0 ${r},${foot} H${x}`,
  ]) for (const [light, dash] of [["tail", 110], ["head", 38]] as const) {
    const line = lines.appendChild(shape("path", { d: path, "data-light": light, pathLength: 1000 }));
    const length = dash / (2 * width) * 1000;
    line.style.strokeDasharray = `${length} 2000`;
    move(line, [{ strokeDashoffset: length, opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.92 },
      { strokeDashoffset: -998, opacity: 0 }], { delay: begins, duration: run, easing: easing("fling") });
  }
  // Met, they leave the frame as one point, up into the mark.
  move(part("point", x - 2.5, foot - 2.5, 5, 5), [{ opacity: 1, transform: "none" }, { opacity: 1, transform: `translateY(${y - foot}px)` }],
    { delay: leaves - hop / 4, duration: hop, easing: easing("out") });
  move(part("ring", x - 7.5, y - 7.5, 15, 15), [{ opacity: 0.75, transform: "scale(.7)" }, { opacity: 0, transform: "scale(2.6)" }], { delay: lands, duration: slow * 1.5, easing: easing("out") });

  // The frame's own light goes over the same time: what is left of its way out, from where it stands lit, is run faster.
  const going = setTimeout(() => {
    const end = Number(light.effect?.getComputedTiming().endTime ?? 0), from = Math.max(Number(light.currentTime ?? 0), end * LIT_UNTIL);
    light.currentTime = from;
    light.playbackRate = Math.max(1, (end - from) / run);
  }, begins);

  const pop = { delay: lands, duration: slow * 1.3, easing: easing("pop") };
  if (arriving) {
    move(mark, [{ opacity: 0 }, { opacity: 1 }], { delay: lands, duration: hop, fill: "backwards" });
    move(mark, [{ transform: "scale(.3) rotate(-120deg)" }, { transform: "none" }], { ...pop, fill: "backwards" });
  } else for (const element of mark.closest("[data-agent]")?.children ?? [mark]) // its count too, which may have just gone up
    move(element, [{ transform: "none" }, { transform: "scale(1.35)", offset: 0.35 }, { transform: "none" }], { ...pop, easing: easing("out") });

  // The light runs on, the way the place is read: the rate, then through the chart, as a tint of the bars it has or as a wave
  // of its own along an empty floor. The tint is on the bars themselves, which move on every five seconds: it only repaints them.
  const on = lands + hop;
  if (arriving && speed) move(speed, [{ opacity: 0 }, { opacity: 1 }], { delay: on, duration: hop, fill: "backwards" });
  if (chart && floor) {
    if (arriving) move(chart, [{ transform: "scaleX(0)" }, { transform: "none" }], { delay: on + hop / 2, duration: slow, easing: easing("out"), fill: "backwards" });
    const passes = (i: number) => ({ delay: on + hop / 2 + i * WAVE_STEP, duration: slow });
    const bars = [...chart.querySelectorAll("[data-bar]")];
    for (const bar of bars) {
      // Its own colour is said at both ends: left out, Chromium mixes it with a colour written another way into yellow.
      const { fill } = getComputedStyle(bar);
      move(bar, [{ fill }, { fill: colour, opacity: 0.9, offset: 0.4 }, { fill }], passes(Number(bar.getAttribute("x")) / 4));
    }
    if (!bars.length) WAVE.forEach((lift, i) => move(part("bar", floor.left - box.left + i * 4, floor.bottom - box.top - lift, 3, lift),
      [{ opacity: 0.9, transform: "scaleY(0)", easing: easing("out") }, { opacity: 0.9, transform: "none", offset: 0.4, easing: easing("in-out") }, { opacity: 0.5, transform: "scaleY(0)" }], passes(i)));
  }
  place.append(sky);

  const clear = () => { clearTimeout(going); sky.remove(); };
  void Promise.allSettled(moves.map(animation => animation.finished)).then(clear);
  // Lit again, or taken away, before it has gone.
  light.finished.catch(() => { moves.forEach(animation => animation.cancel()); clear(); });
}
