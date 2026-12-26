import { useCallback, useContext, useLayoutEffect, useReducer, useRef, useState, type Key, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { TAB_WAIT_MS, useWaited } from "./loadable";
import { OpeningWait, WaitFrom } from "./skeleton";

type Opened = { id: string; within: Key; children: ReactNode };
type Place = Opened & {
  /** Told of `id` as it is shown, for what stands outside the place and goes on with it (a sheet's title). */
  onShown?: () => void;
};

/**
 * A place that goes on from one opened thing to another (`id`) keeps the one it was on until the next is whole: the next
 * is drawn unseen over it meanwhile, and takes its place at once when nothing in it is waited for any more, or as it is
 * when TAB_WAIT_MS ran out. `within`: what both must stand in, a former one of another being dropped at once.
 * The kept one is the element last given, so `children` are handed what the place is at (the address, the opened tab) as
 * props or by a provider among them: read from a store in there, it would go on to the next one while still on screen.
 */
export function OpenedPlace({ id, within, children, onShown }: Place) {
  const last = useRef<Opened>(null);
  // The one on screen, or the next one as soon as it is whole.
  const [shown, setShown] = useState(id);
  const former = last.current?.id !== id && last.current?.within === within ? last.current : null;
  const waited = useWaited(!!former && shown !== id && id, TAB_WAIT_MS);
  const kept = shown === id || waited ? null : former;
  useLayoutEffect(() => {
    if (kept) return;
    if (last.current?.id !== id) onShown?.();
    last.current = { id, within, children };
    setShown(id);
  });
  return <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
    {[...kept ? [kept] : [], { id, children }].map(each => <Opening key={each.id} id={each.id} unseen={!!kept && each.id === id} left={each === kept} onWhole={setShown}>
      {each.children}
    </Opening>)}
  </div>;
}

/** One opening, from when it is put here until nothing in it is waited for: all its placeholders stand for that one wait. */
function Opening({ id, unseen, left, onWhole, children }: { id: string; unseen: boolean; left: boolean; onWhole: (id: string) => void; children: ReactNode }) {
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
    if (whole.current || waits.current) return;
    whole.current = true;
    onWhole(id);
  });
  return <WaitFrom.Provider value={waitFrom}><OpeningWait.Provider value={wait}>
    {/* One already left is only looked at: what is typed or pressed in it would be lost with it. */}
    <div inert={left} className={cn("flex min-h-0 min-w-0 flex-col", unseen ? "invisible absolute inset-0" : "flex-1")}>{children}</div>
  </OpeningWait.Provider></WaitFrom.Provider>;
}
