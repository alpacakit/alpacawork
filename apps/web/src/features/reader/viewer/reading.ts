import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { onFoldSettled } from "@/components/ui/disclosure";
import { noteViewerPosition, subscribeStep, viewerEntryId, viewerPosition, type ViewerPosition } from "@/state/history-step";
import { onReadingMove } from "../reading-move";
import { layOutLines } from "./LineRows";

export function useViewerEntry() {
  return useSyncExternalStore(subscribeStep, viewerEntryId);
}

export const ViewerEntryId = createContext<string | null>(null);
type ReadingScope = {
  read: () => ViewerPosition | undefined;
  note: (change: Partial<ViewerPosition>) => void;
};
export const ViewerReadingScope = createContext<ReadingScope | null>(null);

/** Where what is drawn here keeps its reading: its tab's, else its step's. */
function useReadingScope() {
  const scope = useContext(ViewerReadingScope);
  const id = useContext(ViewerEntryId);
  const read = useCallback(() => scope ? scope.read() : id ? viewerPosition(id) : undefined, [scope, id]);
  const note = useCallback((change: Partial<ViewerPosition>) => {
    if (scope) scope.note(change);
    else if (id) noteViewerPosition(id, change);
  }, [scope, id]);
  return { read, note };
}

export function useViewerReading() {
  const { read, note } = useReadingScope();
  const [initial] = useState(read);
  return { initial, note };
}

/**
 * The reading of what goes from one place to another in the same tab (an automation's results and its runs), each place
 * apart: come back to, one stands as it was left. `leave` forgets one, for a press that opens it anew.
 */
export function usePlacesReading() {
  const scope = useReadingScope(), latest = useRef(scope);
  latest.current = scope;
  return useMemo(() => {
    const places = () => latest.current.read()?.places;
    const write = (place: string, position: ViewerPosition | undefined) => latest.current.note({ places: { ...places(), [place]: position } });
    return {
      at: (place: string): ReadingScope => ({ read: () => places()?.[place], note: change => write(place, { ...places()?.[place], ...change }) }),
      leave: (place: string) => { if (places()?.[place]) write(place, undefined); },
    };
  }, []);
}

/** State that is part of where the reader is (what they unfolded, a choice of what is listed): kept with the place it is read in. */
export function useKept<T>(name: string, fallback: T): [T, (value: T) => void] {
  const { read, note } = useReadingScope();
  const [value, setValue] = useState(() => (read()?.kept?.[name] ?? fallback) as T);
  return [value, next => { setValue(next); note({ kept: { ...read()?.kept, [name]: next } }); }];
}

/** Restore a viewer's own scrollport as its content arrives, yielding to the first reading move. */
export function useViewerScroll({ initial, note }: ReturnType<typeof useViewerReading>) {
  const [area, attach] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!area) return;
    const top = initial?.scroll ?? 0;
    let placing = top > 0;
    const scroll = () => { if (!placing) note({ scroll: area.scrollTop }); };
    const growth = new MutationObserver(restore);
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(restore);
    let stopFolds: (() => void) | null = null;
    function settle() {
      placing = false;
      growth.disconnect();
      sizes?.disconnect();
      stopFolds?.();
      stopFolds = null;
    }
    function restore() {
      if (!area || !placing) return;
      for (const child of area.children) sizes?.observe(child);
      layOutLines(area, top - area.scrollTop + area.clientHeight);
      area.scrollTop = top;
      if (Math.abs(area.scrollTop - top) <= 1) settle();
    }
    if (placing) {
      growth.observe(area, { childList: true, subtree: true, attributes: true });
      sizes?.observe(area);
      stopFolds = onFoldSettled(area, restore);
      restore();
    }
    const stop = onReadingMove(area, () => { if (placing) { settle(); scroll(); } });
    area.addEventListener("scroll", scroll);
    return () => { stop(); settle(); area.removeEventListener("scroll", scroll); };
  }, [area, initial, note]);
  return attach;
}
