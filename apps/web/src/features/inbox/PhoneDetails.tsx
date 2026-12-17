import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TAB, TabMarker } from "@/components/ui/tabs";
import type { Task } from "@/data/types";
import { CHECK_MARK } from "@/features/reader/turns/Checklist";
import { useViewStore } from "@/state/view-store";
import { EntryFace } from "../reader/EntryFace";
import type { ReaderInline } from "../reader/Reader";
import { TurnWordsScope } from "../reader/turns/task-facts";
import { useInboxTabEscape } from "./TaskTabs";
import { PhoneItemPanels } from "./PhoneItemPanels";
import { usePhonePanel, usePhoneTabs } from "./phone-tabs";
import { cardLabel, hasRightContent, stripButtonLabel, useWidgets, Widgets } from "./RightPanel";
import { useSideTaskData } from "./side-shared";
import { showInboxHistory, type InboxTab } from "./state";
import { openCatalogAt, useCheckCatalog } from "@/state/check-catalog";
import { tabAddress, tabOwner } from "./tab-kinds";
import "./phone-details.css";

const neverArrived = () => false;

/** Keeps the detail sheet in place while item panels are over it. */
export function usePhoneReaderInline(): ReaderInline {
  const selected = useViewStore(state => state.selected);
  const open = useViewStore(state => state.reader.open);
  const summary = useViewStore(state => state.reader.summary);
  const foldFlow = useRef<HTMLDivElement>(null);
  const panel = usePhonePanel();
  const panelTask = panel && selected ? tabOwner(selected, panel) : null;
  const catalogOverPanel = useCheckCatalog(state => !!openCatalogAt(state.place, panelTask));
  useLayoutEffect(() => {
    if (open && selected && panel) usePhoneTabs.getState().show(selected, panel);
  }, [open, selected, panel]);
  const detailsOpen = open && summary && !!selected;
  const place = detailsOpen ? "details" : null;
  const onChange = useCallback((show: boolean) => {
    if (useViewStore.getState().reader.pane !== "task") showInboxHistory();
    useViewStore.getState().setReaderSummary(show);
  }, []);
  return useMemo(() => ({
    place,
    pane: "task",
    handlesUrlView: !!(selected && panel && tabAddress(selected, panel).view),
    itemOpen: !!panel,
    catalogOverPanel,
    foldFlow: detailsOpen ? foldFlow : undefined,
    render: (task, _pane, reading) => (
      <PhoneDetails task={task} open={detailsOpen && task.id === selected} reading={reading}
        foldFlow={foldFlow} panel={task.id === selected ? panel : null} onChange={onChange} />
    ),
  }), [place, detailsOpen, selected, panel, catalogOverPanel, onChange]);
}

export function PhoneDetails({ task, open, panel, onChange, foldFlow, reading }: {
  task: Task; open: boolean; panel: InboxTab | null; onChange: (open: boolean) => void;
  foldFlow: RefObject<HTMLDivElement | null>;
  /** The task's reading line (Reader's TaskReadingLine) while Overview replaces History under the tab row. */
  reading?: ReactNode;
}) {
  const { t } = useTranslation("ui");
  const { t: reader } = useTranslation("reader");
  const data = { ...useSideTaskData(), task };
  const { widgets, checklist, loading, turns, hasOlderTurns, loadOlderTurns, loadingOlderTurns } = useWidgets(data);
  const loadOlder = useCallback(() => { void loadOlderTurns(); }, [loadOlderTurns]);
  const [visitedFor, setVisitedFor] = useState<string | null>(null);
  const visited = open || visitedFor === task.id;
  useEffect(() => {
    if (open && visitedFor !== task.id) setVisitedFor(task.id);
  }, [open, task.id, visitedFor]);

  const history = !open;
  useInboxTabEscape(!history && !panel, () => onChange(false));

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

  return <div data-phone-details data-inbox-controls data-phone-reading={open ? "inline" : undefined}>
    <div data-phone-nav>
      <div data-reader-entries data-phone-tabbar>
        <TabMarker key={task.id} current='[data-phone-tab][aria-current="page"]' />
        <button type="button" data-reader-entry="task" data-phone-tab data-inbox-tab="history" data-active={history || undefined} className={TAB} aria-current={history ? "page" : undefined}
          onClick={() => onChange(false)}>
          <EntryFace icon="history" label={t("inbox.history")} />
        </button>
        <button type="button" data-phone-switch data-phone-tab data-inbox-tab="details" data-active={open || undefined} className={TAB} aria-current={open ? "page" : undefined}
          onClick={() => { if (!open) onChange(true); }}>
          <EntryFace icon="sidebar" label={t("inbox.side")} />
        </button>
        {history && summaryItems.length > 0 ? (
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
    <PhoneItemPanels key={task.id} data={data} tab={panel} checklist={checklist} overview={open} />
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
