import { useLayoutEffect, useRef, type RefObject } from "react";
import { canAnimate, listPace, pictureOf, reducedMotion } from "./motion";

/**
 * The rows that keep their order between two lists, as the longest run common to both: what stands still while the
 * others leave and come.
 */
export function keptRows(before: readonly string[], now: readonly string[]): Set<string> {
  const places = new Map(before.map((key, at) => [key, at]));
  const both = now.flatMap((key) => { const at = places.get(key); return at === undefined ? [] : [{ key, at }]; });
  const runs = both.map(() => ({ length: 1, from: -1 }));
  let last = -1;
  both.forEach(({ at }, here) => {
    for (let prior = 0; prior < here; prior++) {
      if (both[prior]!.at < at && runs[prior]!.length >= runs[here]!.length) runs[here] = { length: runs[prior]!.length + 1, from: prior };
    }
    if (last < 0 || runs[here]!.length > runs[last]!.length) last = here;
  });
  const kept = new Set<string>();
  for (; last >= 0; last = runs[last]!.from) kept.add(both[last]!.key);
  return kept;
}

/** The time a belt moves over. The box around it moves its height over the same (`swapStep`). */
export const BELT_STEP = "sweep";

const rowsOf = (list: HTMLElement) => new Map([...list.querySelectorAll<HTMLElement>(":scope > [data-belt-row]")].map((row) => [row.dataset.beltRow!, row]));
const down = (px: number) => `translateY(${px}px)`;

/**
 * Moves a short window of a longer list (its first rows) as one belt when other rows come into it: what leaves rolls up
 * under the row over it, the rows that stay close up, and what comes follows from below, so that the window is never
 * empty and no words cross. useListMotion, which moves whole lists, fades the rows it replaces in and out in place.
 * The list stands `relative isolate` in a box that clips it and moves its height (`DisclosureBody` with `swap` and `BELT_STEP`); its rows
 * are its children with `data-belt-row`. Within a list useListMotion moves, it says `data-motion-own` while it is `on`;
 * otherwise its rows are left to that one.
 */
export function useRowBelt(list: RefObject<HTMLElement | null>, order: readonly string[], on: boolean) {
  const drawn = useRef(new Map<string, HTMLElement>());
  const stop = useRef<(() => void) | null>(null);
  const keys = order.join("\n");
  useLayoutEffect(() => {
    const box = list.current;
    if (!box) return;
    stop.current?.();
    const was = drawn.current, now = rowsOf(box);
    drawn.current = now;
    if (!on || !was.size || !now.size || !box.offsetHeight || !canAnimate(box) || reducedMotion()) return;
    const before = [...was.keys()], after = [...now.keys()], kept = keptRows(before, after);
    if (kept.size === before.length && kept.size === after.length) return;

    // The rows that leave, in runs between those that stay, each run drawn in a window of its own.
    const layer = document.createElement("div");
    layer.setAttribute("data-motion-gone", "");
    layer.setAttribute("aria-hidden", "true");
    // It takes the pointer where a row leaves, so that nothing behind the list lights up as the rows pass.
    layer.className = "pointer-events-auto absolute inset-0 -z-1";
    const runs = new Map<string | undefined, HTMLElement>();
    let over: string | undefined;
    for (const key of before) {
      if (kept.has(key)) { over = key; continue; }
      let run = runs.get(over);
      if (!run) {
        const pane = document.createElement("div");
        pane.className = "absolute inset-x-0 overflow-y-clip";
        pane.inert = true;
        run = document.createElement("div");
        pane.append(run);
        layer.append(pane);
        runs.set(over, run);
      }
      const picture = pictureOf(was.get(key)!);
      picture.removeAttribute("data-motion-key");
      run.append(picture);
    }
    box.append(layer);

    // Everything is measured before anything moves.
    const tops = new Map(after.map((key) => [key, now.get(key)!.offsetTop])), heights = new Map(after.map((key) => [key, now.get(key)!.offsetHeight]));
    const runHeights = new Map([...runs].map(([key, run]) => [key, run.offsetHeight]));
    const starts = new Map<string, number>();
    let end = runHeights.get(undefined) ?? 0;
    for (const key of before) {
      if (!kept.has(key)) continue;
      starts.set(key, end);
      end += heights.get(key)! + (runHeights.get(key) ?? 0);
    }

    const moves: Animation[] = [], pace = { ...listPace(BELT_STEP), fill: "backwards" } as const;
    const glide = (row: HTMLElement, from: number, to = 0) => {
      if (from !== to) moves.push(row.animate([{ transform: down(from) }, { transform: down(to) }], { ...pace, fill: "both" }));
    };
    const stays = after.map((key) => kept.has(key)), firstKept = stays.indexOf(true), lastKept = stays.lastIndexOf(true);
    after.forEach((key, at) => {
      const row = now.get(key)!, top = tops.get(key)!;
      if (kept.has(key)) glide(row, starts.get(key)! - top);
      // What comes last follows what the list ended with; what comes first pushes the list down.
      else if (at > lastKept) glide(row, end - tops.get(after[lastKept + 1]!)!);
      else if (at < firstKept && !runs.has(undefined)) glide(row, -tops.get(after[firstKept]!)!);
      // Between rows that stay it has no edge to come from: it shows once they have made room.
      else moves.push(row.animate([{ opacity: 0 }, { opacity: 1 }], { ...pace, delay: pace.duration / 2, duration: pace.duration / 2 }));
    });
    for (const [key, run] of runs) {
      const pane = run.parentElement!, height = runHeights.get(key)!;
      const from = key === undefined ? 0 : starts.get(key)! + heights.get(key)!, to = key === undefined ? 0 : tops.get(key)! + heights.get(key)!;
      Object.assign(pane.style, { top: `${to}px`, height: `${height}px` });
      glide(pane, from - to);
      // With nothing after it, it leaves with the row over it, past the list's end.
      if (key !== after.at(-1)) glide(run, 0, -height);
    }

    const finish = () => { for (const move of moves) move.cancel(); layer.remove(); stop.current = null; };
    stop.current = finish;
    void Promise.all(moves.map((move) => move.finished)).then(finish, () => {});
  }, [list, keys, on]);
  useLayoutEffect(() => () => stop.current?.(), []);
}
