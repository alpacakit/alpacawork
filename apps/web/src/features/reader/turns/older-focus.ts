import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * The button that reads older turns goes with the last of them: the focus it held goes on to the first turn it brought.
 * Returns what to call when the button is pressed.
 */
export function useOlderTurnsFocus(list: RefObject<HTMLElement | null>, rows: string, hasOlder: boolean): () => void {
  const readFrom = useRef<number | null>(null);
  const found = () => list.current?.querySelectorAll<HTMLElement>(rows);
  useLayoutEffect(() => {
    if (hasOlder || readFrom.current === null) return;
    if (document.activeElement === document.body) found()?.[readFrom.current]?.focus();
    readFrom.current = null;
  }, [hasOlder]);
  return () => { readFrom.current = found()?.length ?? null; };
}
