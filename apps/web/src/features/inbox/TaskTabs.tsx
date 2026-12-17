import { useCallback, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { useNarrow, useViewStore } from "@/state/view-store";
import { useTranslation } from "react-i18next";
import { ViewerEntryId, useViewerEntry, useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import type { TaskChecklistView } from "@alpacawork/contract";
import { Icon, type IconName } from "@/components/ui/icon";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { giveFocusBackLater, openerChain } from "@/lib/focus-return";
import { cn } from "@/lib/utils";
import { activateInboxTab, closeInboxTab, showInboxHistory, type InboxTab } from "./state";
import { kinds, type TabRef } from "./tab-kinds";
import type { Entry } from "./desk-layout";
import { inboxTip } from "./ui/tooltip";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { formatLogTime } from "@/domain/time";
import { deliverableViewOf } from "@/domain/viewer-target";
import { HeadTakes, SourceViewToggle, UrlViewer } from "@/features/reader/viewer/Viewer";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { FilesTab } from "@/features/reader/files/FilesTab";
import { iconForFile, useTabFile } from "./side-preview";
import { labelForFile, useSideTaskData, type DeliverableSummary } from "./side-shared";
import { useReaderRestoration } from "@/features/reader/reading-restoration";
import { ContextPage } from "@/features/reader/ReportFeed";
import { TaskStats } from "@/features/reader/turns/TaskStats";
import { TurnWordsScope } from "@/features/reader/turns/task-facts";
import { openTaskLink } from "@/state/bootstrap";
import { CHECK_MARK, CHECK_TONE, checkFolders } from "@/features/reader/turns/Checklist";
import { VerdictSquare } from "@/features/reader/VerdictSquare";
import { CheckStage } from "@/features/reader/CheckStage";
import { DeliverableStage } from "@/features/reader/DeliverableStage";
import { COLUMN } from "@/features/reader/reading-column";
import { useAutomation, useCachedAutomationList } from "@/features/automations/home-data";
import { AutomationRunStage } from "@/features/automations/AutomationRunStage";

function orderedCheckItems(list: TaskChecklistView) {
  return checkFolders(list, (item) => ({ item, status: item.status }))
    .flatMap(({ group, rows }) => rows.map(({ item }) => ({ item, folderPath: group.path })));
}

type OpenTaskData = ReturnType<typeof useSideTaskData>;
type OpenTask = NonNullable<OpenTaskData["task"]>;

/** The opened item shown, among a row's item tabs: what the row's TabMarker stands under. */
export const SHOWN_ITEM_TAB = '[data-inbox-tab]:has([aria-selected="true"])';

/** Count of item tabs rendered in the bar, including a URL-active tab not yet recorded in the store. */
export function countOpenTabs(tabs: readonly InboxTab[], activeTab: InboxTab | null): number {
  return activeTab && !tabs.some((tab) => tab.id === activeTab.id) ? tabs.length + 1 : tabs.length;
}

/** Tabs whose body the phone's sheet draws itself; the reader draws History, Files and the pages. */
export function showsInlineItemBody(tab: InboxTab | null): boolean {
  return tab?.kind === "file" || tab?.kind === "deliverable" || tab?.kind === "automation" || tab?.kind === "checklist";
}

/** Return from any non-History tab back to History on Escape, below the coordinator sheet and ignoring the composer. */
export function useInboxTabEscape(active: boolean, onReturn: () => void = showInboxHistory) {
  useEscapeLayer(active, ESCAPE_LAYER.coordinator - 5, (event) => {
    if (event.target instanceof Element && event.target.closest("[data-one-input-area]")) return false;
    onReturn();
    return true;
  });
}

/** Restore focus along one shared path when an item tab closes via × or when Escape/Back returns to History. */
export function useInboxTabFocus(
  tabbarRef: RefObject<HTMLElement | null>,
  taskId: string,
  activeKey: string | null,
  tabCount: number,
) {
  const prevRef = useRef({ taskId, activeKey, tabCount });
  const openerRef = useRef<Element[]>([]);

  useLayoutEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { taskId, activeKey, tabCount };

    if (prev.taskId !== taskId) {
      openerRef.current = [];
      return;
    }

    const tabBarTargets = () => {
      const { selected, reader } = useViewStore.getState();
      if (!reader.open || selected !== taskId) return [];
      const bar = tabbarRef.current;
      if (!bar) return [];
      const active = bar.querySelector<HTMLElement>(
        '[data-inbox-tab][data-active] [role="tab"], button[data-inbox-tab][data-active]',
      );
      const historyBtn = bar.querySelector<HTMLElement>('button[data-inbox-tab="history"]');
      return [active, historyBtn].filter((el): el is HTMLElement => !!el);
    };

    const closedTab = tabCount < prev.tabCount;
    const returnedToHistory = prev.activeKey !== null && activeKey === null;

    if (activeKey !== null && activeKey !== prev.activeKey && !closedTab) {
      openerRef.current = openerChain(document.activeElement);
    }

    if (closedTab || returnedToHistory) {
      const activeDismissed = activeKey !== prev.activeKey;
      const opener = activeDismissed ? openerRef.current : [];
      if (activeDismissed) openerRef.current = [];
      giveFocusBackLater(() => {
        const targets = tabBarTargets();
        return targets.length ? [...opener, ...targets] : [];
      });
    }
  }, [tabbarRef, taskId, activeKey, tabCount]);
}

