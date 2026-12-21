import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { adjustFoldForHandOver } from "@/components/ui/fold-motion";
import { reducedMotion } from "@/lib/motion";

/**
 * A line a row hands over to its body as it opens (a History row's words, the first line a done person's report opens
 * onto): instead of animating `height` and `marginTop` on every frame, it hands its measured height to the paired
 * `DisclosureBody` before paint so the body's compositor fold continues seamlessly from the preview's height on open
 * and folds back into the restored preview on close, with zero per-frame layout.
 * `still`: the change is no move of the row (its first measure came), and is taken at once.
 * Returns `leaving`: kept true only during the synchronous pre-paint commit on open so the preview's height can be
 * measured once before unmounting.
 */
export function useHandOver(handed: boolean, line: RefObject<HTMLElement | null>, still = false) {
  const [was, setWas] = useState(handed);
  const [leaving, setLeaving] = useState(false);
  // Keep the preview mounted for the synchronous pre-paint commit when opening so its height can be handed to the fold.
  if (was !== handed) {
    setWas(handed);
    setLeaving(handed && !still && !reducedMotion());
  }
  const shown = useRef(handed);
  const pendingShift = useRef<{ body: HTMLElement; height: number } | null>(null);

  useLayoutEffect(() => {
    const words = line.current;
    if (leaving && handed) {
      shown.current = handed;
      if (words && !still && !reducedMotion()) {
        const body = findPairedDisclosure(words);
        const height = measuredSpan(words);
        if (body && height >= 1) pendingShift.current = { body, height };
      }
      setLeaving(false);
      return;
    }
    if (pendingShift.current && handed && !leaving) {
      const { body, height } = pendingShift.current;
      pendingShift.current = null;
      adjustFoldForHandOver(body, height, true);
      return;
    }
    if (shown.current === handed) return;
    shown.current = handed;
    pendingShift.current = null;
    if (still || reducedMotion() || handed || !words) return;
    const body = findPairedDisclosure(words);
    const height = measuredSpan(words);
    if (body && height >= 1) adjustFoldForHandOver(body, height, false);
  }, [handed, leaving, line, still]);

  return leaving;
}

function measuredSpan(words: HTMLElement): number {
  const style = getComputedStyle(words);
  const marginTop = Number.parseFloat(style.marginTop) || 0;
  const marginBottom = Number.parseFloat(style.marginBottom) || 0;
  return words.offsetHeight + marginTop + marginBottom;
}

/** Finds the body `[data-disclosure-body]` paired with `words` outside its trigger/head button. */
function findPairedDisclosure(words: HTMLElement): HTMLElement | null {
  const trigger = words.closest<HTMLElement>("[data-record-head], button, [data-row-whole]") ?? words;
  let current: HTMLElement | null = trigger;
  for (let depth = 0; depth < 3 && current; depth++) {
    let next = current.nextElementSibling;
    while (next) {
      if (next instanceof HTMLElement) {
        if (next.matches("[data-disclosure-body]")) return next;
        const inside = next.querySelector<HTMLElement>("[data-disclosure-body]");
        if (inside) return inside;
      }
      next = next.nextElementSibling;
    }
    current = current.parentElement;
  }
  return null;
}
