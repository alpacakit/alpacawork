import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useComposedRefs } from "radix-ui/internal";
import { HEAD_MARK_GAP } from "@/components/ui/button";
import { syncScrolled, watchScrollEdge } from "@/lib/scroll-edge";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { HeadAction, useHeadScoped } from "./head-action";
import { useOpeningState } from "./opened-place";

/** Where the first line goes: null until its bar is drawn, undefined where there is none. */
const LineContext = createContext<HTMLElement | null | undefined>(undefined);

/** Marks the bar as scrolled by what scrolls under it, which stands next to it. */
const underEdge = (bar: HTMLElement | null) => {
  const area = bar?.nextElementSibling;
  if (!bar || !(area instanceof HTMLElement)) return;
  syncScrolled(bar, area.scrollTop);
  return watchScrollEdge(area, bar);
};

/**
 * What scrolls (`children`, one element), under the first line of what it shows (HeadLine) with its `marks` at the end:
 * both stay in sight, and the marks stay where they are while what is shown changes. A panel with a heading of its own
 * takes the marks there and leaves the line where it is written, as does what has no `marks` at all; `marks` that draw
 * nothing still keep the line in its bar. `column`: the width its words stand in.
 */
export function HeadLined({ marks, column, children }: { marks?: ReactNode; column: string; children: ReactNode }) {
  const [place, setPlace] = useState<HTMLElement | null>(null);
  const scoped = useHeadScoped(), barred = !!marks && !scoped;
  const shown = marks && <div data-head-marks className={cn("flex flex-none items-center", barred && "-me-(--hang)", HEAD_MARK_GAP)}>{marks}</div>;
  const bar = useComposedRefs<HTMLDivElement>(measureScrollGutter, underEdge);
  return <LineContext value={barred ? place : undefined}>
    {barred ? <div ref={bar} data-head-line-bar className="flex-none overflow-hidden border-b border-transparent py-1 scroll-gutter data-scrolled:border-line">
      <div className={cn("mx-auto flex w-full items-start gap-3", column)}>
        <div ref={setPlace} className="flex min-h-(--control) min-w-0 flex-1 items-center" />
        {shown}
      </div>
    </div> : <HeadAction>{shown}</HeadAction>}
    {children}
  </LineContext>;
}

/** The first line of what is shown, in the bar over it where it has one (HeadLined). `className`: how it stands where it has none. */
export function HeadLine({ className, children }: { className?: string; children: ReactNode }) {
  const place = useContext(LineContext), coming = useOpeningState() === "coming";
  if (place === undefined) return <div className={className}>{children}</div>;
  return place && !coming ? createPortal(<div className="min-w-0 flex-1">{children}</div>, place) : null;
}
