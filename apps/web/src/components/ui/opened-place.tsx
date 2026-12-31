import { createContext, useCallback, useContext, useLayoutEffect, useReducer, useRef, useState, type Key, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { TAB_WAIT_MS } from "./loadable";
import { OpeningWait, useWaited, WaitFrom } from "./skeleton";

type Opened = { id: string; within: Key; children: ReactNode };
type Place = Opened & {
  /** Told of `id` as it is shown, for what stands outside the place and goes on with it (a sheet's title). */
  onShown?: () => void;
  /** What stands here until the first opening is whole: with nothing before it to keep, its parts would come one by one. */
  waiting?: ReactNode;
  /** Openings that stay mounted, out of sight, while another is on screen, so what is typed or under way in them stays. */
  staying?: readonly { id: string; children: ReactNode }[];
};

type OpeningState = "coming" | "shown" | "left";
const OpeningContext = createContext<OpeningState>("shown");
/**
 * Where the opening this is drawn in is: still unseen ("coming"), on screen, or already gone on from ("left"). What it
 * does to itself as it opens (its focus, a scroll of the box around the place) waits for "shown": nothing unseen takes focus.
 */
export const useOpeningState = () => useContext(OpeningContext);

/**
 * A place that goes on from one opened thing to another (`id`) keeps the one it was on until the next is whole: the next
 * is drawn unseen over it meanwhile, and takes its place at once when nothing in it is waited for any more, or as it is
 * when TAB_WAIT_MS ran out. `within`: what both must stand in, a former one of another being dropped at once.
 * The kept one is the element last given, so `children` are handed what the place is at (the address, the opened tab) as
 * props or by a provider among them: read from a store in there, it would go on to the next one while still on screen.
 */
export function OpenedPlace({ id, within, children, onShown, waiting, staying = [] }: Place) {
  const last = useRef<Opened>(null);
  // The one on screen, or the next one as soon as it is whole.
  const [shown, setShown] = useState(waiting ? undefined : id);
  // The one what stands outside the place has gone on to as well (onShown).
  const [settled, setSettled] = useState<string>();
  const former = last.current?.id !== id && last.current?.within === within ? last.current : null;
  const holds = !!(former || waiting) && shown !== id;
  const waited = useWaited(holds && id, TAB_WAIT_MS);
  const unseen = holds && !waited;
  const kept = unseen ? former : null;
  useLayoutEffect(() => {
    if (unseen) return;
    if (last.current?.id !== id) onShown?.();
    last.current = { id, within, children };
    setShown(id);
    setSettled(id);
  });
  const openings = new Map([...staying, ...kept ? [kept] : [], { id, children }].map(each => [each.id, each.children]));
  return <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
    {unseen && !kept && waiting}
    {Array.from(openings, ([each, children]) => <Opening key={each} id={each} unseen={unseen && each === id} away={each !== id && each !== kept?.id}
      state={each !== id ? "left" : settled === id ? "shown" : "coming"} onWhole={setShown}>
      {children}
    </Opening>)}
  </div>;
}

/** One opening, from when it is put here until nothing in it is waited for: all its placeholders stand for that one wait. */
function Opening({ id, unseen, away, state, onWhole, children }: {
  id: string; unseen: boolean; away: boolean; state: OpeningState; onWhole: (id: string) => void; children: ReactNode;
}) {
  const outer = useOpeningState();
  // An opening inside another that is under way is part of its wait.
  const outerFrom = useContext(WaitFrom), outerWait = useContext(OpeningWait);
  const [began] = useState(() => outerFrom() ?? performance.now());
  const waits = useRef(0), whole = useRef(false);
  const [, look] = useReducer((count: number) => count + 1, 0);
  const waitFrom = useCallback(() => whole.current ? undefined : began, [began]);
  const wait = useCallback(() => {
    // What a whole opening reads again or further is its own to show.
    if (whole.current) return () => {};
    waits.current++;
    const outerOver = outerWait?.();
    // Looked at once the drawing that ended this wait is on the page, since that may have begun the next one.
    return () => { waits.current--; outerOver?.(); look(); };
  }, [outerWait]);
  useLayoutEffect(() => {
    if (!waits.current) whole.current = true;
    // One that stayed is whole already as it is gone back to.
    if (whole.current && unseen) onWhole(id);
  });
  return <WaitFrom.Provider value={waitFrom}><OpeningWait.Provider value={wait}><OpeningContext value={outer === "shown" ? state : outer}>
    {/* One already left is only looked at: what is typed or pressed in it would be lost with it. */}
    <div inert={state === "left"} hidden={away} className={cn(!away && "flex min-h-0 min-w-0 flex-col", unseen ? "invisible absolute inset-0" : "flex-1")}>{children}</div>
  </OpeningContext></OpeningWait.Provider></WaitFrom.Provider>;
}
