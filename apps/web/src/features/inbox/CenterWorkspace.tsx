import { useShallow } from "zustand/react/shallow";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { historyCursor } from "@alpacawork/contract";
import { BackButton } from "@/components/ui/back-button";
import { Icon } from "@/components/ui/icon";
import { TabMarker } from "@/components/ui/tabs";
import { TaskId } from "@/components/ui/task-id";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { CheckCatalogLayer } from "@/features/checks/CheckCatalog";
import { useCheckCatalog } from "@/state/check-catalog";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { TaskReadingLine } from "@/features/reader/Reader";
import { useOwnElement } from "@/features/reader/reader-panel-place";
import { useViewStore } from "@/state/view-store";
import { useDeviceValue } from "@/lib/device-storage";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { useSideTaskData } from "./side-shared";
import { OpenItemTabs, OpenTaskTabBody, SHOWN_ITEM_TAB, useInboxTabEscape, usePresentedTab, useTabPresentation } from "./TaskTabs";
import { DeskColumn } from "./DeskColumn";
import { useDeskTabControls } from "./DeskTabControls";
import { InboxReader } from "./InboxReader";
import { InboxRightPanel } from "./RightPanel";
import { emptyTabs, shownAt, tabsAt, visibleSlots, columnOf, slots, type Entry } from "./desk-layout";
import { deskLayout } from "./desk-preferences";
import { activateDeskTab, closeDeskTab, DeskTabsContext, restoreDeskMaximize, toggleDeskMaximize, useDeskNavigation, useDeskTabs } from "./desk-tabs";
import { tabAddress, tabFromView, type InboxTab, type Slot } from "./tab-kinds";
import { useInboxStore } from "./state";
import { usePageFlag } from "./inbox-page";
import { inboxTip } from "./ui/tooltip";
import type { RightPlacement } from "./column-width";

