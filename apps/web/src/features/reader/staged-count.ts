import { startTransition, useEffect, useState } from "react";

export type StagedCountOptions = {
  /** Total number of items that can be mounted. */
  total: number;
  /** Number of items mounted on the opening frame. */
  initial: number;
  /** Additional items appended per committed frame until all items are mounted. */
  chunk: number;
  /** Whether staged progression is active (e.g. false while data has not arrived yet). */
  active?: boolean;
  /** Mount all items immediately without staging (e.g. jump, URL target, or scroll restoration). */
  all?: boolean;
  /** Minimum number of items that must be mounted immediately on the current frame. */
  minimum?: number;
  /** Changing this key resets staging back to `initial` (respecting `all` and `minimum`). */
  resetKey?: string;
  /** Evaluated against the current staged limit; returning true flushes to all items immediately. */
  needsAll?: (limit: number) => boolean;
};

/**
 * Shared progressive-mounting rule for long History feeds and turn work flows:
 * paint the opening screen immediately, append the remaining items in frame-budget chunks after
 * each paint until every item is mounted, and flush immediately when a target or restoration needs all rows.
 */
export function useStagedCount({
  total,
  initial,
  chunk,
  active = true,
  all = false,
  minimum = 0,
  resetKey = "",
  needsAll,
}: StagedCountOptions): { limit: number; partial: boolean } {
  const [state, setState] = useState(() => ({
    key: resetKey,
    limit: all ? Infinity : Math.max(initial, minimum),
  }));
  const base = state.key === resetKey ? state.limit : all ? Infinity : Math.max(initial, minimum);
  const floor = Math.max(base, minimum);
  const flushed = all || (Number.isFinite(floor) && needsAll?.(floor) === true);
  // Everything is drawn: room for a chunk more is kept, so that what arrives next takes nothing drawn off the page.
  const limit = flushed ? Infinity : active && total > 0 && total <= floor ? Math.max(floor, total + chunk) : floor;
  if (state.key !== resetKey || state.limit !== limit) {
    setState({ key: resetKey, limit });
  }
  const partial = active && limit < total;
  useEffect(() => {
    if (!partial) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        startTransition(() => setState(current => {
          const currentLimit = current.key === resetKey ? current.limit : Math.max(initial, minimum);
          if (!Number.isFinite(currentLimit)) return current;
          const next = Math.max(currentLimit, minimum) + chunk;
          return { key: resetKey, limit: next >= total ? Infinity : next };
        }));
      }, 0);
    });
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [partial, limit, total, chunk, initial, minimum, resetKey]);
  return { limit, partial };
}
