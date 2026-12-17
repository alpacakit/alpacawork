import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { historyCursor } from "@alpacawork/contract";
import { BackButton } from "@/components/ui/back-button";
import { Icon, type IconName } from "@/components/ui/icon";
import { TabMarker } from "@/components/ui/tabs";
import { TaskId } from "@/components/ui/task-id";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { CheckCatalogLayer } from "@/features/checks/CheckCatalog";
import { useCheckCatalog } from "@/state/check-catalog";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { useOwnElement } from "@/features/reader/reader-panel-place";
import { useViewStore } from "@/state/view-store";
import { useDeviceValue } from "@/lib/device-storage";
import { useSideTaskData } from "./side-shared";
import { OpenItemTabs, OpenTaskTabBody, SHOWN_ITEM_TAB, useInboxTabEscape } from "./TaskTabs";
import { useDeskTabControls } from "./DeskTabControls";
import { InboxReader } from "./InboxReader";
import { InboxRightPanel } from "./RightPanel";
import { emptyTabs, shownAt, tabsAt, visibleSlots, columnOf, type DeskLayout, type Entry, type TaskTabs } from "./desk-layout";
import { deskLayout } from "./desk-preferences";
import { activateDeskTab, closeDeskTab, useDeskNavigation, useDeskTabs } from "./desk-tabs";
import { tabFromView, type InboxTab, type Slot } from "./tab-kinds";
import { useInboxStore } from "./state";
import { usePageFlag } from "./inbox-page";
import { inboxTip } from "./ui/tooltip";
import type { RightPlacement } from "./column-width";

const columnClass = "relative flex min-h-0 min-w-0 flex-1 flex-col";
const tabIcons = {
  history: "history", overview: "info", file: "file", deliverable: "file",
  automation: "reload", checklist: "check", page: "activity", files: "folder",
} as const satisfies Record<Entry["ref"]["kind"], IconName>;

export function useDeskShape(task: string | null) {
  const layout = useDeviceValue(deskLayout);
  const tabs = useDeskTabs((state) => task ? state.tasks[task] ?? emptyTabs : emptyTabs);
  const visible = useMemo(() => task ? visibleSlots(layout, tabs, true) : [], [task, layout, tabs]);
  return { layout, tabs, center: visible.some((at) => columnOf(at) === "center"), right: visible.some((at) => columnOf(at) === "right") };
}

/** Keep each shared surface mounted while its live element is placed under the selected tab. */
function useSurface(mark: string) {
  const element = useOwnElement(true, mark);
  const parked = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  const positions = useRef<{ node: HTMLElement; top: number; left: number }[]>([]);
  const place = useCallback((slot: HTMLElement | null) => {
    const host = slot ?? parked.current;
    if (!element || !host || element.parentElement === host) return;
    if (element.parentElement && element.parentElement !== parked.current) {
      positions.current = [...element.querySelectorAll<HTMLElement>("[data-reader-content], [data-widget-right]")]
        .map((node) => ({ node, top: node.scrollTop, left: node.scrollLeft }));
    }
    const destination = host as HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void };
    if (element.isConnected && destination.moveBefore) destination.moveBefore(element, null);
    else host.append(element);
    if (slot) for (const { node, top, left } of positions.current) {
      node.scrollTop = top;
      node.scrollLeft = left;
    }
    setShown(!!slot);
  }, [element]);
  return { element, parked, place, shown };
}

type TaskData = ReturnType<typeof useSideTaskData>;
const EMPTY_SOURCE: Record<string, boolean> = {};

