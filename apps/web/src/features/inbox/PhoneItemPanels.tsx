import { OpenedPlace } from "@/components/ui/opened-place";
import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Task } from "@/data/types";
import { Button } from "@/components/ui/button";
import { HeadActions, HeadScope } from "@/components/ui/head-action";
import { DockedViewerSheet } from "@/features/reader/viewer/Viewer";
import { ViewerReadingScope } from "@/features/reader/viewer/reading";
import { closePhonePanel } from "@/state/history-step";
import { faceOf, storedReaderTask, useViewStore } from "@/state/view-store";
import { Icon } from "@/components/ui/icon";
import { barsHeight } from "@/lib/panel-bar";
import { cn } from "@/lib/utils";
import { TaskId } from "@/components/ui/task-id";
import { carryStickyHeads, setStickyHeadInset, StickyInsetContext } from "@/features/reader/sticky-heads";
import { SCROLL_AWAY_END_ROOM, watchLayerHeight, watchScrollAway } from "@/lib/scroll-away";
import { TaskReadingLine } from "@/features/reader/TaskReadingLine";
import { OpenTaskTabBody, useInboxTabEscape, usePresentedTab, useTabPresentation } from "./TaskTabs";
import { useOpenTaskCore, type useSideTaskData } from "./side-shared";
import { tabAddress, type FaceDeskKind, type InboxTab } from "./tab-kinds";
import { PhoneTabRow } from "./PhoneTabRow";
import { useIsOfTask } from "./use-beside-scope";
import { activatePhoneTab, standsInRow, usePhoneTabReading, usePhoneTabs } from "./phone-tabs";

type PanelData = Pick<ReturnType<typeof useSideTaskData>, "detail" | "deliverables" | "deliverableEntities"> & { task: Task };
type TabEdge = "start" | "end";

export type PhoneDockedTabProps = {
  id: string;
  tabIndex: number;
  "aria-controls": string | undefined;
};

/**
 * What a phone opens over the page: a sheet whose head, and foot where it has one, leave and come back as one with the
 * scroll of what it shows (`shown`), and which a swipe down or Escape puts away.
 */
function PhonePanel({ id, shown, labelledBy, untitled, head, foot, onDismiss, children }: {
  id: string;
  shown: { id: string; kind: string } | null;
  /** The tab that names the panel. */
  labelledBy?: string;
  /** Its head holds no title, so its tab names the whole sheet too. */
  untitled?: boolean;
  head: ReactNode;
  foot?: ReactNode;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const stickyInset = useRef(0);

  useInboxTabEscape(!!shown, onDismiss);
  // One scroll decision retracts all that stands over the text and its foot together: the header, and the bars of what is
  // shown (panelBar). As a task's header does (useReaderHeaderAway), they lie over the text: they move, the text never
  // does. A head that stays at the top of it keeps to their lower edge.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const header = headerRef.current;
    const footer = footerRef.current;
    const sheet = header?.closest<HTMLElement>("[data-viewer-dock-sheet]");
    if (!shown || !panel || !header || !sheet) return;
    let headerHeight = header.offsetHeight;
    // The body on screen comes before the one that is still being read (OpenedPlace).
    const body = () => panel.querySelector("[data-panel-body]");
    const height = () => { const now = body(); return headerHeight + (now ? barsHeight(now) : 0); };
    const scroller = () => panel.querySelector<HTMLElement>("[data-sheet-scroll]");
    const insetHeads = (area: HTMLElement | null) => {
      stickyInset.current = sheet.dataset.panelChromeAway === "hidden" ? 0 : height();
      if (area) setStickyHeadInset(area, stickyInset.current);
    };
    const setHidden = (hidden: boolean) => {
      const next = hidden ? "hidden" : "shown";
      if (sheet.dataset.panelChromeAway === next) return;
      const area = scroller();
      const write = () => {
        sheet.style.setProperty("--phone-panel-away", `${height()}px`);
        sheet.dataset.panelChromeAway = next;
        header.inert = hidden;
        if (footer) footer.inert = hidden;
      };
      if (area) carryStickyHeads(area, header, hidden, write);
      else write();
      insetHeads(area);
    };
    setHidden(false);
    const stopHeaderHeight = watchLayerHeight(header, measured => {
      headerHeight = measured;
      sheet.style.setProperty("--phone-panel-header-h", `${measured}px`);
      insetHeads(scroller());
    });
    const stopFooterHeight = footer && watchLayerHeight(footer, measured => {
      sheet.style.setProperty("--phone-panel-footer-h", `${measured}px`);
    });
    const tracking = watchScrollAway({
      source: document,
      accepts: element => panel.contains(element)
        && element.matches("[data-sheet-scroll]")
        && !panel.contains(element.parentElement?.closest("[data-sheet-scroll]") ?? null),
      height,
      bottomRoom: () => SCROLL_AWAY_END_ROOM,
      hidden: () => sheet.dataset.panelChromeAway === "hidden",
      setHidden,
      controls: () => footer ? [header, footer] : [header],
      isProtected: () => !!body()?.querySelector("[data-panel-bar] :is(:focus-visible, [aria-haspopup][aria-expanded=true])"),
    });
    // Only the watching ends here. The sheet goes on drawing a closing panel while it slides away, laid out by what
    // was written on it; that leaves with the sheet, and the next panel writes it anew.
    return () => {
      tracking.stop();
      stopHeaderHeight();
      stopFooterHeight?.();
    };
  }, [shown?.id]);

  return (
    <DockedViewerSheet labelledBy={untitled && labelledBy || `${id}-title`} onDismiss={onDismiss}>
      {shown ? (
        <HeadScope>
          <header ref={headerRef} className="pane-side" data-viewer-dock-grip data-task-sheet-grab data-sheet-handle>
            <div data-viewer-dock-pill aria-hidden="true"><span /></div>
            {head}
          </header>
          <div ref={panelRef} data-phone-panel={shown.kind} className="pane-side" id={`${id}-content`} role="tabpanel" aria-labelledby={labelledBy}>
            <StickyInsetContext value={stickyInset}>{children}</StickyInsetContext>
          </div>
          {foot && <div ref={footerRef} data-phone-panel-footer>{foot}</div>}
        </HeadScope>
      ) : null}
    </DockedViewerSheet>
  );
}