export function OpenItemTabs({
  task,
  tabs,
  checklist,
  deliverables,
  deliverableEntities = [],
  activeTab,
  desktop,
}: Pick<OpenTaskData, "deliverables"> & {
  task: OpenTask;
  tabs: InboxTab[];
  checklist: TaskChecklistView | undefined;
  deliverableEntities?: readonly DeliverableSummary[];
  activeTab: InboxTab | null;
  desktop?: { entries: Entry[]; selected: string; activate: (entry: Entry) => void; close: (entry: Entry) => void; historyHasNew: boolean };
}) {
  const describe = useTabPresentation(checklist, deliverables, deliverableEntities);
  const shownTabs = useMemo(
    () => (activeTab && !tabs.some((tab) => tab.id === activeTab.id) ? [...tabs, activeTab] : tabs),
    [tabs, activeTab],
  );

  const entries = desktop?.entries ?? shownTabs.map((tab) => ({ id: tab.id, ref: tab }));
  return <>
    {entries.map((entry) => {
      const isActive = (desktop?.selected ?? activeTab?.id) === entry.id;
      const shown = !desktop && isActive && activeTab ? activeTab : entry.ref;
      const deskEntry = desktop ? entry as Entry : undefined;
      return (
        <PresentedItemTab
          key={entry.id}
          refOfTab={shown}
          describe={describe}
          desktopId={deskEntry?.id}
          fresh={shown.kind === "history" && desktop?.historyHasNew}
          active={isActive}
          onPick={deskEntry && desktop ? () => desktop.activate(deskEntry) : () => activateInboxTab(task.id, shown as InboxTab)}
          onClose={kinds[shown.kind].fixed ? undefined
            : deskEntry && desktop ? () => desktop.close(deskEntry)
            : () => closeInboxTab(task.id, entry.id, activeTab?.id ?? null)}
        />
      );
    })}
  </>;
}

export function useTabPresentation(
  checklist: TaskChecklistView | undefined,
  deliverables: OpenTaskData["deliverables"],
  deliverableEntities: readonly DeliverableSummary[],
) {
  const { t } = useTranslation(["ui", "reader"]);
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

  const entityById = useMemo(() => {
    const map = new Map<string, DeliverableSummary>();
    for (const entity of deliverableEntities) map.set(entity.id, entity);
    return map;
  }, [deliverableEntities]);

  const cachedAutomations = useCachedAutomationList().data?.automations;
  const automationNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of cachedAutomations ?? []) map.set(item.id, item.name);
    return map;
  }, [cachedAutomations]);

  const firstCheck = useMemo(() => checklist && orderedCheckItems(checklist)[0]?.item, [checklist]);
  return (shown: TabRef) => {
    let name: string;
    let icon: IconName;
    let tone = "text-muted";
    let mark: ReactNode | undefined;
    switch (shown.kind) {
      case "history":
        name = t("inbox.tabs.history");
        icon = "history";
        break;
      case "overview":
        name = t("inbox.side");
        icon = "info";
        break;
      case "file":
        name = labelForFile(deliverables, shown.path);
        icon = iconForFile(shown.path);
        break;
      case "deliverable": {
        const entity = entityById.get(shown.deliverableId);
        name = entity?.name ?? shown.deliverableId;
        icon = entity?.thumbnail ? "image" : "file";
        break;
      }
      case "automation":
        name = automationNames.get(shown.automationId) ?? shown.automationId;
        icon = "reload";
        break;
      case "stats":
        name = t("inbox.page.stats");
        icon = "activity";
        break;
      case "context":
        name = t("inbox.page.context");
        icon = "file";
        break;
      case "files":
        name = t("reader:entries.files");
        icon = "folder";
        break;
      case "checklist": {
        const check = (shown.itemId ? checkById.get(shown.itemId) : undefined) ?? firstCheck;
        const status = check?.status ?? "unchecked";
        name = check?.text ?? t("inbox.tabs.checklistTab");
        icon = CHECK_MARK[status];
        tone = CHECK_TONE[status];
        if (status === "ok" || status === "ng") mark = <VerdictSquare kind={status} size="sm" />;
        break;
      }
    }
    return { name, icon, tone, mark, tip: shown.kind === "file" ? shown.path : name };
  };
}

