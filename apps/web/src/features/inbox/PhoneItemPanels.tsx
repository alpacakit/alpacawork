import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { TaskChecklistView } from "@alpacawork/contract";
import type { Task } from "@/data/types";
import { Button } from "@/components/ui/button";
import { DockedViewerSheet } from "@/features/reader/viewer/Viewer";
import { ViewerReadingScope } from "@/features/reader/viewer/reading";
import { closePhonePanel } from "@/state/history-step";
import { storedReaderTask, useViewStore } from "@/state/view-store";
import { Icon } from "@/components/ui/icon";
import { SCROLL_AWAY_END_ROOM, watchLayerHeight, watchScrollAway } from "@/lib/scroll-away";
import { TaskReadingLine } from "@/features/reader/TaskReadingLine";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { OpenTaskTabBody, PresentedItemTab, useInboxTabEscape, usePresentedTab, useTabPresentation } from "./TaskTabs";
import { useOpenTaskCore, type useSideTaskData } from "./side-shared";
import { tabAddress, type InboxTab } from "./tab-kinds";
import { activatePhoneTab, closePhoneTab, usePhonePanel, usePhoneTabReading, usePhoneTabs } from "./phone-tabs";

type PanelData = Pick<ReturnType<typeof useSideTaskData>, "detail" | "deliverables" | "deliverableEntities"> & { task: Task };
type TabEdge = "start" | "end";
const noTabs: InboxTab[] = [];

export function PhoneItemPanels({ data, tab, checklist }: {
  data: PanelData; tab: InboxTab | null; checklist: TaskChecklistView | undefined;
}) {
  const { t } = useTranslation(["ui", "reader"]);
  const task = data.task.id;
  const tabs = usePhoneTabs(state => state.tasks[task]?.tabs ?? noTabs);
  const reading = usePhoneTabReading(task, tab?.id);
  const selected = tabs.findIndex((item) => item.id === tab?.id);
  const panelRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [hiddenTabs, setHiddenTabs] = useState({ start: 0, end: 0 });
  const id = useId();
  const describe = useTabPresentation(task, checklist, data.deliverables, data.deliverableEntities);
  const [sources, setSources] = useState<Record<string, boolean>>({});
  const tabDomId = (index: number) => `${id}-tab-${index}`;

  useInboxTabEscape(!!tab, closePhonePanel);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const footer = footerRef.current;
    const sheet = footer?.closest<HTMLElement>("[data-viewer-dock-sheet]");
    if (!tab || !panel || !footer || !sheet) return;
    let footerHeight = footer.offsetHeight;
    const writeHidden = (hidden: boolean) => {
      const next = hidden ? "hidden" : "shown";
      if (sheet.dataset.panelFooterAway === next) return;
      sheet.dataset.panelFooterAway = next;
      footer.inert = hidden;
    };
    writeHidden(false);
    const stopHeight = watchLayerHeight(footer, measured => {
      footerHeight = measured;
      sheet.style.setProperty("--phone-panel-footer-h", `${measured}px`);
    });
    const tracking = watchScrollAway({
      source: document,
      accepts: element => panel.contains(element) && element.scrollHeight > element.clientHeight + 1,
      height: () => footerHeight,
      bottomRoom: () => SCROLL_AWAY_END_ROOM,
      hidden: () => sheet.dataset.panelFooterAway === "hidden",
      setHidden: writeHidden,
      controls: () => footer,
    });
    return () => {
      tracking.stop();
      stopHeight();
      writeHidden(false);
      delete sheet.dataset.panelFooterAway;
    };
  }, [tab?.id]);
  useLayoutEffect(() => {
    const strip = bar.current;
    if (!strip || !tab) return;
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
      setHiddenTabs(current => current.start === next.start && current.end === next.end ? current : next);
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
  }, [tab, selected, tabs]);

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
    activatePhoneTab(task, item.id);
    document.getElementById(tabDomId(next))?.focus({ preventScroll: true });
  }

  function dismiss(id: string) {
    closePhoneTab(task, id);
    if (tabs.length > 1 && document.documentElement.dataset.input === "keyboard") requestAnimationFrame(() => {
      if (document.activeElement === document.body) bar.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
    });
  }

  return <DockedViewerSheet labelledBy={`${id}-title`} onDismiss={closePhonePanel}>
    {tab ? <>
      <header data-viewer-dock-grip data-task-sheet-grab data-sheet-handle>
        <div data-viewer-dock-pill aria-hidden="true"><span /></div>
        <div data-viewer-dock-head>
          <PanelTitle id={`${id}-title`} tab={tab} describe={describe} />
          <Button variant="ghost" size="icon" data-phone-panel-close aria-label={t("reader:viewer.collapsePanel")}
            title={t("reader:viewer.collapsePanel")} onClick={closePhonePanel}>
            <Icon name="down" />
          </Button>
        </div>
        <TaskReadingLine key={task} taskId={task} pane={tabAddress(task, tab).pane} />
      </header>
      <div ref={panelRef} data-phone-panel={tab.kind} id={`${id}-content`} role="tabpanel" aria-labelledby={tabDomId(selected)}>
        <ViewerReadingScope value={reading}>
          <OpenTaskTabBody key={tab.id} task={task} project={data.task.projectId}
            files={tab.kind === "files" ? data.detail : undefined} context={tab.kind === "context" ? data.detail : undefined}
            deliverables={tab.kind === "file" ? data.deliverables : undefined} activeTab={tab} inPanel showSource={!!sources[tab.id]}
            onShowSource={(next) => setSources((current) => ({ ...current, [tab.id]: next }))} />
        </ViewerReadingScope>
      </div>
      <div ref={footerRef} data-phone-panel-footer>
        <div data-phone-tab-rail>
          <HiddenTabsButton edge="start" count={hiddenTabs.start} onReveal={reveal} />
          <div ref={bar} data-phone-panel-tabs
            data-scroll-start={hiddenTabs.start > 0 || undefined} data-scroll-end={hiddenTabs.end > 0 || undefined}
            role="tablist" aria-label={t("inbox.tabs.label")} onKeyDown={onKeys}>
            {tabs.map((item, index) => (
              <PresentedItemTab key={item.id} refOfTab={item} describe={describe} active={index === selected}
                tabProps={{ id: tabDomId(index), tabIndex: index === selected ? 0 : -1, "aria-controls": index === selected ? `${id}-content` : undefined }}
                onPick={() => activatePhoneTab(task, item.id)} onClose={() => dismiss(item.id)} />
            ))}
          </div>
          <HiddenTabsButton edge="end" count={hiddenTabs.end} onReveal={reveal} />
        </div>
      </div>
    </> : null}
  </DockedViewerSheet>;
}

