import { memo, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { useWaited } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useQueryClient } from "@tanstack/react-query";
import { readerHasTask } from "@/data/queries";
import { subscribeReads } from "@/data/read-model";
import { WorkspaceContext } from "@/data/workspace-store";
import { LazyAnalysisView } from "@/features/analysis/lazy";
import { LazyAutomationsFace } from "@/features/automations/lazy";
import { usePresenceActivity } from "@/data/presence";
import { BarMenu } from "@/features/chrome/BarMenu";
import { Bar, BarRoom } from "@/features/chrome/Bar";
import { WorkspaceNotice } from "@/features/chrome/WorkspaceNotice";
import { CoordinatorCard } from "@/features/coordinator/CoordinatorCard";
import { formatBadgeCount } from "@/features/inbox/badge-count";
import { useInboxPage } from "@/features/inbox/inbox-page";
import { usePhoneReaderInline } from "@/features/inbox/PhoneDetails";
import { pickInboxTarget } from "@/features/inbox/state";
import { Reader, readerBox } from "@/features/reader/Reader";
import { ListHeader } from "@/features/inbox/ListHeader";
import { useListWidthTier, type ListWidthTier } from "@/features/inbox/HomeTaskList";
import { ListPane } from "@/features/inbox/ListPane";
import { useWaitingCount } from "@/features/tree/listed-tasks";
import { barVars, useBar, useBarAutoHide } from "@/state/bar";
import { urlValue } from "@/state/screen-settings";
import { awaitedTask, faceOf, isSearchShown, shownInReader, useViewStore } from "@/state/view-store";
import type { WorkbenchParts } from "./Workbench";

export function PhoneWorkbench({ ready, regionReady, progress, dialogs, guide }: WorkbenchParts) {
  const waited = useWaited(!regionReady);
  const hidden = useBar(state => state.hidden);
  const height = useBar(state => state.height);
  const reader = useReaderOpen();
  const whole = useViewStore(state => state.reader.whole);
  const search = useViewStore(isSearchShown);
  const covered = reader && !!whole;
  const mainRef = useRef<HTMLElement>(null);
  const listTier = useListWidthTier(mainRef);
  useBarAutoHide(search || covered);
  useEffect(() => () => useBar.getState().setHidden(false), []);
  useInboxPage("sheet");

  return <div data-page data-inbox="sheet" style={barVars(height, hidden)}
    className="flex min-h-[calc(100dvh-1px)] flex-col bg-bg pr-(--screen-right) pl-(--screen-left)">
    <Bar inert={covered}>
      <PhoneListHeader ready={ready} />
      <div className="px-3 has-[[data-workspace-notice]]:pb-2">
        {ready && <WorkspaceNotice />}
      </div>
    </Bar>
    {progress}
    <main ref={mainRef} id="main" className="@container flex min-h-0 w-full flex-1 flex-col px-3 pb-6">
      {regionReady ? <>
        <div inert={covered} className="contents"><PhoneFace widthTier={listTier} /></div>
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

const PhoneListHeader = memo(function PhoneListHeader({ ready }: { ready: boolean }) {
  const [menu, setMenu] = useState(false);
  const present = usePresenceActivity();
  return <ListHeader ready={ready} scope="auto" showSearch={false} onProjectOpen={() => setMenu(true)}
    lead={<BarMenu open={menu} onOpenChange={setMenu} present={present} />}
    trailing={PHONE_INBOX_WAITING} />;
});

const PhoneInboxWaitingButton = memo(function PhoneInboxWaitingButton() {
  const { t } = useTranslation(["ui", "chrome"]);
  const face = useViewStore(faceOf);
  const waiting = useWaitingCount();
  const badgeText = formatBadgeCount(waiting);
  const label = `${t("inbox.view.inbox")} · ${t("documentTitle.waiting", { ns: "chrome", count: waiting })}`;
  return (
    <button
      type="button"
      data-inbox-icon-button
      data-face="inbox"
      aria-pressed={face === "use"}
      aria-label={label}
      title={label}
      onClick={() => pickInboxTarget("inbox")}
      className="flex flex-none cursor-pointer items-center justify-center"
    >
      <span data-inbox-waiting-face className="relative flex items-center justify-center">
        <Icon name="empty" className="size-(--inbox-sp-4)" />
        {badgeText && (
          <span data-inbox-view-count aria-hidden="true" className="flex items-center justify-center tabular-nums">
            {badgeText}
          </span>
        )}
      </span>
    </button>
  );
});

const PHONE_INBOX_WAITING = <PhoneInboxWaitingButton />;

const PhoneFace = memo(function PhoneFace({ widthTier }: { widthTier: ListWidthTier }) {
  const automations = useViewStore(state => state.automations);
  const analysis = useViewStore(state => state.analysis);
  const alternate = automations ? <div className="-mx-3 flex min-h-67.5 flex-1 basis-0 flex-col">
    <BarRoom /><LazyAutomationsFace place={automations} />
  </div> : analysis ? <LazyAnalysisView place={analysis} mode="sheet" /> : null;
  return <ListPane ready overlaid alternate={alternate} widthTier={widthTier} />;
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
