import { useLayoutEffect, useRef, type RefObject } from "react";
import { canAnimate, listPace, pictureOf, reducedMotion } from "./motion";
import { isDisclosureMoving } from "@/components/ui/fold-motion";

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
/** How far into the move the rows that leave have made nearly all of the room. */
const MADE_ROOM = 0.6;

const down = (px: number) => `translateY(${px}px)`;
type Drawn = { row: HTMLElement; height: number };

/**
 * Moves a list whose rows change places in small numbers (a short window of a longer list, a turn's checks) as one belt:
 * what leaves rolls up under the row over it, the rows that stay close up, and what comes follows from below, so that
 * the list is never empty and no words cross. useListMotion, which moves whole lists, fades the rows it replaces in and
 * out in place. A row that grows or shrinks where it stands (`turned`: when one last could) moves the ones under it alike.
 * The list stands `relative isolate` in a box that clips it and moves its height (`DisclosureBody` with `swap` and
 * `BELT_STEP`); its rows are marked `data-belt-row`. `part` names which of the list's rows it now shows: opened to the
 * rest or folded back, it is another part, and that is no move. Null: its rows are left to the list around it, which
 * useListMotion moves; while it is not, the list says `data-motion-own` there.
 */
export function useRowBelt(list: RefObject<HTMLElement | null>, order: readonly string[], part: string | null, turned?: number) {
  const drawn = useRef<{ rows: Map<string, Drawn>; width: number; part: string | null }>({ rows: new Map(), width: 0, part: null });
  const stop = useRef<(() => void) | null>(null);
  const keys = order.join("\n");
  useLayoutEffect(() => {
    const box = list.current;
    if (!box) return;
    stop.current?.();
    const last = drawn.current, was = last.rows, place = box.getBoundingClientRect();
    // Rows folded away are none of the list's, though they stand in the document until their fold is over.
    const spots = new Map([...box.querySelectorAll<HTMLElement>("[data-belt-row]")]
      .filter((row) => !row.closest("[data-disclosure-body][data-open=false]")).map((row) => [row, row.getBoundingClientRect()]));
    const now = new Map([...spots].map(([row, { height }]) => [row.dataset.beltRow!, { row, height }]));
    drawn.current = { rows: now, width: place.width, part };
    if (part === null || part !== last.part || !was.size || !now.size || !place.height || !canAnimate(box) || reducedMotion()) return;
    // While the list itself opens or folds back, that is the move it shows.
    if (isDisclosureMoving(box)) return;
    const before = [...was.keys()], after = [...now.keys()], kept = keptRows(before, after);
    const tops = new Map([...spots].map(([row, { top }]) => [row.dataset.beltRow!, top - place.top]));
    // At another width its words have wrapped anew, which is no move.
    const grown = new Map([...kept].map((key) => [key, last.width === place.width ? now.get(key)!.height - was.get(key)!.height : 0]));
    if (kept.size === before.length && kept.size === after.length && [...grown.values()].every((by) => Math.abs(by) < 0.5)) return;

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
      const picture = pictureOf(was.get(key)!.row);
      picture.removeAttribute("data-motion-key");
      run.append(picture);
    }
    box.append(layer);

    // Everything is measured before anything moves.
    const runHeights = new Map([...runs].map(([key, run]) => [key, run.offsetHeight]));
    const starts = new Map<string, number>();
    let end = runHeights.get(undefined) ?? 0;
    for (const key of before) {
      if (!kept.has(key)) continue;
      starts.set(key, end);
      end += now.get(key)!.height - grown.get(key)! + (runHeights.get(key) ?? 0);
    }

    const moves: Animation[] = [], pace = { ...listPace(BELT_STEP), fill: "backwards" } as const;
    const glide = (row: HTMLElement, from: number, to = 0) => {
      if (from !== to) moves.push(row.animate([{ transform: down(from) }, { transform: down(to) }], { ...pace, fill: "both" }));
    };
    const stays = after.map((key) => kept.has(key)), firstKept = stays.indexOf(true), lastKept = stays.lastIndexOf(true);
    after.forEach((key, at) => {
      const { row } = now.get(key)!, top = tops.get(key)!;
      if (kept.has(key)) {
        glide(row, starts.get(key)! - top);
        // Its new words show as the row under it makes way, not under that one's.
        if (grown.get(key)! > 0) moves.push(row.animate([{ clipPath: `inset(0 -1rem ${grown.get(key)}px)` }, { clipPath: "inset(0 -1rem)" }], pace));
      }
      // One that was there is seen in one place at a time, and one that comes between rows that stay has no edge to come
      // from: it shows once the others have made room.
      else if (was.has(key) || at > firstKept && at < lastKept || at < firstKept && runs.has(undefined))
        moves.push(row.animate([{ opacity: 0 }, { opacity: 1 }], { ...pace, delay: pace.duration * MADE_ROOM, duration: pace.duration * (1 - MADE_ROOM) }));
      // What comes last follows what the list ended with; what comes first pushes the list down.
      else if (at > lastKept) glide(row, end - tops.get(after[lastKept + 1]!)!);
      else glide(row, -tops.get(after[firstKept]!)!);
    });
    for (const [key, run] of runs) {
      const pane = run.parentElement!, height = runHeights.get(key)!;
      const from = key === undefined ? 0 : starts.get(key)! + now.get(key)!.height - grown.get(key)!, to = key === undefined ? 0 : tops.get(key)! + now.get(key)!.height;
      Object.assign(pane.style, { top: `${to}px`, height: `${height}px` });
      glide(pane, from - to);
      // With nothing after it, it leaves with the row over it, past the list's end.
      if (key !== after.at(-1)) glide(run, 0, -height);
    }

    const finish = () => { for (const move of moves) move.cancel(); layer.remove(); stop.current = null; };
    stop.current = finish;
    void Promise.all(moves.map((move) => move.finished)).then(finish, () => {});
  }, [list, keys, part, turned]);
  useLayoutEffect(() => () => stop.current?.(), []);
}
