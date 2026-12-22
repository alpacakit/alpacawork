import { BarRoom } from "@/features/chrome/Bar";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { watchScrollMore } from "@/lib/scroll-more";
import { useSurfaceDocument } from "@/lib/surface";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type Ref } from "react";
import { cn } from "@/lib/utils";
import { useSheetCover } from "@/state/sheets";

/**
 * One scroll box for the list and its stand-ins. An overlaid frame supplies the bar and reserves the phone's foot. The box
 * carries its bar's width (`--scroll-gutter`) for its side padding.
 * When `fade` is set, wraps the scroller in a `scroll-more-y` frame whose `data-more` updates directly on the DOM so
 * scrolled edges fade without re-rendering list rows.
 */
export function ListScroll({ ref, className, children, style, overlaid = false, fade, ...props }: HTMLAttributes<HTMLDivElement> & {
  ref?: Ref<HTMLDivElement>;
  overlaid?: boolean;
  fade?: "both" | "start";
}) {
  const cover = useSheetCover(state => overlaid ? state.height : 0);
  const at = useSurfaceDocument();
  const frameRef = useRef<HTMLDivElement>(null);
  const [scroller, setScrollerEl] = useState<HTMLDivElement | null>(null);
  const measure = useCallback((node: HTMLDivElement | null) => {
    measureScrollGutter(node);
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  }, [ref]);
  const setScroller = useCallback((node: HTMLDivElement | null) => {
    setScrollerEl(node);
    measure(node);
  }, [measure]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!fade || !scroller || !frame) return;
    return watchScrollMore(scroller, frame, "y");
  }, [fade, scroller, at]);

  const box = <div ref={fade ? setScroller : measure} data-list-scroll={overlaid || undefined} {...props}
    style={cover ? { ...style, "--sheet-cover": `${cover}px` } as CSSProperties : style}
    className={cn("min-h-0 flex-1 overflow-auto", overlaid &&
      "relative min-h-75 basis-0 overscroll-contain scroll-pb-(--list-foot) scroll-pt-(--bar-h) pb-(--list-foot) narrow:min-h-67.5",
      className)}>
    {overlaid && <BarRoom />}
    {children}
  </div>;

  if (!fade) return box;
  return <div ref={frameRef} data-scroll-fade={fade} className="scroll-more-y flex min-h-0 flex-1 flex-col">
    {box}
  </div>;
}
