import { createContext, useCallback, useContext, useLayoutEffect, useRef, type CSSProperties, type RefObject } from "react";
import { SCROLL_AWAY_END_ROOM, watchLayerHeight, watchScrollAway } from "@/lib/scroll-away";
import { carryStickyHeads, setStickyHeadInset } from "./sticky-heads";

export type ReadingFoot = {
  setHidden: (hidden: boolean) => void;
  isProtected: () => boolean;
  attach: (reveal: () => void) => () => void;
  reveal: () => void;
};
export const ReadingFootContext = createContext<ReadingFoot | null>(null);

const ROOM = "--reader-header-h";
/** The height the last phone header was first drawn with; one that grows once its content arrives is measured again. */
let firstRoom: number | null = null;
/**
 * The room to draw a newly opened phone reader with. Writing the room only once the header is measured restyles all that
 * was just laid out under it; drawn with it, the measurement writes only where this header is of another height.
 */
export const openingHeaderRoom = (): CSSProperties | undefined =>
  firstRoom === null ? undefined : { [ROOM]: `${firstRoom}px` } as CSSProperties;

/** The header overlays its reading area on a phone: measure its room, then move only the header, never the text. */
export function useReaderHeaderAway(header: RefObject<HTMLDivElement | null>, content: RefObject<HTMLDivElement | null>, enabled: boolean, place: string, placing: RefObject<string | null>) {
  const foot = useContext(ReadingFootContext);
  const tracking = useRef<ReturnType<typeof watchScrollAway> | null>(null);
  /** Until this reader's own header is measured, the room is the one it opened with (openingHeaderRoom). */
  const measuredHere = useRef(false);
  useLayoutEffect(() => {
    const layer = header.current, area = content.current;
    if (!enabled || !layer || !area) return;
    // Common ancestor owning the header visibility state for descendant CSS rules (header, scroller, sticky heads).
    const scope = layer.closest<HTMLElement>(".reader-reading");
    // The measured layer owns the room in the text.
    const room = area.parentElement!.style, kept = Number.parseFloat(room.getPropertyValue(ROOM));
    let height = Number.isFinite(kept) ? kept : 0;
    const writeState = (hidden: boolean) => {
      const value = hidden ? "hidden" : "shown";
      layer.dataset.readerHeader = value;
      layer.inert = hidden;
      scope?.setAttribute("data-reading-header", value);
      foot?.setHidden(hidden);
    };
    const setHidden = (hidden: boolean) => {
      const value = hidden ? "hidden" : "shown";
      if (layer.dataset.readerHeader === value) return;
      carryStickyHeads(area, layer, hidden, () => writeState(hidden));
      setStickyHeadInset(area, hidden ? 0 : height);
    };
    writeState(false);
    setStickyHeadInset(area, height);
    const unwatch = watchLayerHeight(layer, measured => {
      if (!measuredHere.current) firstRoom = measured;
      if (measured === height) return;
      height = measured;
      room.setProperty(ROOM, `${measured}px`);
      if (layer.dataset.readerHeader !== "hidden") setStickyHeadInset(area, measured);
    }, measuredHere.current ? height : undefined);
    measuredHere.current = true;
    tracking.current = watchScrollAway({
      source: area, accepts: element => element === area && placing.current === null,
      height: () => height, hidden: () => layer.dataset.readerHeader === "hidden", setHidden,
      bottomRoom: () => SCROLL_AWAY_END_ROOM,
      controls: () => layer,
      isProtected: foot?.isProtected,
    });
    const detach = foot?.attach(tracking.current.reveal);
    return () => {
      detach?.();
      tracking.current?.stop();
      tracking.current = null;
      unwatch();
      writeState(false);
      setStickyHeadInset(area, 0);
    };
  }, [header, content, enabled, place, placing, foot]);
  const reset = useCallback(() => {
    if (content.current) tracking.current?.reset(content.current);
  }, [content]);
  const rebase = useCallback(() => {
    if (content.current) tracking.current?.rebase(content.current);
  }, [content]);
  return { reset, rebase };
}
