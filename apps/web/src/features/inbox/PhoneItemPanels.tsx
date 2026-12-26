import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import type { TaskChecklistView } from "@alpacawork/contract";
import type { Task } from "@/data/types";
import { Button } from "@/components/ui/button";
import { DockedViewerSheet } from "@/features/reader/viewer/Viewer";
import { ViewerReadingScope } from "@/features/reader/viewer/reading";
import { closePhonePanel } from "@/state/history-step";
import { faceOf, storedReaderTask, useViewStore } from "@/state/view-store";
import { Icon, type IconName } from "@/components/ui/icon";
import { TaskId } from "@/components/ui/task-id";
import { SCROLL_AWAY_END_ROOM, watchLayerHeight, watchScrollAway } from "@/lib/scroll-away";
import { TaskReadingLine } from "@/features/reader/TaskReadingLine";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { AddTab } from "./AddTab";
import { ItemTab, OpenTaskTabBody, PresentedItemTab, useInboxTabEscape, usePresentedTab, useTabPresentation } from "./TaskTabs";
import { useOpenTaskCore, type useSideTaskData } from "./side-shared";
import { tabAddress, type InboxTab } from "./tab-kinds";
import { activatePhoneTab, closePhoneTab, usePhonePanel, usePhoneTabReading, usePhoneTabs } from "./phone-tabs";

type PanelData = Pick<ReturnType<typeof useSideTaskData>, "detail" | "deliverables" | "deliverableEntities"> & { task: Task };
type TabEdge = "start" | "end";
const noTabs: InboxTab[] = [];

export type PhoneDockedTabProps = {
  id: string;
  tabIndex: number;
  "aria-controls": string | undefined;
};

/**
 * Shared phone bottom-docked detail sheet and scrollable tab rail with `+N` overflow buttons,
 * keyboard arrow navigation, swipe/Escape dismissal, and 44px touch targets.
 * Owned once here so a task's tabs and those over a face share identical geometry and interaction.
 */
