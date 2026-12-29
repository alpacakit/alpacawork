import { createContext, useCallback, useContext, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { onFoldSettled } from "@/components/ui/disclosure";
import { keepReading, type ReadingKeeper } from "@/lib/keep-reading";
import { noteViewerPosition, subscribeStep, viewerEntryId, viewerPosition, type ViewerPosition } from "@/state/history-step";
import { onReadingMove } from "../reading-move";
import { layOutLines } from "./LineRows";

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
  return { initial, note };
}

/**
 * Restore a viewer's own scrollport as its content arrives, yielding to the first reading move. One that shows a written
 * file, whose pictures get their size as they load, says so (`keepsReading`): what is read is then kept in place from
 * when it stands where it was left, never while it is being put there.
 */
export function useViewerScroll({ initial, note }: ReturnType<typeof useViewerReading>, keepsReading = false) {
  const [area, attach] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!area) return;
    const top = initial?.scroll ?? 0;
    let placing = top > 0;
    const scroll = () => { if (!placing) note({ scroll: area.scrollTop }); };
    const growth = new MutationObserver(restore);
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(restore);
    let stopFolds: (() => void) | null = null, keeper: ReadingKeeper | null = null;
    const keep = () => { if (keepsReading) keeper = keepReading(area); };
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
      if (Math.abs(area.scrollTop - top) <= 1) { settle(); keep(); }
    }
    if (placing) {
      growth.observe(area, { childList: true, subtree: true, attributes: true });
      sizes?.observe(area);
      stopFolds = onFoldSettled(area, restore);
      restore();
    } else keep();
    const stop = onReadingMove(area, () => { if (placing) { settle(); keep(); scroll(); } });
    area.addEventListener("scroll", scroll);
    return () => { stop(); settle(); keeper?.release(); area.removeEventListener("scroll", scroll); };
  }, [area, initial, note, keepsReading]);
  return attach;
}