export function usePresentedTab(ref: TabRef, describe: ReturnType<typeof useTabPresentation>) {
  const automation = useAutomation(ref.kind === "automation" ? ref.automationId : null).data;
  const presentation = describe(ref);
  return automation ? { ...presentation, name: automation.name, tip: automation.name } : presentation;
}

function PresentedItemTab({ refOfTab, describe, ...props }: Omit<Parameters<typeof ItemTab>[0], "kind" | "icon" | "name"> & {
  refOfTab: TabRef; describe: ReturnType<typeof useTabPresentation>;
}) {
  const presentation = usePresentedTab(refOfTab, describe);
  return <ItemTab {...props} {...presentation} kind={refOfTab.kind} />;
}

/** One opened item's tab: its face shows the item, its × closes it. */
export function ItemTab({ kind, icon, tone = "text-muted", mark, name, tip = name, active, onPick, onClose, desktopId, fresh }: {
  kind: string;
  icon: IconName;
  tone?: string;
  mark?: ReactNode;
  name: string;
  tip?: string;
  active: boolean;
  onPick?: () => void;
  onClose?: () => void;
  desktopId?: string;
  fresh?: boolean;
}) {
  const { t } = useTranslation("ui");
  const closeLabel = t("inbox.tabs.close", { name });
  return (
    <div data-inbox-tab={kind} data-desk-tab={desktopId} data-desk-fixed={desktopId && (kind === "history" || kind === "overview") ? "" : undefined} data-active={active || undefined} className="relative flex min-w-0 items-center">
      <button
        type="button"
        role="tab"
        aria-selected={active}
        onClick={onPick}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-(--inbox-sp-1) pe-(--inbox-sp-1) text-left"
        {...inboxTip(tip)}
      >
        {mark ?? <Icon name={icon} data-inbox-tab-icon className={cn("size-(--inbox-list-icon)", tone)} />}
        <span data-inbox-tab-name className="min-w-0 truncate">{name}</span>
        {fresh && <span data-inbox-new-dot><span className="sr-only">{t("inbox.tabs.historyUpdated")}</span></span>}
      </button>
      {onClose && <button
        type="button"
        data-inbox-tab-close
        aria-label={closeLabel}
        onClick={onClose}
        className="flex flex-none cursor-pointer items-center justify-center"
        {...inboxTip(closeLabel)}
      >
        <Icon name="close" className="size-(--inbox-sp-3)" />
      </button>}
    </div>
  );
}

export function OpenTaskTabBody({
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
  const fileEntry = useViewerEntry();
  if (activeTab.kind === "file") {
    return (
      <ViewerEntryId key={`${fileEntry ?? ""}:${task.id}:${activeTab.path}`} value={fileEntry}>
        <CenterFileViewer
          owner={task.id}
          path={activeTab.path}
          tabLabel={labelForFile(deliverables, activeTab.path)}
          showSource={!!sourceByPath[activeTab.path]}
          onShowSource={(next) => onShowSource(activeTab.path, next)}
        />
      </ViewerEntryId>
    );
  }

  if (activeTab.kind === "deliverable") {
    return (
      <DeliverableStage
        key={activeTab.deliverableId}
        target={{ kind: "deliverable", id: activeTab.deliverableId, ...deliverableViewOf(activeTab) }}
        onFollow={openTaskLink}
      />
    );
  }

  if (activeTab.kind === "automation") {
    return (
      <AutomationRunStage
        key={`${activeTab.automationId}:${activeTab.runNumber ?? ""}`}
        taskId={task.id}
        automationId={activeTab.automationId}
        runNumber={activeTab.runNumber}
      />
    );
  }

  if (activeTab.kind === "files") {
    return detail ? <FilesPane key={task.id} task={detail} savedPath={activeTab.path} /> : <RegionSkeleton shape="reports" />;
  }

  if (activeTab.kind === "context") {
    return detail ? <ContextTab key={task.id} task={detail} /> : <RegionSkeleton shape="reports" />;
  }

  if (activeTab.kind === "stats") {
    return (
      <div data-widget-page="stats" className="min-h-0 flex-1 overflow-auto">
        <div data-reading-column="" className={COLUMN.body}>
          <TurnWordsScope>
            <TaskStats taskId={task.id} />
          </TurnWordsScope>
        </div>
      </div>
    );
  }

  return <OpenTaskChecklistBody task={task} itemId={activeTab.itemId} seq={activeTab.seq} />;
}

/** The Files tab's sheet and the file the URL opens over it, laid out as the reader draws the same pane. */
function FilesPane({ task, savedPath }: { task: NonNullable<OpenTaskData["detail"]>; savedPath?: string }) {
  const filePath = useViewStore((state) => state.filePath);
  const ownsView = useViewStore((state) => state.reader.pane === "files");
  const path = ownsView && filePath?.taskId === task.id ? filePath.path : savedPath ?? "";
  const content = useRef<HTMLDivElement>(null);
  const placing = useRef<string | null>(null);
  const { noteScroll } = useReaderRestoration(content, true, task.id, "files", path, task.id, true, fixedHeader, fixedHeader, placing);
  const renderProse = useCallback((words: string) => <MarkdownBody text={words} task={null} onFollow={openTaskLink} />, []);
  // The files sheet is the reader's own, so it keeps the reader's style scope. The file viewer opened over it stands
  // outside that scope, on its own opaque surface.
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div data-inbox-center className="contents">
        <div ref={content} data-widget-page="files" data-reader-content className="min-h-0 flex-1 overflow-auto px-4 py-2 text-base [overflow-wrap:anywhere] narrow:px-3"
          onScroll={(event) => noteScroll(event.currentTarget.scrollTop)}>
          <div data-reading-column="" className={COLUMN.body}>
            <FilesTab task={task} path={path} />
          </div>
        </div>
      </div>
      {ownsView && <UrlViewer task={task} renderProse={renderProse} onFollow={openTaskLink} />}
    </div>
  );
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
      <div data-reading-column="" className={cn(COLUMN.body, "text-(length:--inbox-fs-ui)/[var(--inbox-lh-ui)]")}>
        <ContextPage task={task} onFollow={openTaskLink} />
      </div>
    </div>
  );
}

