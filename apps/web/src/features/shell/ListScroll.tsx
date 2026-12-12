import { BarRoom } from "@/features/chrome/Bar";
import type { CSSProperties, HTMLAttributes, Ref } from "react";
import { cn } from "@/lib/utils";
import { useSheetCover } from "@/state/sheets";

/** Keep the scrollbar beside the charts and clear the phone sheet. */
export function ListScroll({ ref, className, children, style, ...props }: HTMLAttributes<HTMLDivElement> & {
  ref?: Ref<HTMLDivElement>;
}) {
  const cover = useSheetCover(state => state.height);
  return <div ref={ref} data-list-scroll data-under-bar {...props}
    style={cover ? { ...style, "--sheet-cover": `${cover}px` } as CSSProperties : style}
    className={cn("relative min-h-75 flex-1 basis-0 overflow-auto overscroll-contain scroll-pb-(--list-foot) pb-(--list-foot) narrow:min-h-67.5",
      "-me-3 pe-3", className)}><BarRoom />{children}</div>;
}