const columnClass = "relative flex min-h-0 min-w-0 flex-1 flex-col";
export function useDeskShape(task: string | null) {
  const layout = useDeviceValue(deskLayout);
  const tabs = useDeskTabs((state) => task ? state.tasks[task] ?? emptyTabs : emptyTabs);
  const visible = useMemo(() => task ? visibleSlots(layout, tabs, true) : [], [task, layout, tabs]);
  return { layout, tabs, visible, center: visible.some((at) => columnOf(at) === "center"), right: visible.some((at) => columnOf(at) === "right") };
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

type TaskData = Pick<ReturnType<typeof useSideTaskData>, "task" | "detail" | "deliverables" | "deliverableEntities">;
const EMPTY_SOURCE: Record<string, boolean> = {};

export const InboxDesk = memo(function InboxDesk({
  placement, layout, tabs, visible, center, right,
}: { placement: RightPlacement } & ReturnType<typeof useDeskShape>) {
  const { task, detail, deliverables, deliverableEntities } = useSideTaskData();
  const data = useMemo(() => ({ task, detail, deliverables, deliverableEntities }), [task, detail, deliverables, deliverableEntities]);
  const readerOpen = useViewStore((state) => state.reader.open);
  const taskId = useViewStore((state) => state.reader.open ? state.selected : null);
  const pane = useViewStore((state) => state.reader.pane);
  const view = useViewStore((state) => state.view);
  const event = useViewStore((state) => state.event);
  const path = useViewStore((state) => state.filePath?.taskId === taskId ? state.filePath?.path : undefined);
  const catalogOpen = useCheckCatalog((state) => !!taskId && !!state.place);
  const rightVisible = placement === "pinned";
  const back = useDeskNavigation(true, rightVisible, taskId, pane, view, event, path);
  const history = useSurface("data-desk-history");
  const overview = useSurface("data-desk-overview");
  const [sourceByTab, setSourceByTab] = useState(EMPTY_SOURCE);
  const setSource = useCallback((id: string, next: boolean) => setSourceByTab((prev) => ({ ...prev, [id]: next })), []);
  const entries = useMemo(() => Object.fromEntries(slots.map((at) => [at, tabsAt(layout, tabs, at)])) as Record<Slot, Entry[]>, [layout, tabs]);
  const centerSlots = visible.filter((at) => columnOf(at) === "center");
  const rightSlots = visible.filter((at) => columnOf(at) === "right");
  const rightInMain = !center && right && !rightVisible;
  const mainSlots = rightInMain ? rightSlots : centerSlots;
  const mainColumn = rightInMain ? "right" : "center";
  const rightTabs = visible.filter((at) => columnOf(at) === "right").flatMap((at) => entries[at]);
  const controls = useDeskTabControls(taskId, visible.flatMap((at) => entries[at]), layout, tabs);
  const urlTab = tabFromView(taskId ?? undefined, pane, view, path);
  const urlEntry = tabs.open.find((entry) => entry.id === urlTab?.id);
  const urlSlot = urlEntry?.at;
  useInboxTabEscape(!!urlSlot && visible.includes(urlSlot) && shownAt(layout, tabs, urlSlot)?.id === urlEntry?.id, () => {
    if (urlEntry && urlSlot) back({ ...urlEntry, at: urlSlot });
  });
  useEscapeLayer(!!layout.maximized && !!taskId, ESCAPE_LAYER.coordinator - 2, (event) => {
    const target = event.target;
    if (target instanceof Element && (target.closest("[data-one-input-area], [data-search-input]")
      || target.matches("input, textarea, select, [contenteditable]"))) return false;
    restoreDeskMaximize();
    return true;
  });
  usePageFlag("data-page-inbox-tabbar", !!taskId);
  const historyHasNew = useHistoryArrival(taskId, history.shown);
  const paintSlot = (at: Slot, pin?: ReactNode) => {
    const active = shownAt(layout, tabs, at, entries[at]);
    if (!active) return null;
    if (!data.task) return active.ref.kind === "history"
      ? <div data-desk-slot={at} key={at} className={columnClass} ref={history.place} /> : null;
    return <DeskSlot
      key={at}
      at={at}
      layout={layout}
      data={data}
      pin={pin}
      historyHasNew={historyHasNew && layout.home.history === at}
      placeHistory={history.place}
      placeOverview={overview.place}
      onBack={back}
      tabBar={controls.tabBar}
      sourceByTab={sourceByTab}
      onShowSource={setSource}
    />;
  };

  return <DeskTabsContext.Provider value>
    {(!readerOpen || center || !rightVisible || !right) && <div data-inbox-col className={columnClass}>
      <div className="contents" inert={catalogOpen}>
        {mainSlots.length
          ? <DeskColumn column={mainColumn} slots={mainSlots} ratio={layout.split[mainColumn]} paint={paintSlot} />
          : <section data-inbox-center-pane data-empty={!readerOpen || undefined} className={columnClass}
              ref={!readerOpen || !taskId ? history.place : undefined} />}
      </div>
      {taskId && <CheckCatalogLayer />}
    </div>}
    {readerOpen && <InboxRightPanel placement={placement} desk={{
      visible: right && !rightInMain,
      resize: center,
      overviewHost: overview.element,
      overviewShown: overview.shown,
      overviewInRight: columnOf(layout.home.overview) === "right",
      showOverview: () => {
        const tab = rightTabs.find((entry) => entry.id === "overview");
        if (taskId && tab) activateDeskTab(taskId, tab);
      },
      render: (pin, expanded) => expanded && <div className={columnClass}>
        <div className="contents" inert={catalogOpen}>
          <DeskColumn column="right" slots={rightSlots} ratio={layout.split.right} paint={paintSlot} pin={pin} />
        </div>
        {!center && rightVisible && taskId && <CheckCatalogLayer />}
      </div>,
      strip: (open, expanded) => taskId && <DeskStrip task={taskId} entries={rightTabs} data={data} expanded={expanded} open={open} />,
    }} />}
    {controls.popup}
    <div hidden ref={history.parked} />
    <div hidden ref={overview.parked} />
    {history.element && createPortal(<InboxReader deskHistory showUrlViewer={!urlTab} shown={history.shown} />, history.element)}
  </DeskTabsContext.Provider>;
});

function useHistoryArrival(task: string | null, reading: boolean) {
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistory(root, task ?? "");
  const seen = useInboxStore((state) => task ? state.historySeen[task] : undefined);
  const current = history.data?.pages[0];
  const signature = current && `${current.events.length}:${current.events[0] ? historyCursor(current.events[0]) : ""}:${current.checklist ?? ""}`;
  useEffect(() => {
    if (task && signature !== undefined && (seen === undefined || reading)) useInboxStore.getState().markHistorySeen(task, signature);
  }, [task, seen, signature, reading]);
  return !reading && signature !== undefined && seen !== undefined && signature !== seen;
}

function useCompactDeskTabs(ref: RefObject<HTMLDivElement | null>, hasTabs: boolean) {
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!hasTabs || !bar) return;
    const fit = () => {
      const compact = bar.hasAttribute("data-desk-compact");
      const style = getComputedStyle(bar);
      const available = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const children = Array.from(bar.querySelectorAll<HTMLElement>(":scope > :is([data-desk-tab], [data-desk-tab-actions])"));
      let preferred = Math.max(0, children.length - 1) * parseFloat(style.columnGap);
      for (const tab of children) {
        const name = tab.querySelector<HTMLElement>("[data-inbox-tab-name]");
        let width = tab.getBoundingClientRect().width;
        // Count each name at its natural width, including the fixed names visually hidden in compact mode.
        if (name) {
          width += name.scrollWidth - name.clientWidth;
          if (compact && tab.hasAttribute("data-desk-fixed")) {
            width += name.clientWidth + parseFloat(getComputedStyle(name.parentElement!).columnGap);
          }
        }
        const limit = parseFloat(getComputedStyle(tab).maxWidth);
        preferred += Number.isFinite(limit) ? Math.min(width, limit) : width;
      }
      bar.toggleAttribute("data-desk-compact", preferred > available + 1);
    };
    fit();
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : undefined;
    resize?.observe(bar);
    const content = new MutationObserver(fit);
    content.observe(bar, { subtree: true, childList: true, characterData: true });
    document.fonts?.addEventListener("loadingdone", fit);
    return () => {
      resize?.disconnect();
      content.disconnect();
      document.fonts?.removeEventListener("loadingdone", fit);
    };
  }, [ref, hasTabs]);
}

