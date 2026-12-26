import type { RefObject } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import type { Task } from "@/data/types";
import { OverviewCards, useArrivals, useShownOverview, useWidgets, type OpenTaskData } from "./RightPanel";
import { useSideTaskData } from "./side-shared";

const NO_CARDS: never[] = [];

/**
 * The task and the facts its Overview cards need, read through the same Owner as the side column and phone details.
 * `open`: the cards are in sight; what arrives while they are not is unread once they are.
 */
export function useTaskOverview(task: Task, open = true) {
  const side = useSideTaskData(task.id);
  const data: OpenTaskData = { ...side, task };
  const read = useWidgets(data);
  const cards = useShownOverview(read);
  const arrivals = useArrivals(cards.shown?.task, cards.held?.widgets ?? NO_CARDS, open);
  return { data, read, overview: { ...cards, ...arrivals, loading: read.loading } };
}

/**
 * The Overview cards for one task: the same cards the right column and the phone's details tab show, without their
 * column frame. Used where the reader has its own tab row instead of a side column.
 */
export function TaskOverviewView({ overview: { shown, busy, waited, arrived, loading }, phone = false, foldFlow }: {
  overview: ReturnType<typeof useTaskOverview>["overview"];
  phone?: boolean;
  foldFlow?: RefObject<HTMLDivElement | null>;
}) {
  const scroller = useComposedRefs<HTMLDivElement>(foldFlow, measureScrollGutter);
  return <div ref={scroller} data-widget-right className="pane-side scroll-gutter-bleed" aria-busy={loading} inert={busy}>
    <OverviewCards shown={shown} arrived={arrived} phone={phone} waited={waited} />
  </div>;
}
