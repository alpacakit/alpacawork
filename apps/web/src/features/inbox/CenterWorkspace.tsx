import { useShallow } from "zustand/react/shallow";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { historyCursor } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { TabMarker } from "@/components/ui/tabs";
import { TaskId } from "@/components/ui/task-id";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import type { ContextTask } from "@/features/reader/TaskAbout";
import type { FilesTask } from "@/features/reader/files/FilesTab";
import { TaskReadingLine } from "@/features/reader/Reader";
import { useOwnElement } from "@/features/reader/reader-panel-place";
import { useViewStore } from "@/state/view-store";
import { useDeviceValue } from "@/lib/device-storage";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { useOpenTaskCore } from "./side-shared";
import { OpenItemTabs, OpenTaskTabBody, SHOWN_ITEM_TAB, useInboxTabEscape, usePresentedTab, useTabPresentation } from "./TaskTabs";
import { DeskColumn } from "./DeskColumn";
import { useDeskTabControls } from "./DeskTabControls";
import { InboxReader } from "./InboxReader";
import { InboxRightPanel } from "./RightPanel";
import { emptyTabs, shownAt, tabsAt, visibleSlots, columnOf, slots, type Entry } from "./desk-layout";
import { deskLayout } from "./desk-preferences";
import { activateDeskTab, closeDeskTab, DeskTabsContext, restoreDeskMaximize, toggleDeskMaximize, useDeskTabs } from "./desk-tabs";
import { tabAddress, tabFromView, type Slot } from "./tab-kinds";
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

const surfaceScroller = "[data-reader-content], [data-widget-right]";

/** Keep each shared surface mounted while its live element is placed under the selected tab. */
function useSurface(mark: string) {
  const element = useOwnElement(true, mark);
  const parked = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  const positions = useRef(new WeakMap<HTMLElement, ScrollToOptions>());
  const pending = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!element) return;
    const onScroll = (event: Event) => {
      const node = event.target;
      if (!(node instanceof HTMLElement) || !node.matches(surfaceScroller)
        || element.parentElement === parked.current || pending.current !== null) return;
      positions.current.set(node, { top: node.scrollTop, left: node.scrollLeft, behavior: "instant" });
    };
    element.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      element.removeEventListener("scroll", onScroll, true);
      if (pending.current !== null) cancelAnimationFrame(pending.current);
      pending.current = null;
    };
  }, [element]);
  const place = useCallback((slot: HTMLElement | null) => {
    const host = slot ?? parked.current;
    if (!element || !host || element.parentElement === host) return;
    if (pending.current !== null) cancelAnimationFrame(pending.current);
    pending.current = null;
    const destination = host as HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void };
    if (element.isConnected && destination.moveBefore) destination.moveBefore(element, null);
    else host.append(element);
    if (slot) pending.current = requestAnimationFrame(() => {
      for (const node of element.querySelectorAll<HTMLElement>(surfaceScroller)) {
        const saved = positions.current.get(node);
        if (saved) node.scrollTo(saved);
      }
      pending.current = null;
    });
    setShown(!!slot);
  }, [element]);
  return { element, parked, place, shown };
}

type TabNames = Pick<ReturnType<typeof useOpenTaskCore>, "deliverables" | "deliverableEntities">;
type TaskDetail = ReturnType<typeof useOpenTaskCore>["detail"];
const EMPTY_SOURCE: Record<string, boolean> = {};

