import { memo, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PreservedSurface } from "@/components/ui/preserved-surface";
import { restingHeight, useScreenHeight } from "@/components/ui/bottom-sheet";
import { Bar as SkeletonBar, RegionSkeleton, useWaited } from "@/components/ui/skeleton";
import { useQueryClient } from "@tanstack/react-query";
import { readerHasTask } from "@/data/queries";
import { subscribeReads } from "@/data/read-model";
import { WorkspaceContext } from "@/data/workspace-store";
import { LazyAnalysisView } from "@/features/analysis/lazy";
import { LazyAutomationsFace } from "@/features/automations/lazy";
import { LazyChangeHistoryFace } from "@/features/change-history/lazy";
import { usePresenceActivity } from "@/data/presence";
import { BarMenu } from "@/features/chrome/BarMenu";
import { Bar, BarRoom } from "@/features/chrome/Bar";
import { WorkspaceNotice } from "@/features/chrome/WorkspaceNotice";
import { CoordinatorCard } from "@/features/coordinator/CoordinatorCard";
import { cn } from "@/lib/utils";
import { useInboxPage, usePageFlag } from "@/features/inbox/inbox-page";
import { HEADER_CONTROL_SIZE } from "@/features/chrome/header-layout";
import { InboxWaitingButton } from "@/features/inbox/InboxViewButton";
import { usePhoneReaderInline } from "@/features/inbox/PhoneDetails";
import { PhoneBesideSheet } from "@/features/inbox/PhoneBesideSheet";
import { ReopenPhoneTabs } from "@/features/inbox/PhoneItemPanels";
import { Reader, readerBox } from "@/features/reader/Reader";
import { keepFocusInside } from "@/features/reader/TaskSheet";
import { ListHeader } from "@/features/inbox/ListHeader";
import { useListWidthTier, type ListWidthTier } from "@/features/inbox/HomeTaskList";
import { ListPane } from "@/features/inbox/ListPane";
import { ReadingFootContext } from "@/features/reader/reader-header-away";
import { useDialogStore } from "@/state/dialog-store";
import { usePhoneChromeAway } from "./phone-chrome-away";
import { usePhoneTouchPress } from "./phone-touch-press";
import { useBar } from "@/state/bar";
import { newStand, useSheetCover } from "@/state/sheets";
import { urlValue } from "@/state/screen-settings";
import { currentEntry } from "@/state/history-step";
import { awaitedTask, faceOf, storedReaderTask, useViewStore } from "@/state/view-store";
import type { WorkbenchParts } from "./Workbench";
import { COORDINATOR_VIEWPORT_FOOT, COORDINATOR_VIEWPORT_FADE, COORDINATOR_PILL_FRAME, COORDINATOR_CAPSULE_FRAME } from "@/components/ui/coordinator-frame";

/** Fallback phone viewport width used only before layout measurement (e.g. jsdom tests without layout); real viewports measure actual width before paint. */
const PHONE_FALLBACK_WIDTH = 390;

export function PhoneWorkbench({ ready, regionReady, progress, settings, dialogs, guide }: WorkbenchParts) {
  const waited = useWaited(!regionReady);
  const height = useBar(state => state.height);
  const reader = useReaderOpen();
  const settingsOpen = useDialogStore(state => state.settingsShown);
  // Keep the list reachable unless a whole sheet actually covers it.
  const covered = useSheetCover(state => state.whole);
  const pageRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const listTier = useListWidthTier(mainRef, { initialWidth: PHONE_FALLBACK_WIDTH });
  const readingFoot = usePhoneChromeAway(pageRef);
  usePhoneTouchPress(pageRef);
  useInboxPage("sheet");
  usePageFlag("data-page-reader-sheet", !regionReady && reader);

  // Heard on the document: the settings stand in this page without being drawn by it.
  useEffect(() => {
    const page = pageRef.current;
    if (!covered || !page) return;
    const keep = (event: KeyboardEvent) => keepFocusInside(event, page, readingFoot.reveal);
    page.ownerDocument.addEventListener("keydown", keep);
    return () => page.ownerDocument.removeEventListener("keydown", keep);
  }, [covered, readingFoot]);

  return <div ref={pageRef} data-page data-inbox="sheet" style={{ "--bar-h": `${height}px` } as React.CSSProperties}
    className="flex min-h-[calc(100dvh-1px)] flex-col surface-page pr-(--screen-right) pl-(--screen-left)">
    <Bar>
      <PhoneListHeader ready={ready} />
      <div className="px-(--list-line) has-[[data-workspace-notice]]:pb-2">
        {ready && <WorkspaceNotice />}
      </div>
    </Bar>
    {progress}
    <main ref={mainRef} id="main" className="@container flex min-h-0 w-full flex-1 flex-col px-(--list-line) pb-6">
      {regionReady ? <>
        <div inert={covered} className="contents"><PhoneFace widthTier={listTier} /></div>
        <ReadingFootContext value={readingFoot}><PreservedSurface shown={!settingsOpen}><PhoneReader /></PreservedSurface></ReadingFootContext>
      </> : waited ? <>
        <BarRoom />
        <RegionSkeleton shape="inboxList" className="flex min-h-0 flex-1 flex-col" />
        {reader && <PhoneSheetSkeleton />}
      </> : null}
    </main>
    {/* Left behind another tab in a wide window, the settings are kept without being seen. */}
    <div ref={settings} className={settingsOpen ? "contents" : "hidden"} />
    {dialogs}
    {ready ? <CoordinatorCard foldedAccessory={!settingsOpen && <ReopenPhoneTabs />} /> : waited && <PhoneCoordinatorSkeleton />}
    {guide}
  </div>;
}

