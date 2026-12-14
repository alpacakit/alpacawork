import { createContext, useContext, type ComponentProps } from "react";
import { cn } from "./utils";

/** Shared container group class and divider classes owned together so callers cannot wire only half of the pair. */
export const SCROLL_EDGE_GROUP = "group/scroll-edge";
const SCROLL_EDGE_DIVIDER =
  "group-data-scrolled/scroll-edge:after:absolute group-data-scrolled/scroll-edge:after:inset-x-0 group-data-scrolled/scroll-edge:after:-bottom-px group-data-scrolled/scroll-edge:after:h-px group-data-scrolled/scroll-edge:after:bg-rule";

const ScrollEdgeContext = createContext(false);

/**
 * Reflects whether a scroll container has moved past its top edge via its `data-scrolled` DOM attribute,
 * avoiding React state updates and subtree re-renders for purely visual scroll dividers.
 * Call directly when `scrollTop` changes programmatically (scroll restoration, portal moves, or an external scroll feed).
 */
export function syncScrolled(target: HTMLElement | null, scrollTop?: number): boolean {
  if (!target) return false;
  const scrolled = (scrollTop ?? target.scrollTop) > 0;
  if (target.hasAttribute("data-scrolled") !== scrolled) target.toggleAttribute("data-scrolled", scrolled);
  return scrolled;
}

/**
 * Scroll container that owns the `data-scrolled` edge mark and provides the scope required by
 * `useScrollEdgeDivider()` (such as `PanelFirstRow`).
 */
export function ScrollEdgeBox({
  className,
  onScroll,
  onScrollTop,
  children,
  ...props
}: ComponentProps<"div"> & { onScrollTop?: (top: number) => void }) {
  return (
    <ScrollEdgeContext.Provider value={true}>
      <div
        {...props}
        className={cn(SCROLL_EDGE_GROUP, className)}
        onScroll={(event) => {
          const top = event.currentTarget.scrollTop;
          syncScrolled(event.currentTarget, top);
          onScrollTop?.(top);
          onScroll?.(event);
        }}
      >
        {children}
      </div>
    </ScrollEdgeContext.Provider>
  );
}

/**
 * Returns the sticky-header divider classes driven by the enclosing `ScrollEdgeBox`'s `data-scrolled` attribute.
 * Throws if rendered outside a `ScrollEdgeBox` so a caller cannot silently drop the divider.
 */
export function useScrollEdgeDivider(): string {
  if (!useContext(ScrollEdgeContext)) {
    throw new Error("useScrollEdgeDivider must be used inside a ScrollEdgeBox");
  }
  return SCROLL_EDGE_DIVIDER;
}
