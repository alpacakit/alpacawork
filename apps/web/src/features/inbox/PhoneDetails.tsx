import { Fragment, useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TAB, TAB_ROW } from "@/components/ui/tabs";
import type { Task } from "@/data/types";
import { CHECK_MARK } from "@/features/reader/turns/Checklist";
import { useScrollMore } from "@/lib/scroll-more";
import { cn } from "@/lib/utils";
import { useViewStore, type ReaderPane } from "@/state/view-store";
import { EntryFace } from "../reader/EntryFace";
import { TurnWordsScope } from "../reader/turns/task-facts";
import { OpenItemTabs, OpenTaskTabBody } from "./TaskTabs";
import { stripButtonLabel, useWidgets, Widgets } from "./RightPanel";
import { useSideTaskData } from "./side-shared";
import { useInboxStore, useTaskTabs, type InboxTab } from "./state";
import "./phone-details.css";

type Page = Exclude<ReaderPane, "task">;

/** Edge fade width of `scroll-more-x` (--spacing(6)) so the active tab stays completely clear of faded edges. */
const FADE_ROOM = 24;
/** Trailing horizontal padding inside `[data-phone-tabbar]` (--inbox-sp-3). */
const BAR_PAD = 12;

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
  const [tabBar, setTabBar] = useState<HTMLDivElement | null>(null);
  const more = useScrollMore(tabBar);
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
  const hasItemTabs = tabs.length > 0 || !!activeTab || pane === "files";

  // Keep open item tabs readable without clipping the rightmost tab name to a few characters.
  const activeKey = `${task.id}:${open ? "details" : pane === "files" ? "files" : activeTab ? activeTab.id : "history"}`;
  useLayoutEffect(() => {
    if (!tabBar) return;
    if (history || open) {
      if (tabBar.scrollLeft !== 0) tabBar.scrollTo({ left: 0, behavior: "auto" });
      return;
    }
    const activeEl = tabBar.querySelector<HTMLElement>("[data-inbox-tab][data-active]");
    if (!activeEl) return;
    const maxScroll = Math.max(0, tabBar.scrollWidth - tabBar.clientWidth);
    if (maxScroll <= 0) return;

    const barRect = tabBar.getBoundingClientRect();
    const leftInBar = (el: HTMLElement) => el.getBoundingClientRect().left - barRect.left + tabBar.scrollLeft;
    const itemsEl = tabBar.querySelector<HTMLElement>("[data-phone-item-tabs]");
    const activeLeft = leftInBar(activeEl);
    const activeWidth = activeEl.getBoundingClientRect().width;

    let target: number;
    if (itemsEl && itemsEl.getBoundingClientRect().width + FADE_ROOM <= tabBar.clientWidth) {
      // All open item tabs fit together: align them cleanly to the right so none is clipped mid-word.
      const itemsRight = leftInBar(itemsEl) + itemsEl.getBoundingClientRect().width + BAR_PAD;
      target = Math.max(0, itemsRight - tabBar.clientWidth);
      target = Math.min(target, Math.max(0, activeLeft - FADE_ROOM));
    } else {
      // Three or more tabs: center the active tab so it stays clear of both edge fades.
      target = activeLeft + activeWidth / 2 - tabBar.clientWidth / 2;
    }
    const clamped = Math.min(maxScroll, Math.max(0, Math.round(target)));
    if (Math.abs(tabBar.scrollLeft - clamped) > 1) {
      tabBar.scrollTo({ left: clamped, behavior: "auto" });
    }
  }, [tabBar, activeKey, history, open, tabs.length]);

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
            <span data-phone-live-dot aria-hidden="true" className="motion-safe:animate-pulse" />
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
      <div ref={setTabBar} data-reader-entries data-phone-tabbar data-more={more} className={cn(TAB_ROW, "scroll-more-x")}>
        <div data-phone-tabbar-inner data-has-items={hasItemTabs || undefined}>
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
              <div data-phone-item-tabs role="tablist" aria-label={t("inbox.tabs.label")}>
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
