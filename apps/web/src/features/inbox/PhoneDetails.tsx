import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TAB, TabMarker } from "@/components/ui/tabs";
import type { Task } from "@/data/types";
import { CHECK_MARK } from "@/features/reader/turns/Checklist";
import { useScrollMore } from "@/lib/scroll-more";
import { useViewStore, type ReaderPane } from "@/state/view-store";
import { EntryFace } from "../reader/EntryFace";
import type { ReaderInline } from "../reader/Reader";
import { TurnWordsScope } from "../reader/turns/task-facts";
import { countOpenTabs, ItemTab, OpenItemTabs, OpenTaskTabBody, SHOWN_ITEM_TAB, useInboxTabEscape, useInboxTabFocus } from "./TaskTabs";
import { stripButtonLabel, useWidgets, Widgets } from "./RightPanel";
import { useSideTaskData } from "./side-shared";
import { showInboxHistory, tabFromView, useInboxStore, useTaskTabs, type InboxTab } from "./state";
import { expandMobileSheetIfNarrow } from "@/features/reader/stage-navigation";
import "./phone-details.css";

/** Owns the phone sheet's inline details/item state and passes its surface into Reader without creating a reader → inbox cycle. */
export function usePhoneReaderInline(): ReaderInline {
  const selected = useViewStore(state => state.selected);
  const open = useViewStore(state => state.reader.open);
  const pane = useViewStore(state => state.reader.pane);
  const target = useViewStore(state => state.view);
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  const activeTab = useMemo(() => tabFromView(selected ?? undefined, pane, target), [selected, pane, target]);
  useEffect(() => {
    if (detailsFor && (!open || selected !== detailsFor || activeTab || pane !== "task")) setDetailsFor(null);
  }, [detailsFor, open, selected, activeTab, pane]);
  const detailsOpen = open && !!detailsFor && detailsFor === selected && !activeTab && pane === "task";
  const handlesUrlView = !!activeTab && activeTab.kind !== "page";
  const place = detailsOpen ? "details" : handlesUrlView ? target : null;
  const onChange = useCallback((taskId: string, show: boolean) => {
    setDetailsFor(show ? taskId : null);
    if (show) expandMobileSheetIfNarrow();
    const { reader, view } = useViewStore.getState();
    if (reader.pane !== "task" || tabFromView(taskId, reader.pane, view)) {
      showInboxHistory();
    }
  }, []);
  return useMemo(() => ({
    place,
    handlesUrlView,
    render: (task, currentPane) => (
      <PhoneDetails
        task={task}
        pane={currentPane}
        open={detailsOpen && detailsFor === task.id}
        activeTab={task.id === selected && currentPane === pane ? activeTab : tabFromView(task.id, currentPane, target)}
        onChange={show => onChange(task.id, show)}
      />
    ),
  }), [place, handlesUrlView, detailsOpen, detailsFor, selected, pane, activeTab, target, onChange]);
}

export function PhoneDetails({ task, pane, open, activeTab, onChange }: {
  task: Task; pane: ReaderPane; open: boolean; activeTab: InboxTab | null; onChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("ui");
  const { t: reader } = useTranslation("reader");
  const filesName = reader("entries.files");
  const data = { ...useSideTaskData(), task };
  const { widgets, checklist, loading } = useWidgets(data);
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
  const activeTabId = activeTab?.id ?? null;
  useEffect(() => {
    if (open || activeTabId) expandMobileSheetIfNarrow();
  }, [open, activeTabId]);

  const files = widgets.find(card => card.key === "artifacts");
  const history = !open && !activeTab && pane === "task";
  const openItemCount = countOpenTabs(tabs, activeTab) + (pane === "files" ? 1 : 0);
  const hasItemTabs = openItemCount > 0;
  const activeTabKey = open ? "details" : pane === "files" ? "files" : activeTab?.id ?? null;

  useInboxTabEscape(!history, () => onChange(false));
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
      case "running":
        return (
          <span data-figure="running" data-tone="working">
            <span data-phone-running-mark aria-hidden="true" className="motion-safe:animate-pulse" />
            <span>{t("inbox.widgets.card.running")} {brief.value}</span>
          </span>
        );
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
            <span>{t(`inbox.widgets.card.${card.key}`)} {brief.value}</span>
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
                {pane === "files" && (
                  <ItemTab kind="files" icon="folder" name={filesName} active
                    onClose={() => showInboxHistory()} />
                )}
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
                <Fragment key={entry.card.key}>
                  {idx > 0 && <span data-phone-figure-sep>·</span>}
                  {renderSummaryItem(entry)}
                </Fragment>
              ))}
            </span>
          </button>
        ) : null}
      </div>
    </div>
    {activeTab && activeTab.kind !== "page" && (
      <div data-phone-item>
        <OpenTaskTabBody {...data} activeTab={activeTab}
          sourceByPath={Object.fromEntries(
            Object.entries(sourceByKey)
              .filter(([key]) => key.startsWith(`${task.id}:`))
              .map(([key, value]) => [key.slice(task.id.length + 1), value]),
          )}
          onShowSource={(path, next) => setSourceByKey(prev => ({ ...prev, [`${task.id}:${path}`]: next }))} />
      </div>
    )}
    {visited && <TurnWordsScope>
      <div data-widget-right hidden={!open} aria-busy={loading}>
        {loading && widgets.length === 0 ? (
          <div data-phone-skeleton><RegionSkeleton shape="rows" /></div>
        ) : widgets.length === 0 && !data.detail?.files.length ? (
          <p data-widget-empty className="m-0">{t("inbox.widgets.nothing")}</p>
        ) : (
          <>
            <Widgets {...data} widgets={widgets} checklist={checklist} arrived={() => false} phone />
            {!files && !!data.detail?.files.length && (
              <button type="button" data-phone-link data-reader-entry="files" onClick={() => useViewStore.getState().setReaderPane("files")}>
                <Icon name="folder" /><span>{filesName}</span><Icon name="right" />
              </button>
            )}
          </>
        )}
      </div>
    </TurnWordsScope>}
  </div>;
}