function HiddenTabsButton({ edge, count, onReveal }: { edge: TabEdge; count: number; onReveal: (edge: TabEdge) => void }) {
  const { t, i18n } = useTranslation("ui");
  if (!count) return null;
  return <button type="button" data-phone-hidden-tabs={edge} aria-label={t("inbox.tabs.showHidden", { count })}
    onClick={() => onReveal(edge)}>
    <span aria-hidden="true">+{new Intl.NumberFormat(i18n.language).format(count)}</span>
  </button>;
}

export function ReopenPhoneTabs() {
  const task = useViewStore(storedReaderTask);
  const shown = usePhonePanel();
  const open = usePhoneTabs(state => task ? state.tasks[task] : undefined);
  return !shown && task && open ? <KeptTabsButton task={task} tab={open.active} count={open.tabs.length} /> : null;
}

function KeptTabsButton({ task: taskId, tab, count }: { task: string; tab: InboxTab; count: number }) {
  const { t, i18n } = useTranslation("ui");
  const { deliverables, deliverableEntities } = useOpenTaskCore();
  const root = useWorkspaceInfo(info => info.root);
  const history = useTaskHistory(root, tab.kind === "checklist" ? taskId : "");
  const checklist = useChecklistRead(taskId, history.data?.pages[0]?.checklist).data?.checklist;
  const describe = useTabPresentation(taskId, checklist, deliverables, deliverableEntities);
  const { name, icon } = usePresentedTab(tab, describe);
  const label = t("inbox.tabs.reopen", { name, count });
  return <button type="button" data-phone-tabs-reopen data-coordinator-pill aria-label={label} title={label}
    onClick={() => activatePhoneTab(taskId, tab.id)}>
    <Icon name={icon} aria-hidden="true" />
    <span data-phone-tabs-reopen-name className="min-w-0 cap-truncate">{name}</span>
    <span data-phone-tabs-count aria-hidden="true"><span className="cap-box">{new Intl.NumberFormat(i18n.language).format(count)}</span></span>
  </button>;
}

function PanelTitle({ id, tab, describe }: {
  id: string; tab: InboxTab; describe: ReturnType<typeof useTabPresentation>;
}) {
  const { name } = usePresentedTab(tab, describe);
  return <h2 id={id} title={name}>{name}</h2>;
}
