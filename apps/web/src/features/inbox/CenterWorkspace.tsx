import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { historyCursor } from "@alpacawork/contract";
import { Icon, type IconName } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TaskId } from "@/components/ui/task-id";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { formatLogTime } from "@/domain/time";
import { viewerTarget } from "@/domain/viewer-target";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { HeadTakes } from "@/features/reader/viewer/Viewer";
import { iconForFile, useTabFile } from "./side-preview";
import { labelForFile, useSideTaskData } from "./side-shared";
import { ContextPage } from "@/features/reader/ReportFeed";
import { TaskStats } from "@/features/reader/turns/TaskStats";
import { TurnWordsScope } from "@/features/reader/turns/task-facts";
import { openTaskLink } from "@/state/bootstrap";
import { InboxReader } from "./InboxReader";
import { CHECK_MARK, CHECK_TONE } from "@/features/reader/turns/Checklist";
import { ChecklistDetailTab, orderedCheckItems } from "./ChecklistDetailTab";
import { HISTORY_TAB_ID, type InboxTab, useInboxStore, useTaskTabDeck } from "./state";
import { IconTip } from "./ui/tooltip";

/** Keeps the History tab mounted at one tree position so empty -> open and tab switches never remount Reader. */
export function InboxCenterWorkspace() {
  const { t } = useTranslation("ui");
  const readerOpen = useViewStore((state) => state.reader.open);
  const { task, detail, deliverables } = useSideTaskData();
  const openTask = readerOpen && task ? task : null;
  const deck = useTaskTabDeck(openTask?.id);
  const [sourceByPath, setSourceByPath] = useState<Record<string, boolean>>({});

  const view = useViewStore((state) => state.view);
  const target = useMemo(() => view ? viewerTarget(view) : null, [view]);
  const inReader = target && target.kind === "file" && !tabFile(target, openTask?.id);
  const activeTab: InboxTab | null =
    !openTask || inReader || deck.activeId === HISTORY_TAB_ID
      ? null
      : deck.tabs.find((tab) => tab.id === deck.activeId) ?? null;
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
          deck={deck}
          activeTab={activeTab}
          target={target}
        />
      )}

      {/* History stays mounted at one position across empty -> open and tab switches so scroll position, disclosures and Reader never reset. */}
      <div
        data-inbox-history-host
        className={cn("flex min-h-0 min-w-0 flex-1 flex-col", !isHistory && "hidden")}
      >
        <InboxReader />
      </div>

      {openTask && activeTab && (
        <OpenTaskTabBody
          task={openTask}
          detail={detail}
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

function tabFile(target: NonNullable<ReturnType<typeof viewerTarget>>, owner: string | undefined) {
  return target.kind === "file" && target.reads === "file" && target.where === "task" && target.owner === owner ? target.path : null;
}

function OpenTaskChrome({
  target,
  task,
  detail,
  deliverables,
  deck,
  activeTab,
}: Pick<OpenTaskData, "detail" | "deliverables"> & {
  task: OpenTask;
  target: ReturnType<typeof viewerTarget>;
  deck: ReturnType<typeof useTaskTabDeck>;
  activeTab: InboxTab | null;
}) {
  const { t } = useTranslation("ui");
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistory(root, task.id);
  const lastCheck = history.data?.pages[0]?.checklist;
  const checkRead = useChecklistRead(task.id, lastCheck);
  const checklist = checkRead.data?.checklist;

  const activateTab = useInboxStore((state) => state.activateTab);
  const closeTab = useInboxStore((state) => state.closeTab);
  const openFileTab = useInboxStore((state) => state.openFileTab);
  const openChecklistTab = useInboxStore((state) => state.openChecklistTab);
  const historySeen = useInboxStore((state) => state.historySeen[task.id]);
  const markHistorySeen = useInboxStore((state) => state.markHistorySeen);

  const isHistory = !activeTab;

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

  // Only consume links the tab actually opens. Diffs, code, images and other tasks stay with the reader.
  useLayoutEffect(() => {
    if (!target) return;
    const path = tabFile(target, task.id);
    if (path) openFileTab(task.id, path);
    else if (target.kind === "checklist" && target.task === task.id) {
      const first = checklist && orderedCheckItems(checklist)[0];
      if (!first) return;
      openChecklistTab(task.id, first.item.id);
    } else return;
    useViewStore.getState().setView(null);
  }, [task.id, target, openFileTab, openChecklistTab, checklist]);

  // Esc returns from a File/Checklist tab back to History (before closing the reader).
  useEscapeLayer(!isHistory, ESCAPE_LAYER.coordinator - 5, (event) => {
    const inComposer = event.target instanceof Element && !!event.target.closest("[data-one-input-area]");
    if (inComposer) return false;
    activateTab(task.id, HISTORY_TAB_ID);
    return true;
  });

  // Alt+1..4 switches tabs directly; Alt+W closes the active non-History tab.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "1") {
        event.preventDefault();
        activateTab(task.id, HISTORY_TAB_ID);
        return;
      }
      if (event.key === "2" || event.key === "3" || event.key === "4") {
        const target = deck.tabs[Number(event.key) - 2];
        if (target) {
          event.preventDefault();
          activateTab(task.id, target.id);
        }
        return;
      }
      if (event.key.toLowerCase() === "w" && activeTab) {
        event.preventDefault();
        closeTab(task.id, activeTab.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [task, deck.tabs, activeTab, activateTab, closeTab]);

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
          aria-keyshortcuts="Alt+1"
          onClick={() => activateTab(task.id, HISTORY_TAB_ID)}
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

        {/* Item tabs (Files & shared Checklist Detail slot) */}
        {deck.tabs.map((tab, index) => {
          const isActive = activeTab?.id === tab.id;
          const shortcut = `Alt+${index + 2}`;
          let name: string;
          let icon: IconName;
          let tone = "text-muted";
          switch (tab.kind) {
            case "file":
              name = labelForFile(deliverables, tab.path);
              icon = iconForFile(tab.path);
              break;
            case "page":
              name = t(`inbox.page.${tab.page}`);
              icon = tab.page === "stats" ? "activity" : "file";
              break;
            case "checklist": {
              const check = checkById.get(tab.itemId);
              const status = check?.status ?? "unchecked";
              name = check?.text ?? t("inbox.tabs.checklistTab");
              icon = CHECK_MARK[status];
              tone = CHECK_TONE[status];
              break;
            }
          }
          const path = tab.kind === "file" ? tab.path : undefined;
          const closeLabel = t("inbox.tabs.close", { name });
          return (
            <div
              key={tab.id}
              data-inbox-tab={tab.kind}
              data-active={isActive || undefined}
              className="relative flex min-w-0 items-center"
            >
              <IconTip label={`${path ?? name} (${shortcut})`}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-keyshortcuts={shortcut}
                  onClick={() => activateTab(task.id, tab.id)}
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
                  onClick={() => closeTab(task.id, tab.id)}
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
          <TaskId id={task.id} className="flex-none font-medium tabular-nums text-muted" />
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
              onClick={() => activateTab(task.id, HISTORY_TAB_ID)}
              className="flex flex-none cursor-pointer items-center gap-(--inbox-sp-1)"
            >
              <span data-inbox-new-dot />
              <span>{t("inbox.tabs.historyUpdated")}</span>
            </button>
          )}
          <button
            type="button"
            data-inbox-back-history
            onClick={() => activateTab(task.id, HISTORY_TAB_ID)}
            className="flex flex-none cursor-pointer items-center gap-(--inbox-sp-1) font-medium whitespace-nowrap"
          >
            <Icon name="left" className="size-(--inbox-sp-3)" />
            <span>{t("inbox.tabs.backToHistory")}</span>
          </button>
        </div>
      )}
    </>
  );
}

function OpenTaskTabBody({
  task,
  detail,
  activeTab,
  sourceByPath,
  onShowSource,
}: Pick<OpenTaskData, "detail"> & {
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
        showSource={!!sourceByPath[activeTab.path]}
        onShowSource={(next) => onShowSource(activeTab.path, next)}
      />
    );
  }

  if (activeTab.kind === "page") {
    return (
      <div data-widget-page={activeTab.page} className="min-h-0 flex-1 overflow-auto">
        {activeTab.page === "stats" ? (
          <TurnWordsScope>
            <TaskStats taskId={task.id} />
          </TurnWordsScope>
        ) : detail ? (
          <div className="text-(length:--inbox-fs-ui)/[var(--inbox-lh-ui)]">
            <ContextPage task={detail} onFollow={openTaskLink} />
          </div>
        ) : (
          <RegionSkeleton shape="reports" />
        )}
      </div>
    );
  }

  return <OpenTaskChecklistBody task={task} itemId={activeTab.itemId} />;
}

