import { createContext, useCallback, useContext, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { onFoldSettled } from "@/components/ui/disclosure";
import { noteViewerPosition, subscribeStep, viewerEntryId, viewerPosition, type ViewerPosition } from "@/state/history-step";
import { onReadingMove } from "../reading-move";

export function useViewerEntry() {
  return useSyncExternalStore(subscribeStep, viewerEntryId);
}

export const ViewerEntryId = createContext<string | null>(null);
export const ViewerReadingScope = createContext<{
  read: () => ViewerPosition | undefined;
  note: (change: Partial<ViewerPosition>) => void;
} | null>(null);

export function useViewerReading() {
  const scope = useContext(ViewerReadingScope);
  const id = useContext(ViewerEntryId);
  const read = useCallback(() => scope ? scope.read() : id ? viewerPosition(id) : undefined, [scope, id]);
  const [initial] = useState(read);
  const note = useCallback((change: Partial<ViewerPosition>) => {
    if (scope) scope.note(change);
    else if (id) noteViewerPosition(id, change);
  }, [scope, id]);
  const noteChecks = (item: string, open: boolean, seq: number | null) => {
    if (!scope && !id) return;
    const checks = { ...read()?.checks };
    if (open) checks[item] = seq; else delete checks[item];
    note({ checks });
  };
  return { initial, note, noteChecks };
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
