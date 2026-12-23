import { useCallback, type RefObject } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useConnection } from "@/data/connection";
import type { Task } from "@/data/types";
import { TurnWordsScope } from "@/features/reader/turns/task-facts";
import { hasRightContent, useWidgets, Widgets, type Arrived, type OpenTaskData } from "./RightPanel";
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
export function TaskOverviewView({ data, read, phone = false, foldFlow }: {
  data: OpenTaskData;
  read: ReturnType<typeof useWidgets>;
  phone?: boolean;
  foldFlow?: RefObject<HTMLDivElement | null>;
}) {
  const scroller = useComposedRefs<HTMLDivElement>(foldFlow, measureScrollGutter);
  const { t } = useTranslation("ui");
  const { widgets, checklist, loading, turns, hasOlderTurns, loadOlderTurns, loadingOlderTurns } = read;
  const offline = useConnection((state) => state.offline);
  // The cards come in together: one drawn ahead is pushed down by those above it. Where the rest is not on its way, what is here shows.
  const awaited = loading && !(widgets.length > 0 && (offline || data.detailStopped));
  const loadOlder = useCallback(() => { void loadOlderTurns(); }, [loadOlderTurns]);
  return <TurnWordsScope>
    <div ref={scroller} data-widget-right className="pane-side scroll-gutter-bleed" aria-busy={loading}>
      {awaited ? (
        phone ? <>
          <div data-phone-skeleton><RegionSkeleton shape="overviewPrimary" /></div>
          <div data-phone-skeleton><RegionSkeleton shape="overviewSecondary" /></div>
        </> : <>
          <div data-inbox-widget-skeleton="primary"><RegionSkeleton shape="overviewPrimary" /></div>
          <div data-inbox-widget-skeleton="secondary"><RegionSkeleton shape="overviewSecondary" /></div>
        </>
      ) : !hasRightContent(widgets, data.detail) ? <p className={cn("m-0 py-4 text-sm text-soft", !phone && "px-pane")}>{t("inbox.widgets.nothing")}</p>
        : <Widgets
          key={data.task.id}
          task={data.task}
          detail={data.detail}
          shelves={data.shelves}
          index={data.index}
          lists={data.lists}
          widgets={widgets}
          checklist={checklist}
          turns={turns}
          hasOlderTurns={hasOlderTurns}
          loadOlderTurns={loadOlder}
          loadingOlderTurns={loadingOlderTurns}
          arrived={neverArrived}
          phone={phone}
        />}
    </div>
  </TurnWordsScope>;
}