/** What a panel shows, which keeps the room of the bars over what it scrolls (panelBar). */
export const PanelBody = ({ children }: { children: ReactNode }) => <div data-panel-body className="flex min-h-0 flex-1 flex-col">{children}</div>;

/**
 * The bottom-docked sheet of what is opened over a face, and its scrollable tab rail with `+N` overflow buttons,
 * keyboard arrow navigation and 44px touch targets.
 */
export function PhoneDockedTabSheet<T extends { id: string; kind: string }>({
  tabs,
  activeTab,
  tabListLabel,
  renderTitle,
  dismissLabel,
  onDismiss,
  onSelect,
  onClose,
  renderTab,
  renderBody,
}: {
  tabs: readonly T[];
  activeTab: T | null;
  tabListLabel: string;
  renderTitle: (id: string, tab: T) => ReactNode;
  /** Where putting it away leads; without one the button is its arrow alone. */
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
}) {
  const { t } = useTranslation("reader");
  const selected = activeTab ? tabs.findIndex((item) => item.id === activeTab.id) : -1;
  const bar = useRef<HTMLDivElement>(null);
  const [hiddenTabs, setHiddenTabs] = useState({ start: 0, end: 0 });
  const id = useId();
  const tabDomId = (index: number) => `${id}-tab-${index}`;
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
    <PhonePanel id={id} shown={activeTab} labelledBy={selected >= 0 ? tabDomId(selected) : undefined} onDismiss={onDismiss}
      head={activeTab && <div data-viewer-dock-head>
        {renderTitle(`${id}-title`, activeTab)}
        <HeadActions />
        <Button variant="quiet" size={dismissLabel ? "default" : "icon"} data-phone-panel-close className={cn("-me-2 flex-none", dismissLabel && "touch-target")}
          aria-label={dismissLabel ?? t("viewer.collapsePanel")} title={dismissLabel ? undefined : t("viewer.collapsePanel")} onClick={onDismiss}>
          {dismissLabel}
          <Icon name="down" />
        </Button>
      </div>}
      foot={<div data-phone-tab-rail>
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
      </div>}>
      {activeTab && renderBody(activeTab)}
    </PhonePanel>
  );
}

/**
 * The tab a panel's title names: the one its body shows (OpenedPlace), so the body kept while the next one is read is not
 * moved by a title of another height.
 */
export function useTitledTab(tab: InboxTab | null) {
  const [shown, setShown] = useState(tab);
  return { titled: tab?.id === shown?.id ? tab : shown, onShown: () => setShown(tab) };
}

