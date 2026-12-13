import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { historyCursor } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { TabMarker } from "@/components/ui/tabs";
import { TaskId } from "@/components/ui/task-id";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { CheckCatalogLayer } from "@/features/checks/CheckCatalog";
import { useCheckCatalog } from "@/state/check-catalog";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { ReaderBack } from "@/features/reader/ReaderHeader";
import { useSideTaskData } from "./side-shared";
import { countOpenTabs, OpenItemTabs, OpenTaskTabBody, SHOWN_ITEM_TAB, useInboxTabEscape, useInboxTabFocus } from "./TaskTabs";
import { InboxReader } from "./InboxReader";
import {
  showInboxHistory,
  tabFromView,
  type InboxTab,
  useInboxStore,
  useTaskTabs,
} from "./state";
import { IconTip } from "./ui/tooltip";

/** Keeps the History tab mounted at one tree position so empty -> open and tab switches never remount Reader. */
export function InboxCenterWorkspace() {
  const { t } = useTranslation("ui");
  const readerOpen = useViewStore((state) => state.reader.open);
  const pane = useViewStore((state) => state.reader.pane);
  const view = useViewStore((state) => state.view);
  const { task, detail, deliverables } = useSideTaskData();
  const openTask = readerOpen && task ? task : null;
  const tabs = useTaskTabs(openTask?.id);
  const catalogOpen = useCheckCatalog(state => !!openTask && state.place?.task === openTask.id);
  const [sourceByPath, setSourceByPath] = useState<Record<string, boolean>>({});

  const activeTab = useMemo(() => tabFromView(openTask?.id, pane, view), [openTask?.id, pane, view]);
  const isHistory = !activeTab;

  return (
    <section
      data-inbox-center-pane
      data-empty={!openTask || undefined}
      aria-label={t("inbox.tabs.label")}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div className="contents" inert={catalogOpen}>
        {openTask && (
          <OpenTaskChrome
            task={openTask}
            detail={detail}
            deliverables={deliverables}
            tabs={tabs}
            activeTab={activeTab}
          />
        )}

        {/* History stays mounted at one position across empty -> open and tab switches so scroll position, disclosures and Reader never reset. */}
        <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", !isHistory && "hidden")}>
          <InboxReader showUrlViewer={isHistory} />
        </div>

        {/* An opened tab's body is the center's content, as History is: the same scope that keeps the reader's own
            buttons decides their looks here too. Contents, so the body stays the column's own flex item. */}
        {openTask && activeTab && (
          <div data-inbox-center className="contents">
            <OpenTaskTabBody
              task={openTask}
              detail={detail}
              deliverables={deliverables}
              activeTab={activeTab}
              sourceByPath={sourceByPath}
              onShowSource={(path, next) => setSourceByPath((prev) => ({ ...prev, [path]: next }))}
            />
          </div>
        )}
      </div>
      {openTask && <CheckCatalogLayer task={openTask.id} />}
    </section>
  );
}

type OpenTaskData = ReturnType<typeof useSideTaskData>;
type OpenTask = NonNullable<OpenTaskData["task"]>;

