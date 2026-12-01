import { useLayoutEffect, useRef } from "react";
import { riseNumber } from "@/lib/motion";

/**
 * A figure that counts from what it said to what it says now when it is read anew (a Task come back to starts from what
 * it last showed). First drawn it stands; a clock's passing time is not for it. Written into its own text each frame, so
 * nothing round it is drawn again.
 */
export function Rising({ value, say = String }: { value: number; say?: (value: number) => string }) {
  const at = useRef<HTMLSpanElement>(null), shown = useRef(value), speak = useRef(say);
  speak.current = say;
  useLayoutEffect(() => {
    const from = shown.current, element = at.current;
    if (from === value || !element) return;
    return riseNumber(element, from, value, now => { shown.current = now; element.textContent = speak.current(now); });
  }, [value]);
  // React's own text is the last word: the count writes over it only while it goes.
  return <span ref={at}>{say(value)}</span>;
}
