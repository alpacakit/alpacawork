import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TAB, TabMarker } from "@/components/ui/tabs";
import type { Task } from "@/data/types";
import { deliverableViewOf } from "@/domain/viewer-target";
import { DeliverableStage } from "@/features/reader/DeliverableStage";
import { CHECK_MARK } from "@/features/reader/turns/Checklist";
import { PhoneViewerSheet } from "@/features/reader/viewer/Viewer";
import { useScrollMore } from "@/lib/scroll-more";
import { openTaskLink } from "@/state/bootstrap";
import { closeView } from "@/state/history-step";
import { useViewStore, type ReaderPane } from "@/state/view-store";
import { EntryFace } from "../reader/EntryFace";
import type { ReaderInline } from "../reader/Reader";
import { TurnWordsScope } from "../reader/turns/task-facts";
import { countOpenTabs, OpenItemTabs, OpenTaskTabBody, SHOWN_ITEM_TAB, showsInlineItemBody, useInboxTabEscape, useInboxTabFocus } from "./TaskTabs";
import { cardLabel, hasRightContent, stripButtonLabel, useWidgets, Widgets } from "./RightPanel";
import { useSideTaskData } from "./side-shared";
import { expandMobileSheetIfNarrow, showInboxHistory, tabFromView, useInboxStore, useTaskTabs, type InboxTab } from "./state";
import "./phone-details.css";

const neverArrived = () => false;

const readingNonHistory = (open: boolean, activeTab: InboxTab | null, pane: ReaderPane) => open || !!activeTab || pane !== "task";
const isPhoneSheetTab = (tab: InboxTab | null): tab is Extract<InboxTab, { kind: "deliverable" }> => tab?.kind === "deliverable";

/** Owns the phone sheet's inline details/item state and passes its surface into Reader without creating a reader → inbox cycle. */
export function usePhoneReaderInline(): ReaderInline {
  const selected = useViewStore(state => state.selected);
  const open = useViewStore(state => state.reader.open);
  const pane = useViewStore(state => state.reader.pane);
  const target = useViewStore(state => state.view);
  // Kept when another task opens (view-store's `keptSummary`); a tab opened over it is shown instead, and closing it comes back here.
  const summary = useViewStore(state => state.reader.summary);
  const foldFlow = useRef<HTMLDivElement>(null);
  const activeTab = useMemo(() => tabFromView(selected ?? undefined, pane, target), [selected, pane, target]);
  const sheetOverlay = isPhoneSheetTab(activeTab);
  // Keep History (or Details) mounted untouched underneath when a full-screen deliverable sheet covers the viewport,
  // so closing the sheet returns to the exact prior scroll pixel.
  const detailsOpen = open && summary && !!selected && (!activeTab || sheetOverlay) && pane === "task";
  const handlesUrlView = showsInlineItemBody(activeTab);
  const place = detailsOpen ? "details" : handlesUrlView && !sheetOverlay ? target : null;
  const onChange = useCallback((taskId: string, show: boolean) => {
    const { reader, view, setReaderSummary } = useViewStore.getState();
    if (reader.pane !== "task" || tabFromView(taskId, reader.pane, view)) {
      showInboxHistory();
    }
    setReaderSummary(show);
  }, []);
  return useMemo(() => ({
    place,
    handlesUrlView,
    foldFlow: detailsOpen ? foldFlow : undefined,
    render: (task, currentPane, reading) => (
      <PhoneDetails
        task={task}
        pane={currentPane}
        reading={reading}
        open={detailsOpen && selected === task.id}
        foldFlow={foldFlow}
        activeTab={task.id === selected && currentPane === pane ? activeTab : tabFromView(task.id, currentPane, target)}
        onChange={show => onChange(task.id, show)}
      />
    ),
  }), [place, handlesUrlView, detailsOpen, selected, pane, activeTab, target, onChange]);
}

