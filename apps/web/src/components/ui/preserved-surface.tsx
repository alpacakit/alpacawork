import { Activity, createContext, memo, useContext, useState, type ReactNode } from "react";

const SurfaceRevealContext = createContext(0);

/**
 * Increments each time an enclosing `PreservedSurface` transitions from hidden to visible,
 * so deferred consumers inside `<Activity>` can flush pending updates synchronously on reveal.
 */
export function useSurfaceReveal(): number {
  return useContext(SurfaceRevealContext);
}

/**
 * Keeps a hidden surface's DOM and React state intact while disconnecting effects, observers,
 * and external-store subscriptions through React `<Activity>`.
 * Also skips prop-driven offscreen re-renders while hidden; the latest children render immediately on reveal.
 */
export function PreservedSurface({
  shown,
  children,
}: {
  shown: boolean;
  children: ReactNode;
}) {
  const parentReveal = useContext(SurfaceRevealContext);
  const [state, setState] = useState({ shown, reveal: 0 });
  if (state.shown !== shown) {
    setState({ shown, reveal: shown ? state.reveal + 1 : state.reveal });
  }
  const reveal = parentReveal + state.reveal;
  return (
    <Activity mode={shown ? "visible" : "hidden"}>
      <SurfaceRevealContext value={reveal}>
        <FrozenWhenHidden shown={shown}>{children}</FrozenWhenHidden>
      </SurfaceRevealContext>
    </Activity>
  );
}

const FrozenWhenHidden = memo(
  function FrozenWhenHidden({ children }: { shown: boolean; children: ReactNode }) {
    return children;
  },
  (_prev, next) => !next.shown,
);