export const InboxDesk = memo(function InboxDesk({
  placement, layout, tabs, center, right,
}: { placement: RightPlacement } & ReturnType<typeof useDeskShape>) {
  const data = useSideTaskData();
  const readerOpen = useViewStore((state) => state.reader.open);
  const taskId = useViewStore((state) => state.reader.open ? state.selected : null);
  const pane = useViewStore((state) => state.reader.pane);
  const view = useViewStore((state) => state.view);
  const event = useViewStore((state) => state.event);
  const catalogOpen = useCheckCatalog((state) => !!taskId && state.place?.task === taskId);
  const rightVisible = placement === "pinned";
  const back = useDeskNavigation(true, rightVisible, taskId, pane, view, event);
  const history = useSurface("data-desk-history");
  const overview = useSurface("data-desk-overview");
  const [sourceByPath, setSourceByPath] = useState(EMPTY_SOURCE);
  const setSource = useCallback((path: string, next: boolean) => setSourceByPath((prev) => ({ ...prev, [path]: next })), []);
  const visible = useMemo(() => visibleSlots(layout, tabs, true), [layout, tabs]);
  const centerSlots = visible.filter((at) => columnOf(at) === "center");
  const rightSlots = visible.filter((at) => columnOf(at) === "right");
  const rightTabs = rightSlots.flatMap((at) => tabsAt(layout, tabs, at));
  const controls = useDeskTabControls(taskId, [...centerSlots.flatMap((at) => tabsAt(layout, tabs, at)), ...rightTabs], center, right);
  const focused = typeof document === "undefined" ? null : document.activeElement?.closest<HTMLElement>("[data-desk-slot]")?.dataset.deskSlot as Slot | undefined;
  const urlTab = tabFromView(taskId ?? undefined, pane, view);
  const urlEntry = tabs.open.find((entry) => entry.id === urlTab?.id);
  const escapeAt = focused || urlEntry?.at;
  const escapeEntry = escapeAt ? shownAt(layout, tabs, escapeAt) : undefined;
  useInboxTabEscape(!!escapeEntry && escapeEntry.ref.kind !== "history" && escapeEntry.ref.kind !== "overview", () => {
    if (escapeEntry) back(escapeEntry);
  });
  usePageFlag("data-page-inbox-tabbar", !!taskId);
  const historyHasNew = useHistoryArrival(taskId, layout, tabs, rightVisible);
  const paintSlot = (at: Slot, pin?: ReactNode) => {
    const active = shownAt(layout, tabs, at);
    if (!active || !data.task) return null;
    return <DeskSlot
      key={at}
      at={at}
      active={active}
      entries={tabsAt(layout, tabs, at)}
      data={data}
      pin={pin}
      historyHasNew={historyHasNew}
      placeHistory={history.place}
      placeOverview={overview.place}
      onBack={back}
      tabBar={controls.tabBar}
      sourceByPath={sourceByPath}
      onShowSource={setSource}
    />;
  };

  return <>
    {(!readerOpen || center || !rightVisible || !right) && <div data-inbox-col className={columnClass}>
      <div className="contents" inert={catalogOpen}>
        {data.task && centerSlots.length
          ? centerSlots.map((at) => paintSlot(at))
          : <section data-inbox-center-pane data-empty={!readerOpen || undefined} className={columnClass}
              ref={!readerOpen || !taskId ? history.place : undefined} />}
      </div>
      {taskId && <CheckCatalogLayer task={taskId} />}
    </div>}
    {readerOpen && <InboxRightPanel placement={placement} desk={{
      visible: right,
      overviewHost: overview.element,
      overviewShown: overview.shown,
      overviewInRight: columnOf(layout.home.overview) === "right",
      showOverview: () => {
        const tab = rightTabs.find((entry) => entry.id === "overview");
        if (taskId && tab) activateDeskTab(taskId, tab);
      },
      render: (pin, expanded) => expanded && <div className={columnClass}>
        <div className="contents" inert={catalogOpen}>
          {rightSlots.map((at, index) => paintSlot(at, index === 0 ? pin : undefined))}
        </div>
        {!center && rightVisible && taskId && <CheckCatalogLayer task={taskId} />}
      </div>,
      strip: (open, expanded) => taskId && <DeskStrip task={taskId} entries={rightTabs} data={data} expanded={expanded} open={open} />,
    }} />}
    {controls.feedback}
    {controls.popup}
    <div hidden ref={history.parked} />
    <div hidden ref={overview.parked} />
    {history.element && createPortal(<InboxReader deskHistory showUrlViewer={!urlTab} shown={history.shown} />, history.element)}
  </>;
});

function useHistoryArrival(task: string | null, layout: DeskLayout, tabs: TaskTabs, rightVisible: boolean) {
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistory(root, task ?? "");
  const seen = useInboxStore((state) => task ? state.historySeen[task] : undefined);
  const current = history.data?.pages[0];
  const signature = current && `${current.events.length}:${current.events[0] ? historyCursor(current.events[0]) : ""}:${current.checklist ?? ""}`;
  const at = layout.home.history;
  const reading = (rightVisible || columnOf(at) === "center") && shownAt(layout, tabs, at)?.id === "history";
  useEffect(() => {
    if (task && signature !== undefined && (seen === undefined || reading)) useInboxStore.getState().markHistorySeen(task, signature);
  }, [task, seen, signature, reading]);
  return !reading && signature !== undefined && seen !== undefined && signature !== seen;
}

