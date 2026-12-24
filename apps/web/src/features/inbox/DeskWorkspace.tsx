import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useShallow } from "zustand/react/shallow";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { TaskId } from "@/components/ui/task-id";
import { TabMarker } from "@/components/ui/tabs";
import { useDeviceValue } from "@/lib/device-storage";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { cn } from "@/lib/utils";
import { AddTab } from "./AddTab";
import { OpenItemTabs, SHOWN_ITEM_TAB, useInboxTabEscape, usePresentedTab, useTabPresentation } from "./TaskTabs";
import { DeskColumn } from "./DeskColumn";
import { TuckedTabs } from "./TuckedTabs";
import { useDeskTabControls } from "./DeskTabControls";
import { RightDock, type DockContent } from "./RightDock";
import { emptyTabs, shownAt, tabsAt, visibleSlots, columnOf, slots, type Entry } from "./desk-layout";
import { activateDeskTab, closeDeskTab, deskModel, isFaceDesk, restoreDeskMaximize, toggleDeskMaximize, useAddressedDeskTab } from "./desk-tabs";
import { isFixedKind, type Slot } from "./tab-kinds";
import { usePageFlag } from "./inbox-page";
import { inboxTip } from "./ui/tooltip";
import { ColumnSlot } from "./column";
import type { RightPlacement } from "./column-width";
import { Button, HEAD_MARK_GAP } from "@/components/ui/button";

export const deskColumnClass = "relative flex min-h-0 min-w-0 flex-1 flex-col";

/** An element of its own, marked `mark`, kept from `active` to its end so what it holds is moved rather than drawn anew. */
function useOwnElement(active: boolean, mark: string, attach?: (element: HTMLElement) => void) {
  const [place, setPlace] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const element = document.createElement("div");
    element.setAttribute(mark, "");
    attach?.(element);
    setPlace(element);
    return () => { element.remove(); setPlace(null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one element from its opening to its closing
  }, [active]);
  return active ? place : null;
}

export function DeskTaskId({ id }: { id: string }) {
  return <TaskId id={id} data-desk-task-id="" className="flex-none cap-box text-xs font-medium tabular-nums text-muted" />;
}
export function useDeskShape(task: string | null) {
  const { store, preferences } = deskModel(task);
  const layout = useDeviceValue(preferences);
  const tabs = store(state => task ? state.tasks[task] ?? emptyTabs : emptyTabs);
  const visible = useMemo(() => task ? visibleSlots(layout, tabs, true) : [], [task, layout, tabs]);
  return { layout, tabs, visible, center: visible.some(at => columnOf(at) === "center"), right: visible.some(at => columnOf(at) === "right") };
}

const surfaceScroller = "[data-reader-content], [data-widget-right], [data-list-scroll], [data-settings-face-scroll]";