const PhoneReader = memo(function PhoneReader() {
  const inline = usePhoneReaderInline();
  return <Reader mode="sheet" inline={inline} />;
});

/**
 * Bottom sheet placeholder sized by the same restingHeight rule as TaskSheet. Before the workspace is read the view holds
 * no height yet: the step's is read where the view will take it from.
 */
function PhoneSheetSkeleton() {
  const [{ share, whole = false }] = useState(() => currentEntry()?.sheet ?? newStand());
  const screen = useScreenHeight();
  const sheetHeight = restingHeight(share, whole, screen);
  return (
    <div
      data-whole={whole || undefined}
      className="fixed inset-x-0 bottom-0 z-(--layer-reader)"
      style={{ height: sheetHeight ?? undefined, maxHeight: "calc(100dvh - var(--bar-h))" }}
    >
      <div className={readerBox("sheet")}>
        <RegionSkeleton shape="sheetReader" className="flex min-h-0 flex-1 flex-col" />
      </div>
    </div>
  );
}

const PhoneListHeader = memo(function PhoneListHeader({ ready }: { ready: boolean }) {
  const [menu, setMenu] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const present = usePresenceActivity();
  return <ListHeader ready={ready} scope="auto" onProjectOpen={() => setMenu((was) => !was)} menuOpen={menu} menuTriggerRef={triggerRef}
    lead={<BarMenu open={menu} onOpenChange={setMenu} present={present} triggerRef={triggerRef} />}
    trailing={ready ? PHONE_INBOX_WAITING : PHONE_TRAILING_LOADING} />;
});

const PHONE_INBOX_WAITING = <InboxWaitingButton />;
const PHONE_TRAILING_LOADING = (
  <span aria-hidden="true" className={cn("animate-placeholder flex flex-none items-center justify-center", HEADER_CONTROL_SIZE)}>
    <SkeletonBar className="size-5 rounded-full" />
  </span>
);

/** Placeholder folded pill and capsule anchored to the phone foot before the first snapshot. */
const PhoneCoordinatorSkeleton = memo(function PhoneCoordinatorSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-inbox-coordinator-skeleton="phone"
      className={cn(
        "animate-placeholder pointer-events-none z-(--layer-coordinator-input)",
        COORDINATOR_VIEWPORT_FOOT,
        COORDINATOR_VIEWPORT_FADE,
      )}
    >
      <div className="absolute bottom-full mb-2 flex h-9 items-center">
        <div className={COORDINATOR_PILL_FRAME}>
          <SkeletonBar className="size-4 rounded-mark" />
          <SkeletonBar className="h-3 w-16" />
        </div>
      </div>
      <div className={COORDINATOR_CAPSULE_FRAME}>
        {/* The capsule's own 40px line, so it stands as tall as the one that takes its place, its words on their line. */}
        <div className="flex h-10 min-w-0 flex-1 items-center pl-4.5">
          <SkeletonBar className="h-3.5 w-36 max-w-full" />
        </div>
      </div>
    </div>
  );
});

const PhoneFace = memo(function PhoneFace({ widthTier }: { widthTier: ListWidthTier }) {
  const automations = useViewStore(state => state.automations);
  const analysis = useViewStore(state => state.analysis);
  const changes = useViewStore(state => state.changes);
  const alternate = automations ? <div className="-mx-(--list-line) flex min-h-67.5 flex-1 basis-0 flex-col">
    <BarRoom /><LazyAutomationsFace place={automations} />
  </div> : changes ? <div className="-mx-(--list-line) flex min-h-67.5 flex-1 basis-0 flex-col">
    <BarRoom /><LazyChangeHistoryFace place={changes} />
  </div> : analysis ? <div className="flex min-h-0 flex-1 flex-col">
    {/* The analysis view hangs out to the screen's edges itself; its words stand on its own pane line. */}
    <LazyAnalysisView place={analysis} mode="sheet" />
  </div> : null;
  const face = faceOf({ automations, analysis, changes });
  return <>
    <ListPane ready overlaid alternate={alternate} widthTier={widthTier} />
    {face !== "use" && <PhoneBesideSheet key={face} face={face} />}
  </>;
});

/** Whether the reader's sheet is open, including during a task lookup. */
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
    const selected = storedReaderTask(view);
    return awaitedTask(view) !== null || selected !== null && readerHasTask(client, data, selected);
  });
}