/** A task's opened item over the task: the task's own tab row, then the item's name and body. */
export function PhoneItemPanels({ data, tab, row }: {
  data: PanelData; tab: InboxTab | null; row: Omit<ComponentProps<typeof PhoneTabRow>, "shown" | "tabProps">;
}) {
  const task = data.task.id;
  const reading = usePhoneTabReading(task, tab?.id);
  const [sources, setSources] = useState<Record<string, boolean>>({});
  const { titled, onShown } = useTitledTab(tab);
  const id = useId();
  // A run says what it is itself, in the bar that holds its marks.
  const untitled = tab?.kind === "automation" && tab.run !== undefined;
  return <PhonePanel id={id} shown={tab} labelledBy={`${id}-tab`} untitled={untitled} onDismiss={closePhonePanel}
    head={tab && <>
      <PhoneTabRow {...row} shown={tab} tabProps={{ id: `${id}-tab`, "aria-controls": `${id}-content` }} />
      {!untitled && <div data-viewer-dock-head><PanelTitle id={`${id}-title`} tab={titled ?? tab} describe={row.describe} task={data.task} /><HeadActions /></div>}
      <TaskReadingLine key={task} taskId={task} pane={tabAddress(task, tab).pane} />
    </>}>
    {tab && <OpenedPlace id={tab.id} within={task} onShown={onShown}><ViewerReadingScope value={reading}><PanelBody>
      <OpenTaskTabBody
        task={task}
        project={data.task.projectId}
        files={tab.kind === "files" ? data.detail : undefined}
        context={tab.kind === "context" ? data.detail : undefined}
        deliverables={tab.kind === "file" ? data.deliverables : undefined}
        activeTab={tab}
        inPanel
        showSource={!!sources[tab.id]}
        onShowSource={(next) => setSources((current) => ({ ...current, [tab.id]: next }))}
      />
    </PanelBody></ViewerReadingScope></OpenedPlace>}
  </PhonePanel>;
}

function HiddenTabsButton({ edge, count, onReveal }: { edge: TabEdge; count: number; onReveal: (edge: TabEdge) => void }) {
  const { t, i18n } = useTranslation("ui");
  if (!count) return null;
  return <button type="button" data-phone-hidden-tabs={edge} className="focus-inset" aria-label={t("inbox.tabs.showHidden", { count })}
    onClick={() => onReveal(edge)}>
    <span aria-hidden="true">+{new Intl.NumberFormat(i18n.language).format(count)}</span>
  </button>;
}

/** A face's way back to the tabs its panel left. A task's stand in its own row (PhoneTabRow). */
export function ReopenPhoneTabs() {
  const task = useViewStore(storedReaderTask);
  const face = useViewStore(faceOf);
  const covered = useViewStore((state) => !!state.beside || !!state.automation);
  const open = usePhoneTabs(state => face === "use" ? undefined : state.tasks[face]);
  return !task && face !== "use" && !covered && open ? <KeptTabsButton face={face} tab={open.active} count={open.tabs.length} /> : null;
}

function KeptTabsButton({ face, tab, count }: { face: FaceDeskKind; tab: InboxTab; count: number }) {
  const { t, i18n } = useTranslation("ui");
  const { deliverables, deliverableEntities } = useOpenTaskCore();
  const { name, icon } = usePresentedTab(tab, useTabPresentation(face, undefined, deliverables, deliverableEntities));
  const label = t("inbox.tabs.reopen", { name, count });
  return (
    <button
      type="button"
      data-phone-tabs-reopen
      data-coordinator-pill
      className="focus-inset touch-target-y whitespace-nowrap [--frame-line:1px]"
      aria-label={label}
      title={label}
      onClick={() => activatePhoneTab(face, tab.id)}
    >
      <Icon name={icon} aria-hidden="true" />
      <span data-phone-tabs-reopen-name className="min-w-0 cap-truncate">{name}</span>
      <span data-phone-tabs-count aria-hidden="true">
        <span className="cap-box">{new Intl.NumberFormat(i18n.language).format(count)}</span>
      </span>
    </button>
  );
}

/**
 * What the panel shows and the task it is of, whose own title it covers: on one line, or on two where the name is long.
 * The deliverables have their whole name in the row, as History and the Overview do; what is not the task's stands alone.
 */
function PanelTitle({ id, tab, describe, task }: {
  id: string; tab: InboxTab; describe: ReturnType<typeof useTabPresentation>; task: Task;
}) {
  const { name } = usePresentedTab(tab, describe), ofTask = useIsOfTask(tab);
  return <div data-panel-title className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
    <h2 id={id} title={name} className={standsInRow(tab) ? "sr-only" : undefined}>{name}</h2>
    {ofTask && <p data-phone-panel-task className="m-0 min-w-0 flex-1 basis-28 truncate text-xs text-muted"><TaskId id={task.id} className="tabular-nums" /> {task.title}</p>}
  </div>;
}
