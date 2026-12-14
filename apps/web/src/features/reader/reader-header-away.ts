import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { watchLayerHeight, watchScrollAway } from "@/lib/scroll-away";
import { flipStickyHeads, setStickyHeadInset } from "./sticky-heads";

/** The header overlays its reading area on a phone: measure its room, then move only the header, never the text. */
export function useReaderHeaderAway(header: RefObject<HTMLDivElement | null>, content: RefObject<HTMLDivElement | null>, enabled: boolean, place: string, placing: RefObject<string | null>) {
  const tracking = useRef<ReturnType<typeof watchScrollAway> | null>(null);
  useLayoutEffect(() => {
    const layer = header.current, area = content.current;
    if (!enabled || !layer || !area) return;
    // Common ancestor owning the header visibility state for descendant CSS rules (header, scroller, sticky heads).
    const scope = layer.closest<HTMLElement>(".reader-reading");
    // The measured layer owns the room in the text.
    const room = area.parentElement!.style, kept = Number.parseFloat(room.getPropertyValue("--reader-header-h"));
    let height = Number.isFinite(kept) ? kept : 0;
    const writeState = (hidden: boolean) => {
      const value = hidden ? "hidden" : "shown";
      layer.dataset.readerHeader = value;
      layer.inert = hidden;
      scope?.setAttribute("data-reading-header", value);
    };
    const setHidden = (hidden: boolean) => {
      const value = hidden ? "hidden" : "shown";
      if (layer.dataset.readerHeader === value) return;
      flipStickyHeads(area, hidden, height, () => writeState(hidden));
      setStickyHeadInset(area, hidden ? 0 : height);
    };
    writeState(false);
    setStickyHeadInset(area, height);
    const unwatch = watchLayerHeight(layer, measured => {
      height = measured;
      room.setProperty("--reader-header-h", `${measured}px`);
      if (layer.dataset.readerHeader !== "hidden") setStickyHeadInset(area, measured);
    }, Number.isFinite(kept) ? kept : undefined);
    tracking.current = watchScrollAway({
      source: area, accepts: element => element === area && placing.current === null,
      height: () => height, hidden: () => layer.dataset.readerHeader === "hidden", setHidden,
      controls: () => layer,
    });
    return () => {
      tracking.current?.stop();
      tracking.current = null;
      unwatch();
      writeState(false);
      setStickyHeadInset(area, 0);
    };
  }, [header, content, enabled, place, placing]);
  const reset = useCallback(() => {
    if (content.current) tracking.current?.reset(content.current);
  }, [content]);
  const rebase = useCallback(() => {
    if (content.current) tracking.current?.rebase(content.current);
  }, [content]);
  return { reset, rebase };
}