export function PhoneDetails({ task, pane, open, activeTab, onChange, foldFlow, reading }: {
  task: Task; pane: ReaderPane; open: boolean; activeTab: InboxTab | null; onChange: (open: boolean) => void;
  foldFlow: RefObject<HTMLDivElement | null>;
  /** The task's reading line (Reader's TaskReadingLine) while the details or an item replace History under the tab row. */
  reading?: ReactNode;
}) {
  const { t } = useTranslation("ui");
  const { t: reader } = useTranslation("reader");
  const data = { ...useSideTaskData(), task };
  const { widgets, checklist, loading, turns, hasOlderTurns, loadOlderTurns, loadingOlderTurns } = useWidgets(data);
  const loadOlder = useCallback(() => { void loadOlderTurns(); }, [loadOlderTurns]);
  const tabs = useTaskTabs(task.id);
  const [sourceByKey, setSourceByKey] = useState<Record<string, boolean>>({});
  const [itemStrip, setItemStrip] = useState<HTMLDivElement | null>(null);
  const tabbarRef = useRef<HTMLDivElement>(null);
  const more = useScrollMore(itemStrip);
  // Keep expanded lists in place when the user returns from a tab within the same task.
  const [visitedFor, setVisitedFor] = useState<string | null>(null);
  const visited = open || visitedFor === task.id;
  useEffect(() => {
    if (open && visitedFor !== task.id) setVisitedFor(task.id);
  }, [open, task.id, visitedFor]);
  useEffect(() => {
    if (activeTab) useInboxStore.getState().recordTab(task.id, activeTab);
  }, [activeTab, task.id]);
  const sheetDeliverable = isPhoneSheetTab(activeTab) ? activeTab : null;
  const inlineTab = activeTab && !sheetDeliverable && showsInlineItemBody(activeTab) ? activeTab : null;
  const stageId = activeTab?.kind === "automation" || activeTab?.kind === "checklist" ? activeTab.id : null;
  useEffect(() => {
    if (stageId) expandMobileSheetIfNarrow();
  }, [stageId]);

  const history = !readingNonHistory(open, inlineTab, pane);
  const openItemCount = countOpenTabs(tabs, activeTab);
  const hasItemTabs = openItemCount > 0;
  const activeTabKey = open ? "details" : activeTab?.id ?? null;

  useInboxTabEscape(!history && !sheetDeliverable, () => onChange(false));
  useInboxTabFocus(tabbarRef, task.id, activeTabKey, openItemCount);

  // Keep History and Task details anchored on the left; scroll only the opened-item strip so the active tab is never clipped.
  const activeKey = `${task.id}:${activeTabKey ?? "history"}`;
  useLayoutEffect(() => {
    if (!itemStrip) return;
    if (history || open) {
      if (itemStrip.scrollLeft !== 0) itemStrip.scrollTo({ left: 0, behavior: "auto" });
      return;
    }
    const activeEl = itemStrip.querySelector<HTMLElement>("[data-inbox-tab][data-active]");
    if (!activeEl) return;
    const maxScroll = Math.max(0, itemStrip.scrollWidth - itemStrip.clientWidth);
    if (maxScroll <= 0) return;

    const stripRect = itemStrip.getBoundingClientRect();
    const activeLeft = activeEl.getBoundingClientRect().left - stripRect.left + itemStrip.scrollLeft;
    const activeWidth = activeEl.getBoundingClientRect().width;
    let target: number;
    if (!activeEl.previousElementSibling) {
      target = 0;
    } else if (!activeEl.nextElementSibling) {
      target = maxScroll;
    } else {
      target = activeLeft + activeWidth / 2 - itemStrip.clientWidth / 2;
    }
    const clamped = Math.min(maxScroll, Math.max(0, Math.round(target)));
    if (Math.abs(itemStrip.scrollLeft - clamped) > 1) {
      itemStrip.scrollTo({ left: clamped, behavior: "auto" });
    }
  }, [itemStrip, activeKey, history, open, openItemCount]);

  // Top two scannable summaries in desktop order (plus dependencies when no second brief exists), always labelled in words.
  const summaryItems = widgets
    .flatMap(card => {
      if (card.brief) return [{ card, brief: card.brief }];
      if (card.key === "dependencies" && card.count) {
        return [{ card, brief: { value: card.count > 99 ? "99+" : String(card.count) } }];
      }
      return [];
    })
    .slice(0, 2);

  const summaryText = summaryItems.map(({ card, brief }) =>
    card.key === "dependencies"
      ? `${reader("entries.dependencies")} ${brief.value}`
      : stripButtonLabel(card, t),
  ).join(" · ");

  const renderSummaryItem = (entry: (typeof summaryItems)[number]) => {
    const { card, brief } = entry;
    switch (card.key) {
      case "checklist":
        return (
          <span data-figure="checklist" data-tone={brief.tone}>
            <Icon name={brief.tone === "ng" ? CHECK_MARK.ng : "checks"} />
            <span>{t("inbox.right.ok", { n: brief.value })}</span>
            {brief.ng ? <strong>{t("inbox.right.ng", { n: brief.ng })}</strong> : null}
          </span>
        );
      case "family":
        return (
          <span data-figure="family" data-tone={brief.tone}>
            <span>{card.progress ? t("inbox.widgets.children", { done: card.progress.done, n: card.progress.total }) : brief.value}</span>
          </span>
        );
      case "dependencies":
        return (
          <span data-figure="dependencies">
            <span>{reader("entries.dependencies")} {brief.value}</span>
          </span>
        );
      default:
        return (
          <span data-figure={card.key} data-tone={brief.tone}>
            <span>{cardLabel(card.key, t)} {brief.value}</span>
          </span>
        );
    }
  };

  return <div data-phone-details data-inbox-controls data-phone-reading={history ? undefined : pane === "task" ? "inline" : "page"}>
    <div data-phone-nav>
      <div ref={tabbarRef} data-reader-entries data-phone-tabbar>
        {/* The anchored pair and the scrolling strip are two rows, each with its own mark: one cannot follow the other's scroll. */}
        <TabMarker key={task.id} current='[data-phone-tab][aria-current="page"]' />
        <button type="button" data-reader-entry="task" data-phone-tab data-inbox-tab="history" data-active={history || undefined} className={TAB} aria-current={history ? "page" : undefined}
          onClick={() => onChange(false)}>
          <EntryFace icon="history" label={t("inbox.history")} />
        </button>
        <button type="button" data-phone-switch data-phone-tab data-inbox-tab="details" data-active={open || undefined} className={TAB} aria-current={open ? "page" : undefined}
          onClick={() => { if (!open) onChange(true); }}>
          <EntryFace icon="sidebar" label={t("inbox.side")} />
        </button>
        {hasItemTabs ? (
          <>
            <span data-phone-tab-sep aria-hidden="true" />
            <div ref={setItemStrip} data-phone-item-strip data-more={more} className="scroll-more-x">
              <div data-phone-item-tabs role="tablist" aria-label={t("inbox.tabs.label")} data-count={openItemCount > 1 ? "many" : "one"}>
                <TabMarker key={task.id} current={SHOWN_ITEM_TAB} />
                <OpenItemTabs task={task} tabs={tabs} checklist={checklist} deliverables={data.deliverables} deliverableEntities={data.deliverableEntities} activeTab={activeTab} />
              </div>
            </div>
          </>
        ) : history && summaryItems.length > 0 ? (
          <button
            type="button"
            data-phone-summary
            aria-label={`${t("inbox.side")} · ${summaryText}`}
            onClick={() => onChange(true)}
          >
            <span data-phone-figures aria-hidden="true">
              {summaryItems.map((entry, idx) => (
                <span key={entry.card.key} data-phone-figure-entry>
                  {idx > 0 && <span data-phone-figure-sep>·</span>}
                  {renderSummaryItem(entry)}
                </span>
              ))}
            </span>
          </button>
        ) : null}
      </div>
      {reading}
    </div>
    {inlineTab && (
      <div data-phone-item>
        <OpenTaskTabBody {...data} activeTab={inlineTab}
          sourceByPath={Object.fromEntries(
            Object.entries(sourceByKey)
              .filter(([key]) => key.startsWith(`${task.id}:`))
              .map(([key, value]) => [key.slice(task.id.length + 1), value]),
          )}
          onShowSource={(path, next) => setSourceByKey(prev => ({ ...prev, [`${task.id}:${path}`]: next }))} />
      </div>
    )}
    {sheetDeliverable && (
      <PhoneViewerSheet
        data-inbox="sheet"
        data-deliverable-sheet={sheetDeliverable.deliverableId}
      >
        <DeliverableStage
          key={sheetDeliverable.deliverableId}
          target={{ kind: "deliverable", id: sheetDeliverable.deliverableId, ...deliverableViewOf(sheetDeliverable) }}
          onFollow={openTaskLink}
          presentation="sheet"
          onClose={closeView}
        />
      </PhoneViewerSheet>
    )}
    {visited && <TurnWordsScope>
      <div data-phone-fold-view hidden={!open}>
        <div ref={foldFlow} data-widget-right aria-busy={loading}>
          {loading && widgets.length === 0 ? (
            <>
              <div data-phone-skeleton><RegionSkeleton shape="overviewPrimary" /></div>
              <div data-phone-skeleton><RegionSkeleton shape="overviewSecondary" /></div>
            </>
          ) : !hasRightContent(widgets, data.detail) ? (
            <p data-widget-empty className="m-0">{t("inbox.widgets.nothing")}</p>
          ) : (
            <Widgets
              key={data.task.id}
              task={data.task}
              detail={data.detail}
              shelves={data.shelves}
              index={data.index}
              lists={data.lists}
              widgets={widgets}
              checklist={checklist}
              turns={turns}
              hasOlderTurns={hasOlderTurns}
              loadOlderTurns={loadOlder}
              loadingOlderTurns={loadingOlderTurns}
              arrived={neverArrived}
              phone
            />
          )}
        </div>
      </div>
    </TurnWordsScope>}
  </div>;
}
