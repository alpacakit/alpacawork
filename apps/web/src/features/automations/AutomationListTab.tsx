import { openListedAutomation } from "@/features/inbox/state";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { AutomationsBoard } from "./AutomationsFace";
import { useOpenAutomation } from "./opened";
import { keepPlaceLeft } from "./open";
import type { AutomationListView } from "./place";

/** The automations as a tab beside what is read; what is pressed in it opens beside it. The tab's address holds where it stands. */
export function AutomationListTab({ task, view, onChange }: { task: string; view: AutomationListView; onChange: (view: AutomationListView) => void }) {
  const { automations: place, q = "" } = view;
  const move = (next: typeof place, query = q) => {
    keepPlaceLeft(next);
    onChange({ automations: next, q: query || undefined });
  };
  return <AutomationsBoard ref={useViewerScroll(useViewerReading())} data-sheet-scroll="" inlineSearch
    stand={{ place, query: q, appSearch: false, move, search: query => move(place, query),
      open: openListedAutomation, opened: useOpenAutomation(task) }} />;
}
