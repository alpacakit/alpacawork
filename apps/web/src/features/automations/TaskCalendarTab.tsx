import { useComposedRefs } from "radix-ui/internal";
import { DETAIL_WIDTH } from "@/features/change-history/widths";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { AutomationCalendar } from "./AutomationCalendar";
import { useAutomationListLayout } from "./list";
import { useCalendarBeside } from "./open";

/** The automations' calendar as a tab beside a task; what is pressed in it opens beside the task too. */
export function TaskCalendarTab({ task }: { task: string }) {
  const area = useComposedRefs<HTMLDivElement>(useViewerScroll(useViewerReading()), measureScrollGutter);
  const [place, onMove] = useCalendarBeside(), { facts, shown } = useAutomationListLayout(place);
  const { value: open } = useVisibleTaskTab(task, ref => ref.kind === "automation" ? ref.automationId : undefined);
  return <div data-app-content="automation-calendar" ref={area} data-sheet-scroll className="min-h-0 flex-1 overflow-auto pb-8 scroll-gutter">
    <div className={cn("mx-auto", DETAIL_WIDTH.column)}>
      <AutomationCalendar place={place} onMove={onMove} all={facts} shown={shown} open={open} onOpen={(id, view) => openInboxAutomationRun(task, id, view)} />
    </div>
  </div>;
}