export const InboxDesk = memo(function InboxDesk({
  placement, layout, tabs, visible, center, right,
}: { placement: RightPlacement } & ReturnType<typeof useDeskShape>) {
  const { task, detail, deliverables, deliverableEntities } = useOpenTaskCore();
  const names = useMemo(() => ({ deliverables, deliverableEntities }), [deliverables, deliverableEntities]);
  const readerOpen = useViewStore((state) => state.reader.open);
  const taskId = useViewStore((state) => state.reader.open ? state.selected : null);
  const pane = useViewStore((state) => state.reader.pane);
  const view = useViewStore((state) => state.view);
  const path = useViewStore((state) => state.filePath?.taskId === taskId ? state.filePath?.path : undefined);
  const rightVisible = placement === "pinned";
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
    if (taskId && urlEntry) closeDeskTab(taskId, urlEntry);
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
    if (!task) return active.ref.kind === "history"
      ? <div data-desk-slot={at} key={at} className={columnClass} ref={history.place} /> : null;
    return <DeskSlot
      key={at}
      at={at}
      entries={entries[at]}
      active={active}
      maximized={layout.maximized === at}
      task={task.id}
      project={task.projectId}
      title={task.title}
      question={task.question || detail?.questions.find((q) => q.state === "open")?.title}
      detail={active.ref.kind === "files" || active.ref.kind === "context" ? detail : undefined}
      names={names}
      pin={pin}
      historyHasNew={historyHasNew && layout.home.history === at}
      placeHistory={history.place}
      placeOverview={overview.place}
      tabBar={controls.tabBar}
      showSource={!!sourceByTab[active.id]}
      onShowSource={setSource}
    />;
  };

  return <DeskTabsContext.Provider value>
    {(!readerOpen || center || !rightVisible || !right) && <div data-inbox-col className={columnClass}>
      {mainSlots.length
        ? <DeskColumn column={mainColumn} slots={mainSlots} ratio={layout.split[mainColumn]} paint={paintSlot} />
        : <section data-inbox-center-pane data-empty={!readerOpen || undefined} className={columnClass}
            ref={!readerOpen || !taskId ? history.place : undefined} />}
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
        <DeskColumn column="right" slots={rightSlots} ratio={layout.split.right} paint={paintSlot} pin={pin} />
      </div>,
      strip: (open, expanded) => taskId && <DeskStrip task={taskId} entries={rightTabs} names={names} expanded={expanded} open={open} />,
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

function useCompactDeskTabs(ref: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    const sizedPart = ":is([data-desk-tab], [data-desk-tab-actions])";
    let available = 0;
    const fit = () => {
      if (!available) return;
      const compact = bar.hasAttribute("data-desk-compact");
      const gap = parseFloat(getComputedStyle(bar).columnGap) || 0;
      const children = Array.from(bar.querySelectorAll<HTMLElement>(`:scope > ${sizedPart}`));
      let preferred = Math.max(0, children.length - 1) * gap;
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
    const resize = new ResizeObserver(([box]) => {
      available = box?.contentRect.width ?? 0;
      fit();
    });
    resize.observe(bar);
    // Fit DOM changes before the next animation frame can measure the landing or place the marker.
    // The resize observer supplies the row width, including when the row first appears.
    const content = new MutationObserver((changes) => {
      const sizingChanged = changes.some(({ target, addedNodes, removedNodes }) => {
        if (target === bar) {
          // The drag placeholder and selection marker take no space in the row.
          return [...addedNodes, ...removedNodes].some(node => node instanceof Element && node.matches(sizedPart));
        }
        return (target instanceof Element ? target : target.parentElement)?.closest(sizedPart) != null;
      });
      if (sizingChanged) fit();
    });
    content.observe(bar, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-selected"] });
    document.fonts?.addEventListener("loadingdone", fit);
    return () => {
      resize.disconnect();
      content.disconnect();
      document.fonts?.removeEventListener("loadingdone", fit);
    };
  }, [ref]);
}

const DeskSlot = memo(function DeskSlot({
  at, entries, active, maximized, task, project, title, question, detail, names,
  pin, historyHasNew, placeHistory, placeOverview, tabBar, showSource, onShowSource,
}: {
  at: Slot; entries: Entry[]; active: Entry; maximized: boolean; pin?: ReactNode;
  task: string; project: string;
  title: string; question?: string; detail: TaskDetail; names: TabNames;
  historyHasNew: boolean;
  placeHistory: (slot: HTMLElement | null) => void;
  placeOverview: (slot: HTMLElement | null) => void;
  tabBar: ReturnType<typeof useDeskTabControls>["tabBar"];
  showSource: boolean;
  onShowSource: (id: string, next: boolean) => void;
}) {
  const { t } = useTranslation("ui");
  const stableEntries = useShallow((next: Entry[]) => next)(entries);
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistory(root, task);
  const checklist = useChecklistRead(task, history.data?.pages[0]?.checklist).data?.checklist;
  const activate = useCallback((entry: Entry) => activateDeskTab(task, entry), [task]);
  const close = useCallback((entry: Entry) => closeDeskTab(task, entry), [task]);
  const setSource = useCallback((next: boolean) => onShowSource(active.id, next), [active.id, onShowSource]);
  const bar = useRef<HTMLDivElement>(null);
  useCompactDeskTabs(bar);
  const tab = active.ref;
  const files = useShallow((data?: TaskDetail): FilesTask | undefined => data && ({
    id: data.id, title: data.title, files: data.files, deliverableCount: data.deliverableCount,
  }))(tab.kind === "files" ? detail : undefined);
  const context = useShallow((data?: TaskDetail): ContextTask | undefined => data && ({
    id: data.id, title: data.title, files: data.files, values: data.values,
    createdAt: data.createdAt, updatedAt: data.updatedAt, kind: data.kind,
  }))(tab.kind === "context" ? detail : undefined);
  const item = tab.kind !== "history" && tab.kind !== "overview";
  const label = t(columnOf(at) === "right" ? "inbox.tabs.rightLabel" : "inbox.tabs.label");
  const maxLabel = t(maximized ? "inbox.tabs.restore" : "inbox.tabs.maximize");
  return <section data-desk-slot={at} data-inbox-center-pane className={`${columnClass} overflow-hidden`} aria-label={label}>
    <div ref={bar} data-inbox-tabbar role="tablist" aria-label={label} className="relative flex flex-none select-none" {...tabBar}>
      <TabMarker scope={task} current={SHOWN_ITEM_TAB} />
      <OpenItemTabs
        task={task} checklist={checklist} {...names}
        entries={stableEntries} selected={active.id} historyHasNew={historyHasNew}
        activate={activate} close={close}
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
      <TaskId id={task} className="flex-none font-medium tabular-nums text-muted" />
      <span aria-hidden className="text-soft">·</span>
      {question ? <span className="flex min-w-0 flex-1 gap-(--inbox-sp-1)">
        <span className="flex-none font-medium text-turn">{t("inbox.tabs.waitingQuestion")}</span>
        <span className="truncate text-ink">{question}</span>
      </span> : <span className="min-w-0 flex-1 truncate text-muted">{title}</span>}
      <TaskReadingLine key={task} taskId={task} pane={tabAddress(task, tab).pane} />
    </div>}
    <div data-desk-body className={columnClass}>
      {active.ref.kind === "history" && <div className={columnClass} ref={placeHistory} />}
      {active.ref.kind === "overview" && <div className={columnClass} ref={placeOverview} />}
      {item && <OpenTaskTabBody task={task} project={project} files={files} context={context} activeTab={tab}
        deliverables={tab.kind === "file" ? names.deliverables : undefined}
        showSource={showSource} onShowSource={setSource} />}
    </div>
  </section>;
});

function DeskStrip({ task, entries, names, open, expanded }: {
  task: string; entries: Entry[]; names: TabNames; expanded: boolean;
  open: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistory(root, task);
  const checklist = useChecklistRead(task, history.data?.pages[0]?.checklist).data?.checklist;
  const describe = useTabPresentation(task, checklist, names.deliverables, names.deliverableEntities);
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
