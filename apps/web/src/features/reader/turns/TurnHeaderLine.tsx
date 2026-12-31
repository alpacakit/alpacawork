import type { ReactNode } from "react";

export const TURN_END_WIDTH = "w-3.5 flex-none";
export const TURN_HEADER_END = `flex items-center justify-end ${TURN_END_WIDTH}`;

/** The information can wrap while the controls stay together at the right edge. */
export function TurnHeaderLine({ children, end }: { children: ReactNode; end?: ReactNode }) {
  return (
    <span className="flex w-full min-w-0 items-center gap-2">
      <span data-line-info className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">{children}</span>
      {end && <span className="flex flex-none items-center gap-2">{end}</span>}
    </span>
  );
}
