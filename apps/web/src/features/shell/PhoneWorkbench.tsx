import { memo, useCallback, useContext, useDeferredValue, useEffect, useSyncExternalStore } from "react";
import { useWaited } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useQueryClient } from "@tanstack/react-query";
import { readerHasTask, useListPlace } from "@/data/queries";
import { subscribeReads } from "@/data/read-model";
import { WorkspaceContext } from "@/data/workspace-store";
import { AnalysisView } from "@/features/analysis/AnalysisView";
import { AutomationsFace } from "@/features/automations/AutomationsFace";
import { AppBar } from "@/features/chrome/AppBar";
import { Bar, BarRoom } from "@/features/chrome/Bar";
import { NarrowSearchRow } from "@/features/chrome/SearchField";
import { SearchResults } from "@/features/chrome/SearchResults";
import { WorkspaceNotice } from "@/features/chrome/WorkspaceNotice";
import { CoordinatorCard } from "@/features/coordinator/CoordinatorCard";
import { usePhoneReaderInline } from "@/features/inbox/PhoneDetails";
import { Reader, readerBox } from "@/features/reader/Reader";
import { PhoneTaskList } from "@/features/tree/PhoneTaskList";
import { barVars, useBar, useBarAutoHide } from "@/state/bar";
import { urlValue } from "@/state/screen-settings";
import { awaitedTask, isSearchShown, shownInReader, useViewStore } from "@/state/view-store";
import { ListScroll } from "./ListScroll";
import { ListPlaceholder } from "./ListPlaceholder";
import type { WorkbenchParts } from "./Workbench";

export function PhoneWorkbench({ ready, regionReady, progress, dialogs, guide }: WorkbenchParts) {
  const waited = useWaited(!regionReady);
  const hidden = useBar(state => state.hidden);
  const height = useBar(state => state.height);
  const reader = useReaderOpen();
  const whole = useViewStore(state => state.reader.whole);
  const search = useViewStore(isSearchShown);
  const covered = reader && !!whole;
  useBarAutoHide(search || covered);
  useEffect(() => () => useBar.getState().setHidden(false), []);

  return <div data-page data-phone style={barVars(height, hidden)}
    className="flex min-h-[calc(100dvh-1px)] flex-col bg-bg pr-(--screen-right) pl-(--screen-left)">
    <Bar inert={covered}>
      <AppBar />
      <div className="px-3 has-[[data-workspace-notice]]:pb-2">
        <NarrowSearchRow />
        {ready && <WorkspaceNotice />}
      </div>
    </Bar>
    {progress}
    <main id="main" className="@container flex min-h-0 w-full flex-1 flex-col px-3 pb-6">
      {regionReady ? <>
        <div inert={covered} className="contents"><PhoneFace /></div>
        <PhoneReader />
      </> : waited ? <>
        <BarRoom />
        <RegionSkeleton shape="rows" />
        {reader && <div className="fixed inset-x-0 bottom-0 z-(--layer-reader) h-[67dvh]">
          <RegionSkeleton shape="reader" className={readerBox("sheet")} />
        </div>}
      </> : null}
    </main>
    {dialogs}
    {ready && <CoordinatorCard />}
    {guide}
  </div>;
}

const PhoneReader = memo(function PhoneReader() {
  const inline = usePhoneReaderInline();
  return <Reader mode="sheet" inline={inline} />;
});

const PhoneFace = memo(function PhoneFace() {
  const place = useDeferredValue(useListPlace());
  const project = useViewStore(state => state.project);
  const automations = useViewStore(state => state.automations);
  const analysis = useViewStore(state => state.analysis);
  if (place === "lookup" && project) return <div className="flex min-h-67.5 flex-1 flex-col">
    <BarRoom /><ListPlaceholder project={project} />
  </div>;
  if (automations) return <div className="-mx-3 flex min-h-67.5 flex-1 basis-0 flex-col">
    <BarRoom /><AutomationsFace place={automations} />
  </div>;
  if (analysis) return <AnalysisView place={analysis} mode="sheet" />;
  if (place === "search") return <ListScroll><SearchResults /></ListScroll>;
  if (place === "no-projects" || place === "welcome") return <ListScroll><ListPlaceholder place={place} /></ListScroll>;
  return <PhoneTaskList />;
});

/** Keep the list reachable unless a whole sheet actually covers it, including during a task lookup. */
function useReaderOpen() {
  const frame = useContext(WorkspaceContext);
  const client = useQueryClient();
  const subscribe = useCallback((changed: () => void) => {
    const stopView = useViewStore.subscribe(changed), stopFrame = frame?.subscribe(changed), stopReads = subscribeReads(client, changed);
    return () => { stopView(); stopFrame?.(); stopReads(); };
  }, [frame, client]);
  return useSyncExternalStore(subscribe, () => {
    const data = frame?.getState(), view = useViewStore.getState();
    // An automation stands in the reader's window as a task does.
    if (view.automation) return true;
    if (!data) return !!urlValue("task") || !!urlValue("automation");
    const selected = shownInReader(view);
    return awaitedTask(view) !== null || selected !== null && readerHasTask(client, data, selected);
  });
}
