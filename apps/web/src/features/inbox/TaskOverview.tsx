import type { RefObject } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import type { Task } from "@/data/types";
import { OverviewCards, useShownOverview, useWidgets, type Arrived, type OpenTaskData, type OverviewRead } from "./RightPanel";
import { useSideTaskData } from "./side-shared";

const neverArrived: Arrived = () => false;

/** The task and the facts its Overview cards need, read through the same Owner as the side column and phone details. */
export function useTaskOverview(task: Task) {
  const side = useSideTaskData(task.id);
  const data: OpenTaskData = { ...side, task };
  const read = useWidgets(data);
  return { data, read };
}

/**
 * The Overview cards for one task: the same cards the right column and the phone's details tab show, without their
 * column frame. Used where the reader has its own tab row instead of a side column.
 */
export function TaskOverviewView({ read, arrived = neverArrived, phone = false, foldFlow }: {
  read: OverviewRead;
  arrived?: Arrived;
  phone?: boolean;
  foldFlow?: RefObject<HTMLDivElement | null>;
}) {
  const scroller = useComposedRefs<HTMLDivElement>(foldFlow, measureScrollGutter);
  const { shown, busy, waited } = useShownOverview(read);
  return <div ref={scroller} data-widget-right className="pane-side scroll-gutter-bleed" aria-busy={read.loading} inert={busy}>
    <OverviewCards shown={shown} arrived={arrived} phone={phone} waited={waited} />
  </div>;
}