const DeskSlot = memo(function DeskSlot({
  at, layout, data, pin, historyHasNew, placeHistory, placeOverview, onBack, tabBar, sourceByTab, onShowSource,
}: {
  at: Slot; layout: ReturnType<typeof deskLayout.get>; data: TaskData; pin?: ReactNode;
  historyHasNew: boolean;
  placeHistory: (slot: HTMLElement | null) => void;
  placeOverview: (slot: HTMLElement | null) => void;
  onBack: (entry: Entry) => void;
  tabBar: ReturnType<typeof useDeskTabControls>["tabBar"];
  sourceByTab: Record<string, boolean>;
  onShowSource: (id: string, next: boolean) => void;
}) {
  const { t } = useTranslation(["ui", "reader"]);
  const { task, detail, deliverables, deliverableEntities } = data;
  const taskId = task?.id;
  const entries = useDeskTabs(useShallow((state) => tabsAt(layout, taskId ? state.tasks[taskId] ?? emptyTabs : emptyTabs, at)));
  const active = useDeskTabs((state) => shownAt(layout, taskId ? state.tasks[taskId] ?? emptyTabs : emptyTabs, at, entries));
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistory(root, task?.id ?? "");
  const checklist = useChecklistRead(task?.id ?? "", history.data?.pages[0]?.checklist).data?.checklist;
  const bar = useRef<HTMLDivElement>(null);
  useCompactDeskTabs(bar, !!task && !!active);
  if (!task || !active) return null;
  const item = active.ref.kind !== "history" && active.ref.kind !== "overview";
  const question = task.question || detail?.questions.find((q) => q.state === "open")?.title;
  const label = t(columnOf(at) === "right" ? "inbox.tabs.rightLabel" : "inbox.tabs.label");
  const maximized = layout.maximized === at;
  const maxLabel = t(maximized ? "inbox.tabs.restore" : "inbox.tabs.maximize");
  return <section data-desk-slot={at} data-inbox-center-pane className={`${columnClass} overflow-hidden`} aria-label={label}>
    <div ref={bar} data-inbox-tabbar role="tablist" aria-label={label} className="relative flex flex-none select-none" {...tabBar}>
      <TabMarker key={task.id} current={SHOWN_ITEM_TAB} />
      <OpenItemTabs
        task={task.id} checklist={checklist} deliverables={deliverables} deliverableEntities={deliverableEntities}
        entries={entries} selected={active.id} historyHasNew={historyHasNew}
        activate={(entry) => activateDeskTab(task.id, entry)} close={(entry) => closeDeskTab(task.id, entry)}
      />
      <div data-desk-tab-actions className="ms-auto flex flex-none items-center gap-(--inbox-sp-1)">
        <button
          type="button"
          data-inbox-icon-button
          data-desk-maximize
          aria-label={maxLabel}
          aria-pressed={maximized}
          onClick={() => toggleDeskMaximize(at)}
          className="grid flex-none cursor-pointer place-items-center"
          {...inboxTip(maxLabel)}
        >
          <Icon name={maximized ? "minimize" : "maximize"} className="size-(--inbox-sp-4)" />
        </button>
        {pin}
      </div>
    </div>
    {item && <div data-inbox-context-strip className="relative flex flex-none items-center gap-(--inbox-sp-2)">
      <BackButton data-reader-back="" label={t("reader:readerHeader.back")} onClick={() => onBack(active)}
        className="-ms-1.5 h-(--inbox-ctrl-sm-h) min-h-(--inbox-ctrl-sm-h) text-xs" />
      <TaskId id={task.id} className="flex-none font-medium tabular-nums text-muted" />
      <span aria-hidden className="text-soft">·</span>
      {question ? <span className="flex min-w-0 flex-1 gap-(--inbox-sp-1)">
        <span className="flex-none font-medium text-turn">{t("inbox.tabs.waitingQuestion")}</span>
        <span className="truncate text-ink">{question}</span>
      </span> : <span className="min-w-0 flex-1 truncate text-muted">{task.title}</span>}
      <TaskReadingLine key={task.id} taskId={task.id} pane={tabAddress(task.id, active.ref).pane} />
    </div>}
    <div data-desk-body className={columnClass}>
      {active.ref.kind === "history" && <div className={columnClass} ref={placeHistory} />}
      {active.ref.kind === "overview" && <div className={columnClass} ref={placeOverview} />}
      {item && <OpenTaskTabBody task={task} detail={detail} deliverables={deliverables}
        activeTab={{ ...active.ref, id: active.id, lastUsed: active.lastUsed } as InboxTab}
        sourceByTab={sourceByTab} onShowSource={onShowSource} />}
    </div>
  </section>;
});

function DeskStrip({ task, entries, data, open, expanded }: {
  task: string; entries: Entry[]; data: TaskData; expanded: boolean;
  open: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistory(root, task);
  const checklist = useChecklistRead(task, history.data?.pages[0]?.checklist).data?.checklist;
  const describe = useTabPresentation(task, checklist, data.deliverables, data.deliverableEntities);
  return entries.map((entry) => <DeskStripTab key={entry.id} task={task} entry={entry} describe={describe} open={open} expanded={expanded} />);
}

function DeskStripTab({ task, entry, describe, open, expanded }: {
  task: string; entry: Entry; describe: ReturnType<typeof useTabPresentation>; expanded: boolean;
  open: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const { name, icon, tip } = usePresentedTab(entry.ref, describe);
  return <button type="button" data-inbox-icon-button data-inbox-right-icon-button data-desk-strip-tab={entry.id}
    aria-label={name} aria-controls="inbox-right-panel" aria-expanded={expanded} tabIndex={expanded ? -1 : undefined}
    {...inboxTip(tip, "left")} onClick={(event) => { activateDeskTab(task, entry); open(event); }}>
    <Icon name={icon} data-inbox-right-strip-icon />
  </button>;
}