export function PhoneDockedTabSheet<T extends { id: string; kind: string }>({
  tabs,
  activeTab,
  tabListLabel,
  renderTitle,
  headerExtra,
  dismissLabel,
  onDismiss,
  onSelect,
  onClose,
  renderTab,
  renderBody,
  afterTabs,
}: {
  tabs: readonly T[];
  activeTab: T | null;
  tabListLabel: string;
  renderTitle: (id: string, tab: T) => ReactNode;
  headerExtra?: ReactNode;
  dismissLabel?: string;
  onDismiss: () => void;
  onSelect: (tab: T) => void;
  onClose: (tab: T) => void;
  renderTab: (tab: T, info: {
    active: boolean;
    tabProps: PhoneDockedTabProps;
    onPick: () => void;
    onClose: () => void;
  }) => ReactNode;
  renderBody: (tab: T) => ReactNode;
  /** Stands after the last tab, in reach however far the tabs are scrolled. */
  afterTabs?: ReactNode;
}) {
  const { t } = useTranslation(["ui", "reader"]);
  const selected = activeTab ? tabs.findIndex((item) => item.id === activeTab.id) : -1;
  const panelRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [hiddenTabs, setHiddenTabs] = useState({ start: 0, end: 0 });
  const id = useId();
  const tabDomId = (index: number) => `${id}-tab-${index}`;

  useInboxTabEscape(!!activeTab, onDismiss);
  // One scroll decision retracts the panel's header and tab rail together; its inner scrollport drives both.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const header = headerRef.current;
    const footer = footerRef.current;
    const sheet = header?.closest<HTMLElement>("[data-viewer-dock-sheet]");
    if (!activeTab || !panel || !header || !footer || !sheet) return;
    let headerHeight = header.offsetHeight;
    const writeHidden = (hidden: boolean) => {
      const next = hidden ? "hidden" : "shown";
      if (sheet.dataset.panelChromeAway === next) return;
      sheet.dataset.panelChromeAway = next;
      header.inert = hidden;
      footer.inert = hidden;
    };
    writeHidden(false);
    const stopHeaderHeight = watchLayerHeight(header, measured => {
      headerHeight = measured;
      sheet.style.setProperty("--phone-panel-header-h", `${measured}px`);
    });
    const stopFooterHeight = watchLayerHeight(footer, measured => {
      sheet.style.setProperty("--phone-panel-footer-h", `${measured}px`);
    });
    const tracking = watchScrollAway({
      source: document,
      accepts: element => panel.contains(element)
        && element.matches("[data-sheet-scroll]")
        && !panel.contains(element.parentElement?.closest("[data-sheet-scroll]") ?? null),
      height: () => headerHeight,
      bottomRoom: () => SCROLL_AWAY_END_ROOM,
      hidden: () => sheet.dataset.panelChromeAway === "hidden",
      setHidden: writeHidden,
      controls: () => [header, footer],
    });
    // Only the watching ends here. The sheet goes on drawing a closing panel while it slides away, laid out by what
    // was written on it; that leaves with the sheet, and the next panel writes it anew.
    return () => {
      tracking.stop();
      stopHeaderHeight();
      stopFooterHeight();
    };
  }, [activeTab?.id]);
  useLayoutEffect(() => {
    const strip = bar.current;
    if (!strip || !activeTab) return;
    strip.querySelector("[data-inbox-tab][data-active]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    const measure = () => {
      const { left, right } = strip.getBoundingClientRect();
      const style = getComputedStyle(strip);
      const clear = parseFloat(style.scrollPaddingInlineStart) || 0;
      const rtl = style.direction === "rtl";
      const offset = Math.abs(strip.scrollLeft);
      const clipsStart = offset > 1;
      const clipsEnd = offset + strip.clientWidth < strip.scrollWidth - 1;
      const next = { start: 0, end: 0 };
      for (const label of strip.querySelectorAll("[data-inbox-tab-name]")) {
        const bounds = label.getBoundingClientRect();
        const cutLeft = bounds.left < left + clear - 1;
        const cutRight = bounds.right > right - clear + 1;
        if (clipsStart && (rtl ? cutRight : cutLeft)) next.start++;
        if (clipsEnd && (rtl ? cutLeft : cutRight)) next.end++;
      }
      setHiddenTabs((current) => (current.start === next.start && current.end === next.end ? current : next));
    };
    measure();
    strip.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(strip);
    for (const child of strip.children) observer?.observe(child);
    return () => {
      observer?.disconnect();
      strip.removeEventListener("scroll", measure);
    };
  }, [activeTab, selected, tabs]);

  function reveal(edge: TabEdge) {
    const index = edge === "start" ? hiddenTabs.start - 1 : tabs.length - hiddenTabs.end;
    const item = bar.current?.children[index];
    item?.scrollIntoView({ block: "nearest", inline: edge });
    if (document.documentElement.dataset.input === "keyboard") {
      item?.querySelector<HTMLElement>('[role="tab"]')?.focus({ preventScroll: true });
    }
  }

  function onKeys(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.getAttribute("role") !== "tab") return;
    const focused = tabs.findIndex((_, index) => tabDomId(index) === target.id);
    if (focused < 0) return;
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const step = event.key === "ArrowRight" ? (rtl ? -1 : 1) : event.key === "ArrowLeft" ? (rtl ? 1 : -1) : 0;
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : step ? (focused + step + tabs.length) % tabs.length : -1;
    const item = tabs[next];
    if (!item) return;
    event.preventDefault();
    onSelect(item);
    document.getElementById(tabDomId(next))?.focus({ preventScroll: true });
  }

  function dismiss(item: T) {
    onClose(item);
    if (tabs.length > 1 && document.documentElement.dataset.input === "keyboard") {
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) {
          bar.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
        }
      });
    }
  }

  return (
    <DockedViewerSheet labelledBy={`${id}-title`} onDismiss={onDismiss}>
      {activeTab ? (
        <>
          <header ref={headerRef} className="pane-side" data-viewer-dock-grip data-task-sheet-grab data-sheet-handle>
            <div data-viewer-dock-pill aria-hidden="true"><span /></div>
            <div data-viewer-dock-head>
              {renderTitle(`${id}-title`, activeTab)}
              <Button
                variant="quiet"
                size={dismissLabel ? "default" : "icon"}
                data-phone-panel-close
                className={cn("-me-2 flex-none", dismissLabel && "touch-target")}
                aria-label={dismissLabel ?? t("reader:viewer.collapsePanel")}
                title={dismissLabel ? undefined : t("reader:viewer.collapsePanel")}
                onClick={onDismiss}
              >
                {dismissLabel}
                <Icon name="down" />
              </Button>
            </div>
            {headerExtra}
          </header>
          <div
            ref={panelRef}
            data-phone-panel={activeTab.kind}
            className="pane-side"
            id={`${id}-content`}
            role="tabpanel"
            aria-labelledby={selected >= 0 ? tabDomId(selected) : undefined}
          >
            {renderBody(activeTab)}
          </div>
          <div ref={footerRef} data-phone-panel-footer>
            <div data-phone-tab-rail>
              <HiddenTabsButton edge="start" count={hiddenTabs.start} onReveal={reveal} />
              <div
                ref={bar}
                data-phone-panel-tabs
                data-scroll-start={hiddenTabs.start > 0 || undefined}
                data-scroll-end={hiddenTabs.end > 0 || undefined}
                role="tablist"
                aria-label={tabListLabel}
                onKeyDown={onKeys}
              >
                {tabs.map((item, index) =>
                  renderTab(item, {
                    active: index === selected,
                    tabProps: {
                      id: tabDomId(index),
                      tabIndex: index === selected ? 0 : -1,
                      "aria-controls": index === selected ? `${id}-content` : undefined,
                    },
                    onPick: () => onSelect(item),
                    onClose: () => dismiss(item),
                  }),
                )}
              </div>
              <HiddenTabsButton edge="end" count={hiddenTabs.end} onReveal={reveal} />
            </div>
            {afterTabs}
          </div>
        </>
      ) : null}
    </DockedViewerSheet>
  );
}

