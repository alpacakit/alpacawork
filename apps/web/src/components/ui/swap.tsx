import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { reducedMotion, sweep } from "@/lib/motion";
import { cn } from "@/lib/utils";

/** `turn`: which one it was. `left` is on the screen: the place itself may move as the line is laid out for what it says now. */
type Going = { turn: number; children: ReactNode; left: number; width: string };
/** As wide as it stands, with room for a digit more as a count in it goes on; words cut short would spread into that room, so they get none. */
const standsIn = (box: Element, width: number) => [...box.querySelectorAll("*")].some(part => part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).textOverflow === "ellipsis")
  ? `${width}px` : `calc(${width}px + 1ch)`;
/** Taller than the words' box, which is only as high as their capitals: a sweep shows what stands over and under it too. */
const ROW = "flex min-w-0 items-center py-2";
/** What is pressed stands as high as the place, so its ground under the pointer is as high as its neighbours'. */
const CONTROL_ROW = "flex min-w-0 items-stretch";

/** One thing said. It comes in by the inner box and goes by the one around it, so it may do both. `lit`: a brighter copy over it, while it comes in. */
function Said({ children, lit, control }: { children: ReactNode; lit: boolean; control: boolean }) {
  return <span className={cn(control ? CONTROL_ROW : ROW, "relative")}>
    {children}
    {lit && <span aria-hidden inert data-swap-light className={cn(ROW, "pointer-events-none absolute inset-0 text-ink [&_*]:text-ink")}>{children}</span>}
  </span>;
}

/**
 * A place in a line that says one thing after another (motion.css, Swap). While `name` stays, what it holds updates where
 * it is; once `name` changes, a light goes over the place from its start to its end, and what it says now stands behind
 * it. An empty `name` is an empty place. What stands there first just stands.
 * What goes stays drawn where and as wide as it was until it has gone, for the eye alone (`inert`, hidden from assistive
 * technology), and takes no room: the line is laid out for what it says now.
 * It is the same element going as stood there, so one still coming in goes on coming in as it goes.
 * `control`: what it holds is pressed, not only read, so it is as high as the place and comes in without the light, which is
 * drawn as a second copy. Reduced motion: there is no light.
 */
export function Swap({ name, children, className, control = false }: { name: string; children: ReactNode; className?: string; control?: boolean }) {
  const place = useRef<HTMLSpanElement>(null), standing = useRef<HTMLSpanElement>(null), drawn = useRef(children);
  const [{ turn, now, gone, turning }, set] = useState<{ turn: number; now: string; gone: Going[]; turning: boolean }>({ turn: 0, now: name, gone: [], turning: false });
  if (now !== name) {
    // Where it stood is read as the change is drawn, before the line is laid out anew.
    const was = now && standing.current?.getBoundingClientRect();
    set({ turn: turn + 1, now: name, gone: was ? [...gone, { turn, children: drawn.current, left: was.left, width: standsIn(standing.current!, was.width) }] : gone, turning: true });
  }
  // What goes is drawn before what stands there, in order.
  const leaving = (index: number) => place.current?.children[index] as HTMLElement;
  useLayoutEffect(() => {
    drawn.current = children;
    if (!gone.length) return;
    const { left } = place.current!.getBoundingClientRect();
    gone.forEach((one, index) => { leaving(index).style.left = `${one.left - left}px`; });
  });
  useLayoutEffect(() => {
    if (!turn) return;
    const last = gone.at(-1)?.turn === turn - 1 ? leaving(gone.length - 1) : null;
    const over = () => set(state => ({ ...state, gone: state.gone.filter(one => one.turn !== turn - 1), turning: state.turn !== turn && state.turning }));
    const coming = (standing.current?.firstElementChild ?? null) as HTMLElement | null;
    const end = sweep(last, coming, coming?.querySelector<HTMLElement>(":scope > [data-swap-light]") ?? null);
    if (end) void end.then(over, () => {});
    else over();
  }, [turn]);
  const across = control ? "items-stretch" : "items-center";
  return <span ref={place} className={cn("relative flex empty:hidden", across, className)}>
    {[...gone.map(one => <span key={one.turn} inert aria-hidden data-swap-going className={cn("pointer-events-none absolute flex", across, control && "inset-y-0")}
      style={{ width: one.width }}><Said lit={false} control={control}>{one.children}</Said></span>),
    name && <span key={turn} ref={standing} className={cn("flex min-w-0", across)}><Said lit={turning && !control && !reducedMotion()} control={control}>{children}</Said></span>]}
  </span>;
}
