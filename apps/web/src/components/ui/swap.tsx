import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { swap } from "@/lib/motion";
import { cn } from "@/lib/utils";

/** What stands in the place, under the name it was drawn with. */
type Standing = { name: string; children: ReactNode };
/** `left` is on the screen: the place itself may move as the line is laid out for what it says now. */
type Going = Standing & { left: number; width: number };

/**
 * A place in a line that says one thing after another (motion.css, Swap). While `name` stays, what it holds updates where
 * it is; once `name` changes, what stood there goes and what it says now comes into its place. An empty `name` is an
 * empty place. What stands there first just stands.
 * What goes stays drawn where and as wide as it was until it has gone, for the eye alone (`inert`, hidden from assistive
 * technology), and takes no room: the line is laid out for what it says now. A digit more, as a count in it goes on, fits.
 */
export function Swap({ name, children, className }: Standing & { className?: string }) {
  const place = useRef<HTMLSpanElement>(null), going = useRef<HTMLSpanElement>(null), coming = useRef<HTMLSpanElement>(null);
  const [{ turn, now, gone }, set] = useState<{ turn: number; now: Standing; gone: Going | null }>({ turn: 0, now: { name, children }, gone: null });
  // While the last thing said is still going, nothing has come yet: what comes is simply the latest, so what is said only
  // for a moment is never seen to come and go.
  if (now.name !== name && gone) set({ turn, now: { name, children }, gone });
  // Where it stood is read as the change is drawn, before the line is laid out anew.
  else if (now.name !== name) {
    const was = coming.current?.getBoundingClientRect();
    set({ turn: turn + 1, now: { name, children }, gone: now.name && was ? { ...now, left: was.left, width: was.width } : null });
  }
  useLayoutEffect(() => {
    if (gone && going.current && place.current) going.current.style.left = `${gone.left - place.current.getBoundingClientRect().left}px`;
  });
  useLayoutEffect(() => {
    if (!turn) return;
    const gone = () => set(state => state.turn === turn && state.gone ? { ...state, gone: null } : state);
    const end = swap(going.current, coming.current);
    if (end) void end.finished.then(gone, () => {});
    else gone();
  }, [turn]);
  return <span ref={place} className={cn("relative flex items-center empty:hidden", className)}>
    {gone && <span key={turn - 1} ref={going} inert aria-hidden data-swap-going className="pointer-events-none absolute flex items-center"
      style={{ width: `calc(${gone.width}px + 1ch)` }}>{gone.children}</span>}
    {name && <span key={turn} ref={coming} className="flex min-w-0 items-center">{children}</span>}
  </span>;
}
