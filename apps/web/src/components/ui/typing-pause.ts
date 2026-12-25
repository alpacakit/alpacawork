import { startTransition, useEffect, useRef, type ChangeEvent } from "react";

/** How long typing rests before a search field applies its words. A word typed with its keys under 200 ms apart is
 * searched once rather than at each letter; a longer rest would only hold the answer back. */
const TYPING_PAUSE_MS = 200;

/**
 * How a search field applies what is typed: once the typing rests, and never in the middle of a conversion (an IME's
 * unconfirmed words are not yet what the person means), so a list searched by it is drawn once for the words rather
 * than once for each key. The field keeps its own draft; `settle` applies a value after the pause, `cancel` drops one
 * not yet applied. `now`, while it holds, applies a settled value at once (a field whose list cannot search yet records
 * the words without waiting).
 */
export function useTypingPause(apply: (value: string) => void, now?: () => boolean) {
  const latest = useRef(apply);
  latest.current = apply;
  const composing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const settle = (value: string) => {
    cancel();
    if (now?.()) { apply(value); return; }
    timer.current = setTimeout(() => {
      timer.current = null;
      startTransition(() => latest.current(value));
    }, TYPING_PAUSE_MS);
  };
  useEffect(() => cancel, []);
  return {
    settle,
    cancel,
    /** A conversion is open, or typed words wait for the pause. */
    pending: () => composing.current || timer.current !== null,
    composing: () => composing.current,
    /** The field's change: settles it unless a conversion is open. */
    changed: (event: ChangeEvent<HTMLInputElement>) => {
      if (!composing.current && !(event.nativeEvent as InputEvent).isComposing) settle(event.target.value);
    },
    compositionStarted: () => { composing.current = true; cancel(); },
    /** The conversion is confirmed; the field settles what it now holds (or drops it). */
    compositionEnded: () => { composing.current = false; },
  };
}
