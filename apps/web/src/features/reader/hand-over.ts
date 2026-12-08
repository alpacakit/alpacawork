import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { duration, easing, reducedMotion } from "@/lib/motion";

/**
 * A line a row hands over to its body as it opens (a History row's words, the first line a done person's report opens
 * onto): it folds to nothing as the body unfolds, and comes back from nothing as the body folds, one move either way, on
 * the disclosure's own curve. The line stays drawn while it folds, so it is never gone from the row, and the row only
 * grows as it opens and only shrinks as it closes (the body is taller than the line). Taken away at once, the line left
 * an empty band for that time and then came back lower, which read as the words blinking. The fold moves the line's
 * height and margin, which lays the row out on every frame, as the body's own height does (DisclosureBody): measured
 * opening and closing an instruction at 4× CPU (e2e/perf/history-flow.ts), each lays out about 15 times in 6–11ms and
 * misses at most 1 frame, as it did before the rows around it moved this way.
 * `still`: the change is no move of the row (its first measure came), and is taken at once.
 * Returns `leaving`: the line is still drawn, folding, though the body already says it.
 */
export function useHandOver(handed: boolean, line: RefObject<HTMLElement | null>, still = false) {
  const [was, setWas] = useState(handed), [leaving, setLeaving] = useState(false);
  // Known before committing, so the line is never unmounted for the commit that opens the body.
  if (was !== handed) { setWas(handed); setLeaving(handed && !still && !reducedMotion()); }
  const moving = useRef<Animation | null>(null), shown = useRef(handed);
  useLayoutEffect(() => {
    const words = line.current;
    if (shown.current === handed) return;
    shown.current = handed;
    if (still) return;
    // Turned back on the way, the line goes on from where it is drawn; else from all of it (folding) or nothing.
    const from = moving.current && words ? { height: `${words.offsetHeight}px`, marginTop: getComputedStyle(words).marginTop } : null;
    moving.current = null;
    if (!words) return;
    // Every move the line still holds goes, a fold that finished but kept its end too: it is measured as it stands.
    for (const each of words.getAnimations()) each.cancel();
    if (reducedMotion()) return;
    const full = words.offsetHeight, drawn = { height: `${full}px`, marginTop: getComputedStyle(words).marginTop }, gone = { height: "0px", marginTop: "0px" };
    // Turned back, the line takes only the share of its step it has to go.
    const at = from ? Number.parseFloat(from.height) : 0, share = from && full > 0 ? Math.min(1, (handed ? at : full - at) / full) : 1;
    const move = words.animate(handed ? [from ?? drawn, gone] : [from ?? gone, drawn],
      { duration: duration("base") * share, easing: easing("unfold"), fill: handed ? "forwards" : "none" });
    move.onfinish = () => { moving.current = null; if (handed) setLeaving(false); };
    moving.current = move;
  }, [handed, line]);
  return leaving;
}
