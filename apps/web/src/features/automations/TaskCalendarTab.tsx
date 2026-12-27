import { useComposedRefs } from "radix-ui/internal";
import { DETAIL_WIDTH } from "@/features/change-history/widths";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { AutomationCalendar } from "./AutomationCalendar";

/** The automations' calendar as a tab beside a task; what is pressed in it opens beside the task too. */
export function TaskCalendarTab({ task }: { task: string }) {
  const area = useComposedRefs<HTMLDivElement>(useViewerScroll(useViewerReading()), measureScrollGutter);
  return <div data-app-content="automation-calendar" ref={area} data-sheet-scroll className="min-h-0 flex-1 overflow-auto pt-1 pb-8 scroll-gutter">
    <div className={cn("mx-auto", DETAIL_WIDTH.column)}><AutomationCalendar onOpen={(id, { run }) => openInboxAutomationRun(task, id, run)} /></div>
  </div>;
}
