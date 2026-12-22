import { useCallback, type RefObject } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { RegionSkeleton } from "@/components/ui/skeleton";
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
export function TaskOverviewView({ data, read, arrived = neverArrived, phone = false, foldFlow, hidden }: {
  data: OpenTaskData;
  read: ReturnType<typeof useWidgets>;
  arrived?: Arrived;
  phone?: boolean;
  foldFlow?: RefObject<HTMLDivElement | null>;
  hidden?: boolean;
}) {
  const scroller = useComposedRefs<HTMLDivElement>(foldFlow, measureScrollGutter);
  const { t } = useTranslation("ui");
  const { widgets, checklist, loading, turns, hasOlderTurns, loadOlderTurns, loadingOlderTurns } = read;
  const loadOlder = useCallback(() => { void loadOlderTurns(); }, [loadOlderTurns]);
  return <TurnWordsScope>
    <div ref={scroller} data-widget-right className="pane-side scroll-gutter-bleed" aria-busy={loading} hidden={hidden || undefined}>
      {loading && widgets.length === 0 ? (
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
          arrived={arrived}
          phone={phone}
        />}
    </div>
  </TurnWordsScope>;
}
