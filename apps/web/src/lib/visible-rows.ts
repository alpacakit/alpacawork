/** Drawn now: it has a box, and no content-visibility skips it. A browser that cannot tell counts it drawn. */
export const drawnNow = (element: Element) => element.checkVisibility?.({ contentVisibilityAuto: true }) ?? true;

/**
 * Finds the flow-ordered slice of `candidates` strictly overlapping `(minTop, maxBottom)` with non-zero height using
 * binary search on monotonic element tops (`O(log N + V)`), plus any straddling item or enclosing `[data-motion-key]`
 * ancestor for nested lists that overlaps the same range. Caches every `getBoundingClientRect()` read so callers never
 * measure the same element twice.
 */
export function pickVisibleCandidates(
  root: HTMLElement,
  candidates: readonly HTMLElement[],
  minTop: number,
  maxBottom: number,
  rectCache: Map<HTMLElement, DOMRect> = new Map(),
): HTMLElement[] {
  if (!candidates.length || minTop >= maxBottom) return [];
  const readRect = (item: HTMLElement) => {
    let rect = rectCache.get(item);
    if (!rect) {
      rect = item.getBoundingClientRect();
      rectCache.set(item, rect);
    }
    return rect;
  };
  const flowBounds = (item: HTMLElement) => {
    const rect = readRect(item);
    const top = item.hasAttribute("data-motion-sticky") && item.parentElement
      ? readRect(item.parentElement).top
      : rect.top;
    return { top, bottom: top + rect.height, height: rect.height };
  };
  const overlaps = (item: HTMLElement) => {
    const { top, bottom, height } = flowBounds(item);
    return height > 0 && bottom > minTop && top < maxBottom;
  };
  let lo = 0;
  // When the first item already sits at or below `minTop` (e.g. scrolled to the top), skip probing offscreen items.
  if (flowBounds(candidates[0]!).top < minTop) {
    let hi = candidates.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (flowBounds(candidates[mid]!).top < minTop) lo = mid + 1;
      else hi = mid;
    }
  }
  const picked = new Set<HTMLElement>();
  for (let i = lo - 1; i >= 0; i--) {
    const item = candidates[i]!;
    const bounds = flowBounds(item);
    if (bounds.bottom > minTop) {
      if (bounds.height > 0 && bounds.top < maxBottom) picked.add(item);
    } else {
      break;
    }
  }
  const anchor = candidates[lo] ?? candidates[lo - 1];
  for (let parent = anchor?.parentElement; parent && parent !== root && root.contains(parent); parent = parent.parentElement) {
    if (parent.hasAttribute("data-motion-key") && overlaps(parent)) picked.add(parent);
  }
  for (let i = lo; i < candidates.length; i++) {
    const item = candidates[i]!;
    const bounds = flowBounds(item);
    if (bounds.top >= maxBottom) break;
    if (bounds.height > 0 && bounds.bottom > minTop) picked.add(item);
  }
  return candidates.filter(item => picked.has(item));
}
