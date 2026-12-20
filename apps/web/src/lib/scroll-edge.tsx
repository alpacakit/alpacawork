import { createContext, useCallback, useContext, useEffect, useRef, type ComponentProps } from "react";
import { subscribeScroll } from "./scroll-hub";
import { cn } from "./utils";

/** Shared container group class and divider classes owned together so callers cannot wire only half of the pair. */
export const SCROLL_EDGE_GROUP = "group/scroll-edge";
const SCROLL_EDGE_DIVIDER =
  "group-data-scrolled/scroll-edge:after:absolute group-data-scrolled/scroll-edge:after:inset-x-0 group-data-scrolled/scroll-edge:after:-bottom-px group-data-scrolled/scroll-edge:after:h-px group-data-scrolled/scroll-edge:after:bg-rule";

const ScrollEdgeContext = createContext(false);

/**
 * Reflects whether a scroll container has moved past its top edge via its `data-scrolled` DOM attribute,
 * avoiding React state updates and subtree re-renders for purely visual scroll dividers.
 * Call directly when `scrollTop` changes programmatically (scroll restoration, portal moves, or a view reset).
 */
export function syncScrolled(target: HTMLElement | null, scrollTop?: number): boolean {
  if (!target) return false;
  const scrolled = (scrollTop ?? target.scrollTop) > 0;
  if (target.hasAttribute("data-scrolled") !== scrolled) target.toggleAttribute("data-scrolled", scrolled);
  return scrolled;
}

/**
 * Subscribes `source` through `scroll-hub` so `scrollTop` is sampled once in the read step and
 * `data-scrolled` is written onto `target` in the write phase (defaulting to `source` itself).
 */
export function watchScrollEdge(source: HTMLElement, target: HTMLElement = source): () => void {
  return subscribeScroll(source, (_scrolled, top) => {
    syncScrolled(target, top);
  }, "write");
}

/**
 * Scroll container that owns the `data-scrolled` edge mark via `scroll-hub` and provides the scope required by
 * `useScrollEdgeDivider()` (such as the tree's root row in `FamilyTree`).
 */
export function ScrollEdgeBox({
  ref,
  className,
  onScrollTop,
  children,
  ...props
}: ComponentProps<"div"> & { onScrollTop?: (top: number) => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const onTopRef = useRef(onScrollTop);
  onTopRef.current = onScrollTop;
  const hasOnTop = !!onScrollTop;
  const setRef = useCallback((node: HTMLDivElement | null) => {
    boxRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  }, [ref]);
  useEffect(() => {
    const node = boxRef.current;
    if (!node) return;
    const stopTop = hasOnTop ? subscribeScroll(node, (_target, top) => { onTopRef.current?.(top); }, "read") : undefined;
    const stopEdge = watchScrollEdge(node);
    return () => { stopTop?.(); stopEdge(); };
  }, [hasOnTop]);
  return (
    <ScrollEdgeContext.Provider value={true}>
      <div
        {...props}
        ref={setRef}
        className={cn(SCROLL_EDGE_GROUP, className)}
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