/** Keep each shared surface mounted while its live element is placed where it shows: under the selected tab, or in the page of this width. */
export function useSurface(mark = "data-desk-surface") {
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

type TabWords = Pick<Parameters<typeof OpenItemTabs>[0], "checklist" | "deliverables" | "deliverableEntities">;
type SlotContent = { body: ReactNode; reading?: ReactNode; badge?: ReactNode };

export function DeskWorkspace({
  placement, layout, tabs, visible, center, right, desk, words, historyHasNew = false,
  fallback, empty, paint, dock,
}: { placement: RightPlacement; desk: string | null; words: TabWords; historyHasNew?: boolean;
  fallback?: ReactNode; empty?: boolean;
  paint: (entry: Entry, at: Slot) => SlotContent;
  dock?: (content: DockContent) => ReactNode;
} & ReturnType<typeof useDeskShape>) {
  const entries = useMemo(() => Object.fromEntries(slots.map(at => [at, tabsAt(layout, tabs, at)])) as Record<Slot, Entry[]>, [layout, tabs]);
  const rightVisible = placement === "pinned";
  const centerSlots = visible.filter(at => columnOf(at) === "center");
  const rightSlots = visible.filter(at => columnOf(at) === "right");
  const rightInMain = !center && right && !rightVisible;
  const mainSlots = rightInMain ? rightSlots : centerSlots;
  const mainColumn = rightInMain ? "right" : "center";
  const rightTabs = rightSlots.flatMap(at => entries[at]);
  const controls = useDeskTabControls(desk, visible.flatMap(at => entries[at]), layout, tabs);
  const urlTab = useAddressedDeskTab(desk);
  const urlEntry = tabs.open.find(entry => entry.id === urlTab && !isFixedKind(entry.ref.kind));
  const urlSlot = urlEntry?.at;
  useInboxTabEscape(!!urlSlot && visible.includes(urlSlot) && shownAt(layout, tabs, urlSlot)?.id === urlTab, () => {
    if (desk && urlEntry) closeDeskTab(desk, urlEntry);
  });
  useEscapeLayer(!!layout.maximized && !!desk, ESCAPE_LAYER.coordinator - 2, (event) => {
    const target = event.target;
    if (target instanceof Element && (target.closest("[data-one-input-area], [data-search-input]")
      || target.matches("input, textarea, select, [contenteditable]"))) return false;
    restoreDeskMaximize();
    return true;
  });
  usePageFlag("data-page-inbox-tabbar", !!desk);
  const paintSlot = (at: Slot, pin?: ReactNode) => {
    const active = shownAt(layout, tabs, at, entries[at]);
    if (!desk || !active) return null;
    return <DeskSlot key={at} at={at} entries={entries[at]} active={active} maximized={layout.maximized === at}
      desk={desk} words={words} pin={pin} historyHasNew={historyHasNew && layout.home.history === at}
      tabBar={controls.tabBar} {...paint(active, at)} />;
  };
  const side: DockContent | null = desk && {
    key: desk, visible: right && !rightInMain, resize: center,
    render: (pin, expanded) => expanded && <div className={deskColumnClass}>
      <DeskColumn column="right" slots={rightSlots} ratio={layout.split.right} paint={paintSlot} pin={pin} />
    </div>,
    strip: (open, expanded) => <DeskStrip task={desk} entries={rightTabs} words={words} expanded={expanded} open={open} />,
  } || null;

  return <>
    {(!desk || center || !rightVisible || !right) && <ColumnSlot className={deskColumnClass}>
      {mainSlots.length
        ? <DeskColumn column={mainColumn} slots={mainSlots} ratio={layout.split[mainColumn]} paint={paintSlot} />
        : <section data-inbox-center-pane data-empty={empty || undefined} className={cn(deskColumnClass, "pane-read")}>{fallback}</section>}
    </ColumnSlot>}
    {side && (dock ? dock(side) : <RightDock desk={side} placement={placement} />)}
    {controls.popup}
  </>;
}

/** The width the selected tab keeps for its name and its ×; a longer name ends in an ellipsis. */
const SELECTED_TAB_ROOM = 128;

/** The tabs to tuck away so the rest fit in `room` with `more` beside them: from the row's end, never the selected one. */
export function tabsToTuck(tabs: readonly { id: string; width: number; selected: boolean }[], room: number, more: number) {
  let over = tabs.reduce((total, tab) => total + tab.width, 0) - room;
  if (over <= 0) return [];
  over += more;
  const tucked: string[] = [];
  for (const tab of [...tabs].reverse()) {
    if (over <= 0) break;
    if (tab.selected) continue;
    tucked.unshift(tab.id);
    over -= tab.width;
  }
  return tucked;
}

/** Fits the row's tabs to its width: every name, then only the selected one's, then the tabs with no room tucked away. */
export function useCompactDeskTabs(ref: RefObject<HTMLDivElement | null>) {
  const [tucked, setTucked] = useState<readonly string[]>([]);
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    const sizedPart = ":is([data-desk-tab], [data-desk-more], [data-desk-add], [data-desk-tab-actions])";
    const fit = () => {
      // A row not laid out has nothing to fit.
      const width = bar.getBoundingClientRect().width;
      if (!width) return;
      const children = Array.from(bar.querySelectorAll<HTMLElement>(`:scope > ${sizedPart}`));
      const isTab = (part: HTMLElement) => part.dataset.deskTab !== undefined;
      const isMore = (part: HTMLElement) => part.dataset.deskMore !== undefined;
      const tuck = (ids: readonly string[]) => {
        for (const part of children) if (isTab(part)) part.toggleAttribute("data-desk-tucked", ids.includes(part.dataset.deskTab!));
      };
      // Measure the expanded tabs at their natural widths, including fixed tabs and the selected tab's close button.
      tuck([]);
      bar.removeAttribute("data-desk-compact");
      bar.setAttribute("data-desk-measuring", "");
      bar.setAttribute("data-desk-crowded", "");
      // The room is read from the expanded row too: compaction changes the row's own padding, so the room of a compact row
      // would give another answer and the row would flip between the two.
      // Each part is measured with the gap after it, so the row's room holds one gap more.
      const measure = () => {
        const style = getComputedStyle(bar);
        const gap = parseFloat(style.columnGap) || 0;
        return {
          room: width - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0) + gap,
          widthOf: (part: HTMLElement) => part.getBoundingClientRect().width + gap,
        };
      };
      const sum = (parts: HTMLElement[], widthOf: (part: HTMLElement) => number) => parts.reduce((total, part) => total + widthOf(part), 0);
      const expanded = measure();
      const compact = sum(children.filter(part => !isMore(part)), expanded.widthOf) > expanded.room;
      bar.toggleAttribute("data-desk-compact", compact);
      let noRoom: string[] = [];
      if (compact) {
        const { room, widthOf } = measure();
        const tabs = children.filter(isTab).map(part => {
          const selected = part.dataset.active !== undefined;
          return { id: part.dataset.deskTab!, selected, width: selected ? Math.min(widthOf(part), SELECTED_TAB_ROOM) : widthOf(part) };
        });
        noRoom = tabsToTuck(tabs, room - sum(children.filter(part => !isTab(part) && !isMore(part)), widthOf), sum(children.filter(isMore), widthOf));
      }
      bar.removeAttribute("data-desk-measuring");
      bar.toggleAttribute("data-desk-crowded", noRoom.length > 0);
      tuck(noRoom);
      setTucked(current => current.length === noRoom.length && current.every((id, index) => id === noRoom[index]) ? current : noRoom);
    };
    const resize = new ResizeObserver(fit);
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
  return tucked;
}

