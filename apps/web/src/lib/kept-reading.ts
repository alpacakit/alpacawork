import { useLayoutEffect, type RefObject } from "react";
import { keepReading } from "./keep-reading";
import { scrollHostOf } from "./motion";

/**
 * Keeps what is read in place in the column `part` scrolls in (itself, when it is the column) while `part` is shown:
 * for a column with no list or position owner of its own, whose pictures get their size as they load.
 */
export function useKeptReading(part: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const host = part.current && scrollHostOf(part.current);
    return host instanceof HTMLElement ? keepReading(host).release : undefined;
  }, [part]);
}