function OpenTaskChrome({
  task,
  detail,
  deliverables,
  tabs,
  activeTab,
}: Pick<OpenTaskData, "detail" | "deliverables"> & {
  task: OpenTask;
  tabs: InboxTab[];
  activeTab: InboxTab | null;
}) {
  const { t } = useTranslation("ui");
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistory(root, task.id);
  const lastCheck = history.data?.pages[0]?.checklist;
  const checkRead = useChecklistRead(task.id, lastCheck);
  const checklist = checkRead.data?.checklist;

  const recordTab = useInboxStore((state) => state.recordTab);
  const historySeen = useInboxStore((state) => state.historySeen[task.id]);
  const markHistorySeen = useInboxStore((state) => state.markHistorySeen);
  const tabbarRef = useRef<HTMLDivElement>(null);

  const isHistory = !activeTab;

  // Ensure a URL-opened tab (reload, shared link, browser back/forward, or reader link) appears in the tab bar.
  useEffect(() => {
    if (!activeTab) return;
    recordTab(task.id, activeTab);
  }, [task.id, activeTab, recordTab]);

  // Track History arrivals while the user is reading another tab so the History tab shows a new-arrival dot.
  const latestHistorySig = useMemo(() => {
    const page = history.data?.pages[0];
    if (!page) return undefined;
    const newest = page.events[0] ? historyCursor(page.events[0]) : "";
    return `${page.events.length}:${newest}:${page.checklist ?? ""}`;
  }, [history.data]);

  useEffect(() => {
    if (latestHistorySig === undefined) return;
    if (historySeen === undefined || isHistory) {
      markHistorySeen(task.id, latestHistorySig);
    }
  }, [task, latestHistorySig, historySeen, isHistory, markHistorySeen]);

  const historyHasNew =
    !isHistory &&
    latestHistorySig !== undefined &&
    historySeen !== undefined &&
    historySeen !== latestHistorySig;

  // Esc returns from any File/Checklist/Page tab back to History, and tab close/Esc share one focus path.
  useInboxTabEscape(!isHistory);
  useInboxTabFocus(tabbarRef, task.id, activeTab?.id ?? null, countOpenTabs(tabs, activeTab));

  const openQuestion = detail?.questions.find((q) => q.state === "open");
  const questionText = task.question || openQuestion?.title || "";

  return (
    <>
      {/* Pinned History and up to three item tabs. */}
      <div
        ref={tabbarRef}
        role="tablist"
        aria-label={t("inbox.tabs.label")}
        data-inbox-tabbar
        className="relative flex flex-none select-none"
      >
        {/* A task's row starts with its mark in place; within the task it slides to the tab chosen. */}
        <TabMarker key={task.id} current={`[data-inbox-tab="history"][aria-selected="true"], ${SHOWN_ITEM_TAB}`} />
        {/* Tab #1: Always-pinned History */}
        <button
          type="button"
          role="tab"
          aria-selected={isHistory}
          data-inbox-tab="history"
          data-active={isHistory || undefined}
          onClick={showInboxHistory}
          className="relative flex flex-none cursor-pointer items-center gap-(--inbox-sp-1) whitespace-nowrap"
        >
          <Icon name="history" className="size-(--inbox-list-icon)" />
          <span>{t("inbox.tabs.history")}</span>
          {historyHasNew && (
            <IconTip label={t("inbox.tabs.historyUpdated")}>
              <span data-inbox-new-dot aria-label={t("inbox.tabs.historyUpdated")} />
            </IconTip>
          )}
        </button>

        {/* Item tabs (Files & shared Checklist Detail / Page slots) */}
        <OpenItemTabs task={task} tabs={tabs} checklist={checklist} deliverables={deliverables} activeTab={activeTab} />
      </div>

      {/* The context strip keeps the task and its waiting question in sight. */}
      {!isHistory && (
        <div
          data-inbox-context-strip
          className="flex flex-none items-center gap-(--inbox-sp-2)"
        >
          {(activeTab?.kind === "page" || activeTab?.kind === "files") && <ReaderBack />}
          <TaskId data-reader-task-id id={task.id} className="flex-none font-medium tabular-nums text-muted" />
          <span aria-hidden className="text-soft">·</span>
          {questionText ? (
            <span className="flex min-w-0 flex-1 items-center gap-(--inbox-sp-1)">
              <span className="flex-none font-medium text-turn">{t("inbox.tabs.waitingQuestion")}</span>
              <span className="min-w-0 truncate text-ink">{questionText}</span>
            </span>
          ) : (
            <span className="min-w-0 flex-1 truncate text-muted">{task.title}</span>
          )}
          {historyHasNew && (
            <button
              type="button"
              data-inbox-fresh-badge
              onClick={showInboxHistory}
              className="flex flex-none cursor-pointer items-center gap-(--inbox-sp-1)"
            >
              <span data-inbox-new-dot />
              <span>{t("inbox.tabs.historyUpdated")}</span>
            </button>
          )}
        </div>
      )}
    </>
  );
}
