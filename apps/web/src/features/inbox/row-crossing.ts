import { useLayoutEffect, useRef, type RefObject } from "react";
import type { Listed } from "@/features/tree/listed-tasks";
import { takeOff, tint } from "@/lib/motion";

/** Whether the start of `title` is what is drawn there: not scrolled away, nor under a sheet or a header. */
function inSight(title: HTMLElement) {
  const { left, top, height } = title.getBoundingClientRect();
  const drawn = document.elementFromPoint(left + 1, top + height / 2);
  return !!drawn && title.contains(drawn);
}

/** Whether `place` is laid out within the list's view; its card may still be unfolding over it. */
function inView(place: HTMLElement, list: HTMLElement) {
  const { top, bottom, width } = place.getBoundingClientRect(), view = list.getBoundingClientRect();
  return width > 0 && top >= view.top && bottom <= view.bottom;
}

/**
 * A row of another section that goes to work is carried there: its title travels from where it was read to its place
 * among the work in progress, or to the folded heading's count, which is tinted as it lands. The row it leaves is gone
 * by then, so its title is taken as the change is drawn (as useRowsMove reads its rows). One not in sight, at either
 * end, just moves.
 */
export function useRowCrossing(list: RefObject<HTMLElement | null>, doing: readonly Listed[], open: boolean) {
  const drawn = useRef(doing), leaving = useRef<Map<string, { title: HTMLElement; fly: ReturnType<typeof takeOff> }> | null>(null);
  if (drawn.current !== doing && !leaving.current) {
    const before = new Set(drawn.current.map(({ task }) => task.id));
    leaving.current = new Map(document.hidden ? [] : doing.flatMap(({ task: { id } }) => {
      const title = before.has(id) ? null
        : list.current?.querySelector<HTMLElement>(`[data-inbox-rows]:not([data-inbox-rows="doing"]) [data-row="${id}"] [data-inbox-line-open]`);
      return title && inSight(title) ? [[id, { title, fly: takeOff(title) }] as const] : [];
    }));
  }
  useLayoutEffect(() => {
    const titles = leaving.current;
    drawn.current = doing;
    leaving.current = null;
    for (const [id, { title, fly }] of titles ?? []) {
      const place = list.current?.querySelector("[data-inbox-doing-card]")?.querySelector<HTMLElement>(open ? `[data-row="${id}"]` : "[data-inbox-doing-toggle]");
      const words = place?.querySelector<HTMLElement>(open ? "[data-inbox-line-open]" : "[data-disclosure-count]");
      if (!place || !words || !inView(place, list.current!)) continue;
      // The row it leaves fades out where it stood (useListMotion), without the words that have gone.
      title.style.visibility = "hidden";
      fly(words, () => tint(place, "changed"));
    }
  }, [doing]);
}