export function PhoneItemPanels({ data, tab, checklist }: {
  data: PanelData; tab: InboxTab | null; checklist: TaskChecklistView | undefined;
}) {
  const { t } = useTranslation("ui");
  const task = data.task.id;
  const tabs = usePhoneTabs(state => state.tasks[task]?.tabs ?? noTabs);
  const reading = usePhoneTabReading(task, tab?.id);
  const describe = useTabPresentation(task, checklist, data.deliverables, data.deliverableEntities);
  const [sources, setSources] = useState<Record<string, boolean>>({});

  return (
    <PhoneDockedTabSheet
      tabs={tabs}
      activeTab={tab}
      tabListLabel={t("inbox.tabs.label")}
      renderTitle={(titleId, activeTab) => <PanelTitle id={titleId} tab={activeTab} describe={describe} task={data.task} />}
      afterTabs={<AddTab task={task} />}
      headerExtra={tab ? <TaskReadingLine key={task} taskId={task} pane={tabAddress(task, tab).pane} /> : undefined}
      onDismiss={closePhonePanel}
      onSelect={(item) => activatePhoneTab(task, item.id)}
      onClose={(item) => closePhoneTab(task, item.id)}
      renderTab={(item, { active, tabProps, onPick, onClose }) => (
        <PresentedItemTab
          inStrip
          key={item.id}
          refOfTab={item}
          describe={describe}
          active={active}
          tabProps={tabProps}
          onPick={onPick}
          onClose={onClose}
        />
      )}
      renderBody={(activeTab) => (
        <ViewerReadingScope value={reading}>
          <OpenTaskTabBody
            key={activeTab.id}
            task={task}
            project={data.task.projectId}
            files={activeTab.kind === "files" ? data.detail : undefined}
            context={activeTab.kind === "context" ? data.detail : undefined}
            deliverables={activeTab.kind === "file" ? data.deliverables : undefined}
            activeTab={activeTab}
            inPanel
            showSource={!!sources[activeTab.id]}
            onShowSource={(next) => setSources((current) => ({ ...current, [activeTab.id]: next }))}
          />
        </ViewerReadingScope>
      )}
    />
  );
}

