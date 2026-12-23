import { duration, easing, flash, LIT_UNTIL, reducedMotion } from "@/lib/motion";

/** The light standing round a task's place, and the agent's mark it goes to. */
type Lit = { row: HTMLElement; light: Animation; mark: Element; colour: string };

/**
 * "An agent has taken this up": the frame round a task's place lights in the agent's colour, and on a row that light
 * gathers into the agent's mark, which it lights; what is left of it runs on through the row's speed (motion.css, Signal).
 * The row says its agent a moment after it is known to run, so the frame stands lit until the mark is drawn. With no
 * mark drawn while it stands (the folded heading, a phone's title) or with reduced motion, the frame only lights and goes.
 */
export function startLight(place: HTMLElement, colour: string): void {
  const light = flash(place, colour, true);
  if (!light || reducedMotion()) return;
  // It stands lit until it leaves, rather than dimming from the start as a light nothing follows does.
  light.effect?.updateTiming({ easing: "linear" });
  const markOf = () => place.querySelector("[data-row-running-runs] [data-agent-mark]");
  const drawn = markOf();
  if (drawn) return gather({ row: place, light, mark: drawn, colour }, false);
  const watch = new MutationObserver(() => {
    const mark = markOf();
    if (!mark) return;
    watch.disconnect();
    gather({ row: place, light, mark, colour }, true);
  });
  watch.observe(place, { childList: true, subtree: true });
  const stop = () => watch.disconnect();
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
/** The heights the light lifts the empty chart's 12 bars to as it runs through them, in the chart's own 9px. */
const WAVE = [3, 5, 7, 9, 8, 6, 8, 9, 7, 5, 4, 3];
/** How long after one bar the next is lifted. */
const WAVE_STEP = 24;

/** The light runs round both sides of the row to its mark. `arriving`: the row's figures have just been drawn, and come in with it. */
function gather({ row, light, mark, colour }: Lit, arriving: boolean) {
  const slow = duration("slow"), run = slow * 1.4, hop = duration("fast");
  const begins = Math.max(0, duration("read") - Number(light.currentTime ?? 0)), leaves = begins + run, lands = leaves + hop / 2;
  const speed = row.querySelector("[data-row-running-runs] ~ [data-token-speed]"), chart = row.querySelector("[data-minute-bars]");
  // Every place is read before anything is drawn over the row.
  const box = row.getBoundingClientRect(), at = mark.getBoundingClientRect(), floor = chart && !chart.querySelector("[data-bar]") ? chart.getBoundingClientRect() : null;
  const x = at.left - box.left + at.width / 2, y = at.top - box.top + at.height / 2;
  const { width, height } = box, foot = height - 0.5, r = CORNER, arc = `A${r - 0.5},${r - 0.5} 0 0`;

  // All of it is one layer over the row, so nothing is put into what the row itself draws. What moves by transform is a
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
  } else move(mark, [{ transform: "none" }, { transform: "scale(1.35)", offset: 0.35 }, { transform: "none" }], { ...pop, easing: easing("out") });

  // The light runs on, the way the row is read: the rate, then along the chart's floor.
  const on = lands + hop;
  if (arriving && speed) move(speed, [{ opacity: 0 }, { opacity: 1 }], { delay: on, duration: hop, fill: "backwards" });
  if (floor) {
    if (arriving) move(chart!, [{ transform: "scaleX(0)" }, { transform: "none" }], { delay: on + hop / 2, duration: slow, easing: easing("out"), fill: "backwards" });
    WAVE.forEach((lift, i) => move(part("bar", floor.left - box.left + i * 4, floor.bottom - box.top - lift, 3, lift),
      [{ opacity: 0.9, transform: "scaleY(0)", easing: easing("out") }, { opacity: 0.9, transform: "none", offset: 0.4, easing: easing("in-out") }, { opacity: 0.5, transform: "scaleY(0)" }],
      { delay: on + hop / 2 + i * WAVE_STEP, duration: slow }));
  }
  row.append(sky);

  const clear = () => { clearTimeout(going); sky.remove(); };
  void Promise.allSettled(moves.map(animation => animation.finished)).then(clear);
  // Lit again, or taken away, before it has gone.
  light.finished.catch(() => { moves.forEach(animation => animation.cancel()); clear(); });
}