const DeskSlot = memo(function DeskSlot({
  at, entries, active, maximized, desk, words, pin, historyHasNew, tabBar, body, reading, badge,
}: SlotContent & {
  at: Slot; entries: Entry[]; active: Entry; maximized: boolean; pin?: ReactNode;
  desk: string; words: TabWords; historyHasNew: boolean;
  tabBar: ReturnType<typeof useDeskTabControls>["tabBar"];
}) {
  const { t } = useTranslation("ui");
  const stableEntries = useShallow((next: Entry[]) => next)(entries);
  const activate = useCallback((entry: Entry) => activateDeskTab(desk, entry), [desk]);
  const close = useCallback((entry: Entry) => closeDeskTab(desk, entry), [desk]);
  const bar = useRef<HTMLDivElement>(null);
  const tucked = useCompactDeskTabs(bar);
  const describe = useTabPresentation(desk, words.checklist, words.deliverables, words.deliverableEntities);
  const label = t(columnOf(at) === "right" ? "inbox.tabs.rightLabel" : "inbox.tabs.label");
  const maxLabel = t(maximized ? "inbox.tabs.restore" : "inbox.tabs.maximize");
  // The slot names the pane everything opened in it lays out on: the right column's, or the one read in.
  return <section data-desk-slot={at} data-inbox-center-pane className={cn(deskColumnClass, "overflow-hidden", columnOf(at) === "right" ? "pane-side" : "pane-read")} aria-label={label}>
    <div ref={bar} data-inbox-tabbar role="tablist" aria-label={label} className="relative flex flex-none select-none" {...tabBar}>
      <TabMarker place scope={desk} current={SHOWN_ITEM_TAB} />
      <OpenItemTabs task={desk} {...words} entries={stableEntries} selected={active.id}
        historyHasNew={historyHasNew} activate={activate} close={close} />
      <TuckedTabs entries={stableEntries.filter(entry => tucked.includes(entry.id))} describe={describe} activate={activate} />
      {!isFaceDesk(desk) && <AddTab task={desk} at={at} />}
      <div data-desk-tab-actions className={cn("ms-auto flex flex-none items-center [[data-desk-compact]>&>button]:w-(--layout-ctrl-sm-h)", HEAD_MARK_GAP)}>
        {badge}
        <Button type="button" variant="quiet" size="icon" data-desk-maximize aria-label={maxLabel} aria-pressed={maximized}
          onClick={() => toggleDeskMaximize(at)} {...inboxTip(maxLabel)}>
          <Icon name={maximized ? "minimize" : "maximize"} className="size-4" />
        </Button>
        {pin}
      </div>
      {reading}
    </div>
    <div data-desk-body className={deskColumnClass}>{body}</div>
  </section>;
});

function DeskStrip({ task, entries, words, open, expanded }: {
  task: string; entries: Entry[]; words: TabWords; expanded: boolean;
  open: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const describe = useTabPresentation(task, words.checklist, words.deliverables, words.deliverableEntities);
  return entries.map(entry => <DeskStripTab key={entry.id} task={task} entry={entry} describe={describe} open={open} expanded={expanded} />);
}

function DeskStripTab({ task, entry, describe, open, expanded }: {
  task: string; entry: Entry; describe: ReturnType<typeof useTabPresentation>; expanded: boolean;
  open: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const { name, accessibleName, icon, tip } = usePresentedTab(entry.ref, describe);
  return <Button type="button" variant="quiet" size="icon" data-desk-strip-tab={entry.id}
    aria-label={accessibleName ?? name} aria-controls="inbox-right-panel" aria-expanded={expanded} tabIndex={expanded ? -1 : undefined}
    {...inboxTip(tip, "left")} onClick={event => { activateDeskTab(task, entry); open(event); }}>
    <Icon name={icon} />
  </Button>;
}