function HiddenTabsButton({ edge, count, onReveal }: { edge: TabEdge; count: number; onReveal: (edge: TabEdge) => void }) {
  const { t, i18n } = useTranslation("ui");
  if (!count) return null;
  return <button type="button" data-phone-hidden-tabs={edge} className="focus-inset" aria-label={t("inbox.tabs.showHidden", { count })}
    onClick={() => onReveal(edge)}>
    <span aria-hidden="true">+{new Intl.NumberFormat(i18n.language).format(count)}</span>
  </button>;
}

export function ReopenPhoneTabs() {
  const task = useViewStore(storedReaderTask);
  const face = useViewStore(faceOf);
  const shown = usePhonePanel();
  const covered = useViewStore((state) => !!state.beside || !!state.automation);
  const context = task ?? (face === "use" ? null : face);
  const open = usePhoneTabs(state => context ? state.tasks[context] : undefined);
  if (context && open && !(task ? shown : covered)) {
    return <KeptTabsButton task={context} tab={open.active} count={open.tabs.length} />;
  }
  return null;
}

function ReopenTabsPill({
  icon,
  name,
  count,
  onOpen,
}: {
  icon: IconName;
  name: string;
  count: number;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation("ui");
  const label = t("inbox.tabs.reopen", { name, count });
  return (
    <button
      type="button"
      data-phone-tabs-reopen
      data-coordinator-pill
      className="focus-inset touch-target-y whitespace-nowrap [--frame-line:1px]"
      aria-label={label}
      title={label}
      onClick={onOpen}
    >
      <Icon name={icon} aria-hidden="true" />
      <span data-phone-tabs-reopen-name className="min-w-0 cap-truncate">{name}</span>
      <span data-phone-tabs-count aria-hidden="true">
        <span className="cap-box">{new Intl.NumberFormat(i18n.language).format(count)}</span>
      </span>
    </button>
  );
}

function KeptTabsButton({ task: taskId, tab, count }: { task: string; tab: InboxTab; count: number }) {
  const { deliverables, deliverableEntities } = useOpenTaskCore();
  const root = useWorkspaceInfo(info => info.root);
  const history = useTaskHistory(root, tab.kind === "checklist" ? taskId : "");
  const checklist = useChecklistRead(taskId, history.data?.pages[0]?.checklist).data?.checklist;
  const describe = useTabPresentation(taskId, checklist, deliverables, deliverableEntities);
  const { name, icon } = usePresentedTab(tab, describe);
  return <ReopenTabsPill icon={icon} name={name} count={count} onOpen={() => activatePhoneTab(taskId, tab.id)} />;
}

/** What the panel shows, over the task it is of: the panel covers the task's own title. */
function PanelTitle({ id, tab, describe, task }: {
  id: string; tab: InboxTab; describe: ReturnType<typeof useTabPresentation>; task: Task;
}) {
  const { name } = usePresentedTab(tab, describe);
  return <div className="min-w-0 flex-1">
    <h2 id={id} title={name}>{name}</h2>
    <p data-phone-panel-task className="m-0 truncate text-xs text-muted"><TaskId id={task.id} className="tabular-nums" /> {task.title}</p>
  </div>;
}

export { ItemTab };
