import { useMemo, useState } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { DETAIL_WIDTH } from "@/features/change-history/widths";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { useHeldPress } from "@/lib/held-press";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { AutomationCalendar } from "./AutomationCalendar";
import { matchesAutomation } from "./filters";
import { useAutomationFacts } from "./list";
import { useCalendarBeside } from "./open";

/** The automations' calendar as a tab beside a task; what is pressed in it opens beside the task too. */
export function TaskCalendarTab({ task }: { task: string }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null), area = useComposedRefs<HTMLDivElement>(useViewerScroll(useViewerReading()), setBox, measureScrollGutter);
  useHeldPress(box);
  const [place, onMove] = useCalendarBeside(), list = useAutomationFacts();
  // What is searched for beside a task is a task: only what the calendar offers itself narrows it.
  const listed = { ...list, shown: useMemo(() => list.facts.filter(each => matchesAutomation(each, place, "")), [list.facts, place]) };
  const { value: id } = useVisibleTaskTab(task, ref => ref.kind === "automation" || ref.kind === "automation-part" ? ref.automationId : undefined);
  const { value: runs } = useVisibleTaskTab(task, ref => ref.kind === "automation" ? ref.runs : undefined);
  const { value: run } = useVisibleTaskTab(task, ref => ref.kind === "automation" ? ref.run : undefined);
  return <div data-app-content="automation-calendar" ref={area} data-sheet-scroll className="min-h-0 flex-1 overflow-auto pb-8 scroll-gutter">
    <div className={cn("mx-auto", DETAIL_WIDTH.column)}>
      <AutomationCalendar place={place} onMove={onMove} onClear={() => onMove({ scope: undefined })} listed={listed} open={id ? { id, runs, run } : null}
        onOpen={(id, view) => openInboxAutomationRun(task, id, view)} />
    </div>
  </div>;
}