function OpenTaskChecklistBody({ task, itemId, seq }: { task: OpenTask; itemId: string; seq?: number }) {
  const { t } = useTranslation("ui");
  const root = useWorkspaceInfo((info) => info.root);
  const history = useTaskHistory(root, task.id);
  const lastCheck = history.data?.pages[0]?.checklist;
  const checkRead = useChecklistRead(task.id, lastCheck);
  const checklist = checkRead.data?.checklist;
  const ordered = useMemo(() => (checklist ? orderedCheckItems(checklist) : []), [checklist]);
  const resolvedEntry = itemId
    ? ordered.find((entry) => entry.item.id === itemId) ?? null
    : ordered[0] ?? null;
  const resolvedId = itemId || resolvedEntry?.item.id || "";

  if (resolvedId) {
    return (
      <CheckStage
        key={`${task.id}/${resolvedId}`}
        target={{ kind: "checklist", task: task.id, item: resolvedId, seq }}
        checklistItem={resolvedEntry?.item ?? null}
      />
    );
  }

  if (checkRead.isPending && !checklist) {
    return (
      <div className="p-(--inbox-sp-6)">
        <RegionSkeleton shape="checklist" />
      </div>
    );
  }

  return (
    <div className="flex flex-1 items-center justify-center p-(--inbox-sp-8)">
      <Message tone="empty" title={t("inbox.tabs.emptyCheck")} />
    </div>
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
  const { i18n } = useTranslation("reader");
  const { body, file, canToggleSource, takes } = useTabFile(owner, path, showSource);
  const showPath = path !== tabLabel;
  const narrow = useNarrow();
  const attachScroll = useViewerScroll(useViewerReading());
  const date = file && formatLogTime(file.at, i18n.language);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div data-inbox-subbar data-inbox-file-bar className="flex flex-none items-center justify-between gap-(--inbox-sp-3)">
        <div className="flex min-w-0 flex-1 items-center gap-(--inbox-sp-2)">
          {showPath && (
            <>
              <Icon name={iconForFile(path)} className="size-(--inbox-list-icon) text-soft" />
              <span className="min-w-0 truncate font-mono text-muted" {...inboxTip(path)}>{path}</span>
            </>
          )}
          {date && (
            <span data-inbox-file-date className="min-w-0 truncate tabular-nums text-soft" {...inboxTip(date)}>
              {date}
            </span>
          )}
        </div>
        <div className="flex flex-none items-center gap-(--inbox-sp-1)">
          {canToggleSource && <SourceViewToggle showSource={showSource} onChange={onShowSource} variant="inbox" />}
          <HeadTakes takes={takes} words={!narrow} />
        </div>
      </div>
      <div ref={attachScroll} data-inbox-file-scroll className="min-h-0 flex-1 overflow-auto">
        {body}
      </div>
    </div>
  );
}