function OpenTaskChecklistBody({ task, itemId }: { task: OpenTask; itemId: string }) {
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistory(root, task.id);
  const lastCheck = history.data?.pages[0]?.checklist;
  const checkRead = useChecklistRead(task.id, lastCheck);
  const openChecklistTab = useInboxStore((state) => state.openChecklistTab);

  return (
    <ChecklistDetailTab
      taskId={task.id}
      projectId={task.projectId}
      itemId={itemId}
      list={checkRead.data?.checklist}
      loading={checkRead.isPending}
      onPickItem={(nextId) => openChecklistTab(task.id, nextId)}
    />
  );
}

function CenterFileViewer({
  owner,
  path,
  showSource,
  onShowSource,
}: {
  owner: string;
  path: string;
  showSource: boolean;
  onShowSource: (source: boolean) => void;
}) {
  const { i18n, t } = useTranslation("reader");
  const { body, file, canToggleSource, takes } = useTabFile(owner, path, showSource);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div data-inbox-subbar className="flex flex-none items-center justify-between gap-(--inbox-sp-3)">
        <div className="flex min-w-0 flex-1 items-center gap-(--inbox-sp-2) text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)]">
          <Icon name={iconForFile(path)} className="size-(--inbox-list-icon) text-soft" />
          <IconTip label={path}>
            <span className="min-w-0 truncate font-mono text-muted">{path}</span>
          </IconTip>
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
