import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { historyCursor } from "@alpacawork/contract";
import { Icon, type IconName } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TaskId } from "@/components/ui/task-id";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { formatLogTime } from "@/domain/time";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { HeadTakes } from "@/features/reader/viewer/Viewer";
import { iconForFile, useTabFile } from "./side-preview";
import { labelForFile, useSideTaskData } from "./side-shared";
import { ReaderBack } from "@/features/reader/ReaderHeader";
import { useReaderRestoration } from "@/features/reader/reading-restoration";
import { ContextPage } from "@/features/reader/ReportFeed";
import { TaskStats } from "@/features/reader/turns/TaskStats";
import { TurnWordsScope } from "@/features/reader/turns/task-facts";
import { openTaskLink } from "@/state/bootstrap";
import { InboxReader } from "./InboxReader";
import { CHECK_MARK, CHECK_TONE } from "@/features/reader/turns/Checklist";
import { ChecklistDetailTab, orderedCheckItems } from "./ChecklistDetailTab";
import {
  activateInboxTab,
  closeInboxTab,
  openInboxCheck,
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
  const [sourceByPath, setSourceByPath] = useState<Record<string, boolean>>({});

  const activeTab = useMemo(() => tabFromView(openTask?.id, pane, view), [openTask?.id, pane, view]);
  const isHistory = !activeTab;

  return (
    <section
      data-inbox-center-pane
      data-empty={!openTask || undefined}
      aria-label={t("inbox.tabs.label")}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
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
      <div
        data-inbox-history-host
        className={cn("flex min-h-0 min-w-0 flex-1 flex-col", !isHistory && "hidden")}
      >
        <InboxReader showUrlViewer={isHistory} />
      </div>

      {openTask && activeTab && (
        <OpenTaskTabBody
          task={openTask}
          detail={detail}
          deliverables={deliverables}
          activeTab={activeTab}
          sourceByPath={sourceByPath}
          onShowSource={(path, next) => setSourceByPath((prev) => ({ ...prev, [path]: next }))}
        />
      )}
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

  const isHistory = !activeTab;

  // Ensure a URL-opened tab (reload, shared link, browser back/forward, or reader link) appears in the tab bar.
  useEffect(() => {
    if (!activeTab) return;
    recordTab(task.id, activeTab, activeTab.id);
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

  // Esc returns from a File/Checklist/Page tab back to History (before closing the reader).
  useEscapeLayer(!isHistory, ESCAPE_LAYER.coordinator - 5, (event) => {
    const inComposer = event.target instanceof Element && !!event.target.closest("[data-one-input-area]");
    if (inComposer) return false;
    showInboxHistory();
    return true;
  });

  // Fast map of check items by ID for tab titles & status icons.
  const checkById = useMemo(() => {
    const map = new Map<string, { text: string; status: "ok" | "ng" | "unchecked" | "excluded" }>();
    if (!checklist) return map;
    for (const group of checklist.groups) {
      for (const item of group.items) {
        map.set(item.id, { text: item.text, status: item.status });
      }
    }
    return map;
  }, [checklist]);

  const firstCheck = useMemo(() => checklist && orderedCheckItems(checklist)[0]?.item, [checklist]);
  const shownTabs = useMemo(
    () => (activeTab && !tabs.some((tab) => tab.id === activeTab.id) ? [...tabs, activeTab] : tabs),
    [tabs, activeTab],
  );

  const openQuestion = detail?.questions.find((q) => q.state === "open");
  const questionText = task.question || openQuestion?.title || "";

  return (
    <>
      {/* Pinned History and up to three item tabs. */}
      <div
        role="tablist"
        aria-label={t("inbox.tabs.label")}
        data-inbox-tabbar
        className="flex flex-none select-none"
      >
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
        {shownTabs.map((tab) => {
          const isActive = activeTab?.id === tab.id;
          const shown = isActive && activeTab ? activeTab : tab;
          let name: string;
          let icon: IconName;
          let tone = "text-muted";
          switch (shown.kind) {
            case "file":
              name = labelForFile(deliverables, shown.path);
              icon = iconForFile(shown.path);
              break;
            case "page":
              name = t(`inbox.page.${shown.page}`);
              icon = shown.page === "stats" ? "activity" : "file";
              break;
            case "checklist": {
              const check = (shown.itemId ? checkById.get(shown.itemId) : undefined) ?? firstCheck;
              const status = check?.status ?? "unchecked";
              name = check?.text ?? t("inbox.tabs.checklistTab");
              icon = CHECK_MARK[status];
              tone = CHECK_TONE[status];
              break;
            }
          }
          const path = shown.kind === "file" ? shown.path : undefined;
          const closeLabel = t("inbox.tabs.close", { name });
          return (
            <div
              key={shown.id}
              data-inbox-tab={shown.kind}
              data-active={isActive || undefined}
              className="relative flex min-w-0 items-center"
            >
              <IconTip label={path ?? name}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => activateInboxTab(task.id, shown)}
                  className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-(--inbox-sp-1) pe-(--inbox-sp-1) text-left"
                >
                  <Icon name={icon} className={cn("size-(--inbox-list-icon)", tone)} />
                  <span className="min-w-0 truncate">{name}</span>
                </button>
              </IconTip>
              <IconTip label={closeLabel}>
                <button
                  type="button"
                  data-inbox-tab-close
                  aria-label={closeLabel}
                  onClick={() => closeInboxTab(task.id, shown.id, activeTab?.id ?? null)}
                  className="flex flex-none cursor-pointer items-center justify-center"
                >
                  <Icon name="close" className="size-(--inbox-sp-3)" />
                </button>
              </IconTip>
            </div>
          );
        })}
      </div>

      {/* The context strip keeps the task and its waiting question in sight. */}
      {!isHistory && (
        <div
          data-inbox-context-strip
          className="flex flex-none items-center gap-(--inbox-sp-2)"
        >
          {activeTab?.kind === "page" && <ReaderBack />}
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

function OpenTaskTabBody({
  task,
  detail,
  deliverables,
  activeTab,
  sourceByPath,
  onShowSource,
}: Pick<OpenTaskData, "detail" | "deliverables"> & {
  task: OpenTask;
  activeTab: InboxTab;
  sourceByPath: Record<string, boolean>;
  onShowSource: (path: string, next: boolean) => void;
}) {
  if (activeTab.kind === "file") {
    return (
      <CenterFileViewer
        key={`${task.id}:${activeTab.path}`}
        owner={task.id}
        path={activeTab.path}
        tabLabel={labelForFile(deliverables, activeTab.path)}
        showSource={!!sourceByPath[activeTab.path]}
        onShowSource={(next) => onShowSource(activeTab.path, next)}
      />
    );
  }

  if (activeTab.kind === "page") {
    if (activeTab.page === "context") {
      return detail ? <ContextTab key={task.id} task={detail} /> : <RegionSkeleton shape="reports" />;
    }
    return (
      <div data-widget-page="stats" className="min-h-0 flex-1 overflow-auto">
        <TurnWordsScope>
          <TaskStats taskId={task.id} />
        </TurnWordsScope>
      </div>
    );
  }

  return <OpenTaskChecklistBody task={task} itemId={activeTab.itemId} />;
}

// Context shares the reader's navigation step and reference restoration, with a fixed tab bar.
const fixedHeader = () => {};
function ContextTab({ task }: { task: NonNullable<OpenTaskData["detail"]> }) {
  const content = useRef<HTMLDivElement>(null);
  const placing = useRef<string | null>(null);
  const { noteScroll } = useReaderRestoration(content, true, task.id, "about", null, task.id, true, fixedHeader, fixedHeader, placing);
  return (
    <div ref={content} data-widget-page="context" data-reader-content className="min-h-0 flex-1 overflow-auto"
      onScroll={event => noteScroll(event.currentTarget.scrollTop)}>
      <div className="text-(length:--inbox-fs-ui)/[var(--inbox-lh-ui)]">
        <ContextPage task={task} onFollow={openTaskLink} />
      </div>
    </div>
  );
}

function OpenTaskChecklistBody({ task, itemId }: { task: OpenTask; itemId: string }) {
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistory(root, task.id);
  const lastCheck = history.data?.pages[0]?.checklist;
  const checkRead = useChecklistRead(task.id, lastCheck);

  return (
    <ChecklistDetailTab
      taskId={task.id}
      projectId={task.projectId}
      itemId={itemId}
      list={checkRead.data?.checklist}
      loading={checkRead.isPending}
      onPickItem={(nextId) => openInboxCheck(task.id, nextId)}
    />
  );
}

function CenterFileViewer({
  owner,
  path,
  tabLabel,
  showSource,
  onShowSource,
}: {
  owner: string;
  path: string;
  tabLabel: string;
  showSource: boolean;
  onShowSource: (source: boolean) => void;
}) {
  const { i18n, t } = useTranslation("reader");
  const { body, file, canToggleSource, takes } = useTabFile(owner, path, showSource);
  const showPath = path !== tabLabel;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div data-inbox-subbar className="flex flex-none items-center justify-between gap-(--inbox-sp-3)">
        <div className="flex min-w-0 flex-1 items-center gap-(--inbox-sp-2) text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)]">
          {showPath && (
            <>
              <Icon name={iconForFile(path)} className="size-(--inbox-list-icon) text-soft" />
              <IconTip label={path}>
                <span className="min-w-0 truncate font-mono text-muted">{path}</span>
              </IconTip>
            </>
          )}
          {file && (
            <span className="flex-none tabular-nums text-soft">
              {formatLogTime(file.at, i18n.language)}
            </span>
          )}
        </div>
        <div className="flex flex-none items-center gap-(--inbox-sp-1)">
          {canToggleSource && (
            <div role="group" aria-label={t("viewer.sourceGroup")} className="flex items-center gap-(--inbox-gap-seg)">
              {([
                { source: false, icon: "preview", label: t("viewer.rendered") },
                { source: true, icon: "code", label: t("viewer.source") },
              ] as const).map(({ source, icon, label }) => (
                <IconTip key={icon} label={label}>
                  <button
                    type="button"
                    data-inbox-icon-button
                    aria-label={label}
                    aria-pressed={showSource === source}
                    onClick={() => onShowSource(source)}
                    className="flex cursor-pointer items-center justify-center"
                  >
                    <Icon name={icon} className="size-(--inbox-list-icon)" />
                  </button>
                </IconTip>
              ))}
            </div>
          )}
          <HeadTakes takes={takes} words />
        </div>
      </div>
      <div data-inbox-file-scroll className="min-h-0 flex-1 overflow-auto">
        {body}
      </div>
    </div>
  );
}
