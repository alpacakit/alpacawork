import type { HistoryEntry, HistoryRestoreInput } from "@alpacawork/contract";
import { useComposedRefs } from "radix-ui/internal";
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { GearButton } from "@/components/ui/gear-button";
import { HeadLined } from "@/components/ui/head-line";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { BesideScopeSwitch } from "@/features/inbox/BesideScopeSwitch";
import { DeskTabsContext, useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { openAsTab, openChanges } from "@/features/inbox/state";
import { usePlacesReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { textClip, writeClip } from "@/lib/clipboard";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { screenLink } from "@/state/screen-settings";
import { useViewStore } from "@/state/view-store";
import { ChangeSteps } from "./ChangeSteps";
import { useChangesRead, useTaskOfChanges, type TaskOfChanges } from "./changes-read";
import { OpenedChange } from "./OpenedChange";
import { changeHistoryPlace, openedChangeAddress, type OpenedChangePlace } from "./place";
import { RestoreDrawer } from "./RestoreDrawer";
import { CHANGES_TAB, groupTabPlace } from "./tab-places";
import { DETAIL_WIDTH } from "./widths";

type Props = {
  place: OpenedChangePlace;
  /** Goes on to another change in the same tab. `over`: no step to go back over. */
  onGo: (seq: number, over: boolean) => void;
};

/** One change, read in a tab beside the list it was opened from. */
export function OpenedChangeTab({ task, ...props }: Props & { task: string }) {
  return <div data-app-content="change" className="flex min-h-0 flex-1 flex-col">
    {props.place.ofTask ? <ChangeOfTask task={task} {...props} /> : <Change {...props} />}
  </div>;
}

function ChangeOfTask({ task, ...props }: Props & { task: string }) {
  const { group } = props.place.changes, content = group === undefined ? CHANGES_TAB : groupTabPlace(group);
  return <Change {...props} task={useTaskOfChanges(task, content)} choice={<BesideScopeSwitch task={task} content={content} />} />;
}

function Change({ place: { seq, changes }, onGo, task, choice }: Props & { task?: TaskOfChanges; /** The control that chooses whose changes the list shows. */ choice?: ReactNode }) {
  const { t } = useTranslation(["changes", "reader"]);
  const { listQuery: { asked, entries, isPending }, lines } = useChangesRead(changes, task, seq);
  const [restore, setRestore] = useState<{ request: HistoryRestoreInput; anchor: HistoryEntry } | null>(null);
  const requestRestore = useCallback((request: HistoryRestoreInput, anchor: HistoryEntry) => setRestore({ request, anchor }), []);
  const content = useRef<HTMLDivElement>(null), places = usePlacesReading();
  // Each change is read from its top, or come to again as it was left.
  const shown = useRef(seq);
  useLayoutEffect(() => {
    if (shown.current !== seq && content.current) content.current.scrollTop = 0;
    shown.current = seq;
  }, [seq]);
  const scrollOf = useMemo(() => { const at = places(String(seq)); return { initial: at.read(), note: at.note }; }, [places, seq]);
  const scroller = useComposedRefs<HTMLDivElement>(content, useViewerScroll(scrollOf), measureScrollGutter);
  // Over the change history itself the list is there already, behind the change where the two share a pane.
  const over = useViewStore((state) => state.changes !== null);
  const beside = useVisibleTaskTab(useContext(DeskTabsContext), (ref) => ref.kind === "change-history" || undefined).value;
  const { group, kind } = changes;
  /** The address of the change alone, without what stands around it here. */
  const copyLink = () => void writeClip(textClip(new URL(screenLink({ face: "changes", beside: openedChangeAddress({ seq, changes: { group } }) }), location.origin).href));
  return <HeadLined column={DETAIL_WIDTH.column} marks={<>
    <ChangeSteps lines={lines} seq={seq} onStep={(to) => onGo(to, true)} />
    <Button type="button" variant="quiet" size="icon" data-change-copy-link aria-label={t("reader:files.copyLink")} title={t("reader:files.copyLink")} onClick={copyLink}>
      <Icon name="copy" className="size-4" />
    </Button>
    {!over && !beside && <GearButton data-change-open-screen label={t("openScreen")} onClick={() => openChanges(changeHistoryPlace({ group, kind }))} />}
  </>}>
    <div ref={scroller} data-change-opened-scroll data-sheet-scroll className="min-h-0 flex-1 overflow-y-auto pb-8 scroll-gutter [--detail-cover:var(--coordinator-dock)]">
      <div className="@container/changes pt-2">
        {isPending ? <RegionSkeleton shape="rows" />
          : <OpenedChange seq={seq} lines={lines} entries={entries} group={asked.group} onOpen={(to, over = false) => onGo(to, over)}
            onRequestRestore={requestRestore} inTask={asked.taskTree} taskChoice={choice} onOpenView={openAsTab} shownTarget={asked.target} />}
      </div>
    </div>
    <RestoreDrawer request={restore?.request ?? null} anchorEntry={restore?.anchor ?? null} onClose={() => setRestore(null)} onOpenView={openAsTab} />
  </HeadLined>;
}
