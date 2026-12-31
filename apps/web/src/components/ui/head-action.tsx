import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useOpeningState } from "./opened-place";

type Head = { end: HTMLElement | null; setEnd: (end: HTMLElement | null) => void };
const HeadContext = createContext<Head | null>(null);

/** A panel whose heading takes in the marks of what it shows (HeadAction). */
export function HeadScope({ children }: { children: ReactNode }) {
  const [end, setEnd] = useState<HTMLElement | null>(null);
  return <HeadContext value={useMemo(() => ({ end, setEnd }), [end])}>{children}</HeadContext>;
}

/** Whether a panel's heading takes the marks written here. */
export const useHeadScoped = () => useContext(HeadContext) !== null;

/** The end of the panel's heading, where those marks stand. */
export function HeadActions() {
  return <span ref={useContext(HeadContext)?.setEnd} data-head-actions className="flex flex-none items-center empty:hidden" />;
}

/** A mark of what is shown: at the end of the panel's heading where there is one, else where it is written. */
export function HeadAction({ children }: { children: ReactNode }) {
  const head = useContext(HeadContext), coming = useOpeningState() === "coming";
  return !head ? children : head.end && !coming ? createPortal(children, head.end) : null;
}
