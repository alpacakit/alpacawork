import { Activity, memo, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

/**
 * Keeps a hidden surface's DOM, React state, and optional scroll position intact while disconnecting
 * effects, observers, and external-store subscriptions through React `<Activity>`.
 * Also skips prop-driven offscreen re-renders while hidden; the latest children render immediately on reveal.
 */
export function PreservedSurface({
  shown,
  scrollRef,
  scrollKey,
  children,
}: {
  shown: boolean;
  scrollRef?: RefObject<HTMLElement | null>;
  scrollKey?: string;
  children: ReactNode;
}) {
  return (
    <Activity mode={shown ? "visible" : "hidden"}>
      {scrollRef && <PreserveScroll target={scrollRef} placeKey={scrollKey ?? ""} />}
      <FrozenWhenHidden shown={shown}>{children}</FrozenWhenHidden>
    </Activity>
  );
}

const FrozenWhenHidden = memo(
  function FrozenWhenHidden({ children }: { shown: boolean; children: ReactNode }) {
    return children;
  },
  (_prev, next) => !next.shown,
);

/** Captures scroll offsets before `<Activity>` hides the surface and restores them before paint on return. */
function PreserveScroll({ target, placeKey }: { target: RefObject<HTMLElement | null>; placeKey: string }) {
  const saved = useRef<{ key: string; top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const el = target.current;
    if (!el) return;
    const prior = saved.current;
    saved.current = null;
    if (prior && prior.key === placeKey) {
      el.scrollTop = prior.top;
      el.scrollLeft = prior.left;
    }
    return () => {
      saved.current = { key: placeKey, top: el.scrollTop, left: el.scrollLeft };
    };
  }, [target, placeKey]);
  return null;
}
