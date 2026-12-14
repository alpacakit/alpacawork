import { BarRoom } from "@/features/chrome/Bar";
import type { CSSProperties, HTMLAttributes, Ref } from "react";
import { cn } from "@/lib/utils";
import { useSheetCover } from "@/state/sheets";

/** One scroll box for the list and its stand-ins. An overlaid frame supplies the bar and reserves the phone's foot. */
export function ListScroll({ ref, className, children, style, overlaid = false, ...props }: HTMLAttributes<HTMLDivElement> & {
  ref?: Ref<HTMLDivElement>;
  overlaid?: boolean;
}) {
  const cover = useSheetCover(state => overlaid ? state.height : 0);
  return <div ref={ref} data-list-scroll={overlaid || undefined} data-under-bar={overlaid || undefined} {...props}
    style={cover ? { ...style, "--sheet-cover": `${cover}px` } as CSSProperties : style}
    className={cn("min-h-0 flex-1 overflow-auto", overlaid &&
      "relative min-h-75 basis-0 overscroll-contain scroll-pb-(--list-foot) scroll-pt-(--bar-in) pb-(--list-foot) narrow:min-h-67.5 -me-3 pe-3",
      className)}>
    {overlaid && <BarRoom />}
    {children}
  </div>;
}