const DeskSlot = memo(function DeskSlot({
  at, active, entries, data, pin, historyHasNew, placeHistory, placeOverview, onBack, tabBar, sourceByPath, onShowSource,
}: {
  at: Slot; active: Entry; entries: Entry[]; data: TaskData; pin?: ReactNode;
  historyHasNew: boolean;
  placeHistory: (slot: HTMLElement | null) => void;
  placeOverview: (slot: HTMLElement | null) => void;
  onBack: (entry: Entry) => void;
  tabBar: ReturnType<typeof useDeskTabControls>["tabBar"];
  sourceByPath: Record<string, boolean>;
  onShowSource: (path: string, next: boolean) => void;
}) {
  const { t } = useTranslation(["ui", "reader"]);
  const { task, detail, deliverables, deliverableEntities } = data;
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistory(root, task?.id ?? "");
  const checklist = useChecklistRead(task?.id ?? "", history.data?.pages[0]?.checklist).data?.checklist;
  if (!task) return null;
  const item = active.ref.kind !== "history" && active.ref.kind !== "overview";
  const question = task.question || detail?.questions.find((q) => q.state === "open")?.title;
  return <section data-desk-slot={at} data-inbox-center-pane className={`${columnClass} overflow-hidden`} aria-label={t("inbox.tabs.label")}>
    <div data-inbox-tabbar role="tablist" aria-label={t("inbox.tabs.label")} className="relative flex flex-none select-none" {...tabBar}>
      <TabMarker key={task.id} current={SHOWN_ITEM_TAB} />
      <OpenItemTabs
        task={task} tabs={[]} checklist={checklist} deliverables={deliverables} deliverableEntities={deliverableEntities} activeTab={null}
        desktop={{ entries, selected: active.id, historyHasNew,
          activate: (entry) => activateDeskTab(task.id, entry), close: (entry) => closeDeskTab(task.id, entry) }}
      />
      {pin && <div className="ms-auto flex-none">{pin}</div>}
    </div>
    {item && <div data-inbox-context-strip className="flex flex-none items-center gap-(--inbox-sp-2)">
      <BackButton data-inbox-back="" label={t("reader:readerHeader.back")} onClick={() => onBack(active)}
        className="-ms-1.5 h-(--inbox-ctrl-sm-h) min-h-(--inbox-ctrl-sm-h) text-xs" />
      <TaskId data-reader-task-id id={task.id} className="flex-none font-medium tabular-nums text-muted" />
      <span aria-hidden className="text-soft">·</span>
      {question ? <span className="flex min-w-0 flex-1 gap-(--inbox-sp-1)">
        <span className="flex-none font-medium text-turn">{t("inbox.tabs.waitingQuestion")}</span>
        <span className="truncate text-ink">{question}</span>
      </span> : <span className="min-w-0 flex-1 truncate text-muted">{task.title}</span>}
    </div>}
    <div data-desk-body className={columnClass}>
      {active.ref.kind === "history" && <div className={columnClass} ref={placeHistory} />}
      {active.ref.kind === "overview" && <div className={columnClass} ref={placeOverview} />}
      {item && <OpenTaskTabBody task={task} detail={detail} deliverables={deliverables}
        activeTab={{ ...active.ref, id: active.id, lastUsed: active.lastUsed } as InboxTab}
        sourceByPath={sourceByPath} onShowSource={onShowSource} />}
    </div>
  </section>;
});

function DeskStrip({ task, entries, data, open, expanded }: {
  task: string; entries: Entry[]; data: TaskData; expanded: boolean;
  open: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const { t } = useTranslation(["ui", "reader"]);
  return entries.map((entry) => {
    const ref = entry.ref;
    const label = ref.kind === "overview" ? t("inbox.side")
      : ref.kind === "history" ? t("inbox.tabs.history")
      : ref.kind === "file" ? ref.path
      : ref.kind === "deliverable" ? data.deliverableEntities.find((item) => item.id === ref.deliverableId)?.name ?? ref.deliverableId
      : ref.kind === "page" ? t(ref.page === "stats" ? "inbox.page.stats" : "inbox.page.context")
      : ref.kind === "automation" ? ref.automationId
      : ref.kind === "checklist" ? t("inbox.tabs.checklistTab")
      : t("reader:entries.files");
    return <button key={entry.id} type="button" data-inbox-icon-button data-inbox-right-icon-button data-desk-strip-tab={entry.id}
      aria-label={label} aria-controls="inbox-right-panel" aria-expanded={expanded} tabIndex={expanded ? -1 : undefined}
      {...inboxTip(label, "left")} onClick={(event) => { activateDeskTab(task, entry); open(event); }}>
      <Icon name={tabIcons[ref.kind]} data-inbox-right-strip-icon />
    </button>;
  });
}
