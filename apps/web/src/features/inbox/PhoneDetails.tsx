import { Fragment, useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TAB } from "@/components/ui/tabs";
import type { Task } from "@/data/types";
import { CHECK_MARK } from "@/features/reader/turns/Checklist";
import { useScrollMore } from "@/lib/scroll-more";
import { useViewStore, type ReaderPane } from "@/state/view-store";
import { EntryFace } from "../reader/EntryFace";
import { TurnWordsScope } from "../reader/turns/task-facts";
import { OpenItemTabs, OpenTaskTabBody } from "./TaskTabs";
import { stripButtonLabel, useWidgets, Widgets } from "./RightPanel";
import { useSideTaskData } from "./side-shared";
import { useInboxStore, useTaskTabs, type InboxTab } from "./state";
import "./phone-details.css";

type Page = Exclude<ReaderPane, "task">;

export function PhoneDetails({ task, pane, open, activeTab, onChange }: {
  task: Task; pane: ReaderPane; open: boolean; activeTab: InboxTab | null; onChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("ui");
  const { t: reader } = useTranslation("reader");
  const names = { files: reader("entries.files"), stats: t("inbox.widgets.card.stats"), about: reader("entries.context") };
  const data = { ...useSideTaskData(), task };
  const { widgets, checklist, loading } = useWidgets(data);
  const tabs = useTaskTabs(task.id);
  const [sourceByKey, setSourceByKey] = useState<Record<string, boolean>>({});
  const [itemStrip, setItemStrip] = useState<HTMLDivElement | null>(null);
  const more = useScrollMore(itemStrip);
  // Keep expanded lists in place when the user returns from a tab within the same task.
  const [visitedFor, setVisitedFor] = useState<string | null>(null);
  const visited = open || visitedFor === task.id;
  useEffect(() => {
    if (open && visitedFor !== task.id) setVisitedFor(task.id);
  }, [open, task.id, visitedFor]);
  useEffect(() => {
    if (activeTab) useInboxStore.getState().recordTab(task.id, activeTab, activeTab.id);
  }, [activeTab, task.id]);

  const files = widgets.find(card => card.key === "artifacts");
  const history = !open && !activeTab && pane === "task";
  const openItemCount = (activeTab && !tabs.some(tab => tab.id === activeTab.id) ? tabs.length + 1 : tabs.length) + (pane === "files" ? 1 : 0);
  const hasItemTabs = openItemCount > 0;

  // Keep History and Task details anchored on the left; scroll only the opened-item strip so the active tab is never clipped.
  const activeKey = `${task.id}:${open ? "details" : pane === "files" ? "files" : activeTab ? activeTab.id : "history"}`;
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

  const pageLink = (page: Page, icon: IconName) =>
    <button type="button" data-phone-link data-reader-entry={page} onClick={() => useViewStore.getState().setReaderPane(page)}>
      <Icon name={icon} /><span>{names[page]}</span><Icon name="right" />
    </button>;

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

  return <div data-phone-details data-phone-reading={history ? undefined : pane === "task" ? "inline" : "page"}>
    <div data-phone-nav>
      <div data-reader-entries data-phone-tabbar>
        <button type="button" data-reader-entry="task" data-phone-tab className={TAB} aria-current={history ? "page" : undefined}
          onClick={() => onChange(false)}>
          <EntryFace icon="history" label={t("inbox.history")} />
        </button>
        <button type="button" data-phone-switch data-phone-tab className={TAB} aria-current={open ? "page" : undefined}
          onClick={() => { if (!open) onChange(true); }}>
          <EntryFace icon="sidebar" label={t("inbox.side")} />
        </button>
        {hasItemTabs ? (
          <>
            <span data-phone-tab-sep aria-hidden="true" />
            <div ref={setItemStrip} data-phone-item-strip data-more={more} className="scroll-more-x">
              <div data-phone-item-tabs role="tablist" aria-label={t("inbox.tabs.label")} data-count={openItemCount > 1 ? "many" : "one"}>
                <OpenItemTabs task={task} tabs={tabs} checklist={checklist} deliverables={data.deliverables} activeTab={activeTab} />
                {pane === "files" && (
                  <div data-inbox-tab="files" data-active="" className="relative flex min-w-0 items-center">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={true}
                      className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-(--inbox-sp-1) pe-(--inbox-sp-1) text-left"
                    >
                      <Icon name="folder" className="size-(--inbox-list-icon) text-muted" />
                      <span className="min-w-0 truncate">{names.files}</span>
                    </button>
                    <button
                      type="button"
                      data-inbox-tab-close
                      aria-label={t("inbox.tabs.close", { name: names.files })}
                      onClick={() => useViewStore.getState().setReaderPane("task")}
                      className="flex flex-none cursor-pointer items-center justify-center"
                    >
                      <Icon name="close" className="size-(--inbox-sp-3)" />
                    </button>
                  </div>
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
    {activeTab && activeTab.kind !== "page" && <div data-phone-item data-inbox-center-pane>
      <OpenTaskTabBody {...data} activeTab={activeTab}
        sourceByPath={Object.fromEntries(
          Object.entries(sourceByKey)
            .filter(([key]) => key.startsWith(`${task.id}:`))
            .map(([key, value]) => [key.slice(task.id.length + 1), value]),
        )}
        onShowSource={(path, next) => setSourceByKey(prev => ({ ...prev, [`${task.id}:${path}`]: next }))} />
    </div>}
    {visited && <TurnWordsScope>
      <div data-widget-right hidden={!open} aria-busy={loading}>
        {loading && widgets.length === 0 ? (
          <div data-phone-skeleton><RegionSkeleton shape="rows" /></div>
        ) : widgets.length === 0 && !data.detail?.files.length ? (
          <p data-widget-empty className="m-0">{t("inbox.widgets.nothing")}</p>
        ) : (
          <>
            <Widgets {...data} widgets={widgets} checklist={checklist} arrived={() => false} phone />
            {!files && !!data.detail?.files.length && pageLink("files", "folder")}
          </>
        )}
      </div>
    </TurnWordsScope>}
  </div>;
}
