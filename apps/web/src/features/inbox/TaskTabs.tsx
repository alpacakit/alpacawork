import { NewDot } from "@/components/ui/new-mark";
import { drillWords, listTitle } from "@/features/analysis/lists";
import { memo, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { useNarrow, useViewStore } from "@/state/view-store";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ViewerEntryId, ViewerReadingScope, useViewerEntry, useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { deliverableFrame, type TaskChecklistView } from "@alpacawork/contract";
import { DetailBar, PaneBar } from "@/components/ui/detail-bar";
import { GearButton } from "@/components/ui/gear-button";
import { HeadAction } from "@/components/ui/head-action";
import { Icon, type IconName } from "@/components/ui/icon";
import { useReaderTask, useReferenceTask, useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { SETTINGS_TITLE, settingsSurfaceKind, useDialogStore } from "@/state/dialog-store";
import { useChecklistRead, useTaskTurnChecks } from "@/features/reader/turns/turn-checks";
import { openCheckKey, TurnCheckIndexList } from "@/features/reader/turns/TurnChecks";
import { NewsList } from "@/components/ui/news-list";
import { useComposedRefs } from "radix-ui/internal";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { panelBar } from "@/lib/panel-bar";
import { cn } from "@/lib/utils";
import { closeTabShortcut } from "@/features/chrome/shortcut-label";
import { addInboxTab, jumpFromInboxTurns, openAutomations, openInboxCheck, showInboxHistory, useInboxStore, type AddedTab } from "./state";
import { ANALYSIS_DESK } from "./analysis-desk-address";
import { ITEM_TAB, ITEM_TAB_CLOSE } from "@/components/ui/tabs";
import { changeDeskTab, closeDeskTabById, deskSourceSlot, DeskTabsContext, frontDeskTab, useDeskTabReading, useDeskTabTakesKeys, useVisibleTaskTab } from "./desk-tabs";
import { changePhoneTab, closePhoneTab } from "./phone-tabs";
import { isFixedKind, kinds, ofProject, tabAddress, tabId, tabOwner, type ItemKind, type TabRef } from "./tab-kinds";
import type { Entry } from "./desk-layout";
import { inboxTip, tipKey } from "./ui/tooltip";
import { Message } from "@/components/ui/message";
import { OpenedPlace } from "@/components/ui/opened-place";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { ReadFailure } from "@/components/ui/loadable";
import { formatLogTime } from "@/domain/time";
import { deliverableViewOf, type DeliverableView, viewerTarget } from "@/domain/viewer-target";
import { ViewMarks } from "@/features/reader/ViewMarks";
import { DockedFileViewer, HeadTakes, ViewerAt } from "@/features/reader/viewer/Viewer";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { FilesTab, type FilesTask } from "@/features/reader/files/FilesTab";
import { iconForFile, useTabFile } from "./side-preview";
import { labelForFile, useSideTaskData, type DeliverableSummary } from "./side-shared";
import { useReaderRestoration } from "@/features/reader/reading-restoration";
import { ContextPage } from "@/features/reader/ReportFeed";
import type { ContextTask } from "@/features/reader/TaskAbout";
import { TaskStats } from "@/features/reader/turns/TaskStats";
import { TurnWordsScope } from "@/features/reader/turns/task-facts";
import { openTaskLink } from "@/state/bootstrap";
import { CheckCatalogButton, checkFolders } from "@/features/reader/turns/Checklist";
import { CheckCatalog } from "@/features/checks/CheckCatalog";
import { useCheckItemHistory, useDeliverableRead } from "@/features/reader/deliverable-data";
import { checkNow } from "@/features/reader/check-reading";
import { CheckStage, type CheckStageChecklist } from "@/features/reader/CheckStage";
import { DeliverableHtml } from "@/features/reader/DeliverableHtml";
import { DeliverableGitDiff } from "@/features/reader/DeliverableGitDiff";
import { gitReference } from "@/features/reader/deliverable-git";
import { DeliverableStage } from "@/features/reader/DeliverableStage";
import { COLUMN } from "@/features/reader/reading-column";
import { useAutomation, useCachedAutomationList } from "@/features/automations/home-data";
import { openAutomationInFace } from "@/features/automations/open";
import { automationResults, automationsStepped } from "@/features/automations/place";
import { RunBar } from "@/features/automations/RunBar";
import { useAutomationListOpen, useAutomationTab } from "./automation-tab";
import { automationListSurface, LazyAutomationWindow, taskAutomationsSurface, taskCalendarSurface } from "@/features/automations/lazy";
import { useChangeGroups } from "@/features/change-history/data";
import { groupTitle, historyPartName } from "@/features/change-history/format";
import { changeHistoryMoved } from "@/features/change-history/place";
import { changeListSurface, taskChangesSurface, taskGroupSurface } from "@/features/change-history/lazy";
import { lookOf } from "@/components/ui/check-look";
import { CheckMark } from "@/components/ui/check-mark";

function orderedCheckItems(list: TaskChecklistView) {
  return checkFolders(list, (item) => ({ item, status: item.status }))
    .flatMap(({ group, rows }) => rows.map(({ item }) => ({ item, folderPath: group.path })));
}

type OpenTaskData = ReturnType<typeof useSideTaskData>;

/** The opened item shown, among a row's item tabs: what the row's TabMarker stands under. */
export const SHOWN_ITEM_TAB = '[data-inbox-tab]:has([aria-selected="true"])';

/** Return from any non-History tab back to History on Escape, below the coordinator sheet and ignoring the composer. */
export function useInboxTabEscape(active: boolean, onReturn: () => void = showInboxHistory) {
  useEscapeLayer(active, ESCAPE_LAYER.coordinator - 5, (event) => {
    if (event.target instanceof Element && event.target.closest("[data-one-input-area]")) return false;
    onReturn();
    return true;
  });
}

export const OpenItemTabs = memo(function OpenItemTabs({
  task, checklist, deliverables, deliverableEntities, entries, selected, activate, close, historyHasNew,
}: Pick<OpenTaskData, "deliverables" | "deliverableEntities"> & {
  task: string;
  checklist: TaskChecklistView | undefined;
  entries: Entry[];
  selected: string;
  activate: (entry: Entry) => void;
  close: (entry: Entry) => void;
  historyHasNew: boolean;
}) {
  const describe = useTabPresentation(task, checklist, deliverables, deliverableEntities);
  return entries.map((entry) => (
    <PresentedItemTab
      key={entry.id}
      refOfTab={entry.ref}
      describe={describe}
      desktopId={entry.id}
      fresh={entry.ref.kind === "history" && historyHasNew}
      active={selected === entry.id}
      onPick={() => activate(entry)}
      onClose={kinds[entry.ref.kind].fixed ? undefined : () => close(entry)}
    />
  ));
});

/** Whose settings the tab holds: the app's, or the project's by its name, which a tab cut short still shows. */
function useSettingsName(): string {
  const { t } = useTranslation("panels");
  const opening = useDialogStore(state => state.settings);
  const project = useWorkspaceInfo(info => opening?.kind === "project" ? info.projects.find(({ id }) => id === opening.project)?.title : undefined);
  const settings = t(SETTINGS_TITLE[settingsSurfaceKind(opening) ?? "settings"]);
  return project ? `${project} · ${settings}` : settings;
}

export function useTabPresentation(
  task: string,
  checklist: TaskChecklistView | undefined,
  deliverables: OpenTaskData["deliverables"],
  deliverableEntities: readonly DeliverableSummary[],
) {
  const { t } = useTranslation(["ui", "reader", "analysis"]);
  const { t: tc, i18n } = useTranslation("changes");
  const changeGroups = useChangeGroups();
  // Fast map of check items by ID for tab titles & status icons.
  const checkById = useMemo(() => new Map(checklist?.groups.flatMap(group => group.items.map(item => [item.id, item] as const))), [checklist]);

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

  const settings = useSettingsName();
  const firstCheck = useMemo(() => checklist && orderedCheckItems(checklist)[0]?.item, [checklist]);
  return (shown: TabRef, history?: ReturnType<typeof useCheckItemHistory>["data"]) => {
    const ownerTask = "owner" in shown ? shown.owner : undefined;
    const otherTask = shown.kind === "task-overview"
      ? shown.owner
      : ownerTask && ownerTask !== task && !ofProject(ownerTask) ? ownerTask : undefined;
    let name: string;
    let icon: IconName;
    let tone = "text-muted";
    let mark: ReactNode | undefined;
    switch (shown.kind) {
      case "settings":
        name = settings;
        icon = "settings";
        break;
      case "automations":
      case "automation-list":
        name = t("inbox.view.automations");
        icon = "automation";
        break;
      case "app-automations":
        name = t("automations:taskTab.title");
        icon = "automation";
        break;
      case "app-automation-calendar":
        name = t("automations:calendar.title");
        icon = "calendar";
        break;
      case "changes":
      case "app-changes":
        name = t("inbox.view.changes");
        icon = "changeHistory";
        break;
      case "change-history":
        // The tab beside a task is named "Change history" too.
        name = tc("titleWhole");
        icon = "changeHistory";
        break;
      case "change-list":
        name = [t("inbox.view.changes"), historyPartName(tc, i18n.language, shown.changes)].filter(Boolean).join(" · ");
        icon = "changeHistory";
        break;
      case "app-group":
        name = groupTitle(tc, changeGroups?.find(({ id }) => id === shown.group));
        icon = "sliders";
        break;
      case "automation-preview":
        name = ofRun(t, shown.run, automationNames.get(shown.id) ?? shown.id);
        icon = "automation";
        break;
      case "analysis":
        name = t("inbox.view.analysis");
        icon = "activity";
        break;
      case "analysis-check":
        // As a task's tab: its ID, so two of them are told apart.
        name = shown.place.check!;
        icon = "checks";
        break;
      case "analysis-drill":
        name = drillWords(shown.place.drill!).title;
        icon = "activity";
        break;
      case "analysis-list":
        name = listTitle(shown.place.list!);
        icon = "checks";
        break;
      case "analysis-card":
        name = t("analysis:card.make");
        icon = "image";
        break;
      case "task":
        name = shown.owner;
        icon = "history";
        break;
      case "task-overview":
        name = t("inbox.side");
        icon = "info";
        break;
      case "history":
        name = t("inbox.tabs.history");
        icon = "history";
        break;
      case "file":
        name = labelForFile(otherTask ? [] : deliverables, shown.path);
        icon = iconForFile(shown.path);
        break;
      case "deliverable": {
        const entity = entityById.get(shown.deliverableId);
        name = entity?.name ?? shown.deliverableId;
        icon = entity?.thumbnail ? "image" : "file";
        break;
      }
      case "deliverable-html":
        name = `${shown.part} · ${t("reader:deliverable.version", { n: shown.version })}`;
        icon = "file";
        break;
      case "deliverable-diff": {
        const heading = t(shown.gitKind === "pr" ? "reader:deliverable.gitPr" : "reader:deliverable.gitCommit");
        name = `${heading} · ${t("reader:deliverable.version", { n: shown.version })}`;
        icon = "file";
        break;
      }
      case "automation":
        name = ofRun(t, shown.run, automationNames.get(shown.automationId) ?? shown.automationId);
        icon = "automation";
        break;
      case "stats":
        name = t("inbox.page.stats");
        icon = "activity";
        break;
      case "turns":
        name = t("reader:turns.navigation.heading");
        icon = "list";
        break;
      case "context":
        name = t("inbox.page.context");
        icon = "file";
        break;
      case "files":
        name = t("reader:deliverable.list");
        icon = "folder";
        break;
      case "check-catalog":
        name = shown.specificCheck ? `${t("reader:checkCatalog.title")} · ${shown.check}` : t("reader:checkCatalog.title");
        icon = "settings";
        break;
      case "checklist": {
        const check = otherTask ? undefined : (shown.itemId ? checkById.get(shown.itemId) : undefined) ?? firstCheck;
        // A tab on a past point says nothing of now.
        const { status, checking } = history?.asOf ? { status: history.asOf.status, checking: undefined } : checkNow(check, history);
        const itemId = shown.itemId || (otherTask ? undefined : firstCheck?.id) || history?.item;
        const baseName = check?.text || history?.text || t("inbox.tabs.checklistTab");
        name = itemId ? `${itemId} · ${baseName}` : baseName;
        icon = "checks";
        if (status) mark = <CheckMark key={`${ownerTask ?? task}/${itemId}`} named look={lookOf(status, checking)} square="sm" />;
        break;
      }
    }
    const prefix = otherTask && shown.kind !== "task" ? `${otherTask} · ` : "";
    const tip = shown.kind === "file" ? shown.path
      : shown.kind === "analysis-check" ? (shown.place.check ? `${name} · ${shown.place.check}` : name)
      : name;
    if (task === ANALYSIS_DESK && prefix && shown.kind !== "task-overview") return { name, accessibleName: prefix + name, icon, tone, mark, tip: prefix + tip };
    return { name: prefix + name, icon, tone, mark, tip: prefix + tip };
  };
}

/** An automation's name on a tab, after which run of it is open: a name cut short keeps the run. */
const ofRun = (t: TFunction<"reader">, run: number | undefined, name: string) => run === undefined ? name : `${t("automations:runs.number", { number: run })} · ${name}`;

export function usePresentedTab(ref: TabRef, describe: ReturnType<typeof useTabPresentation>) {
  const { t } = useTranslation("reader");
  const id = ref.kind === "automation-preview" ? ref.id : ref.kind === "automation" ? ref.automationId : null;
  const automation = useAutomation(id).data;
  const task = useReaderTask(ref.kind === "task" ? ref.owner : null);
  const check = ref.kind === "checklist" ? ref : undefined;
  const owner = check?.owner ?? "";
  const checklist = useCheckTabRead(check?.itemId ? "" : owner);
  const first = checklist.state === "ready" ? checklist.item : undefined;
  const history = useCheckItemHistory(owner, check?.itemId || first?.id || "", check?.seq);
  const presentation = describe(ref, history.data);
  // The open body fetches the frame; the tab only follows its cached title.
  const deliverable = useDeliverableRead(deliverableFrame, ref.kind === "deliverable" || ref.kind === "deliverable-diff"
    ? { id: ref.deliverableId, ...(ref.version === undefined ? {} : { version: String(ref.version) }) }
    : {}, false);
  if (ref.kind === "deliverable-diff") {
    const reference = gitReference(deliverable.data?.parts.find(part => part.label === ref.part));
    if (reference?.kind !== ref.gitKind) return presentation;
    const heading = t(ref.gitKind === "pr" ? "deliverable.gitPr" : "deliverable.gitCommit");
    const name = `${heading} ${reference.ref} · ${t("deliverable.version", { n: ref.version })}`;
    const tip = deliverable.data ? `${deliverable.data.deliverable.name} — ${name}` : name;
    return { ...presentation, name, tip };
  }
  const name = (automation && ofRun(t, "run" in ref ? ref.run : undefined, automation.name)) ?? task?.title ?? deliverable.data?.deliverable.name;
  return name ? { ...presentation, name, tip: name } : presentation;
}

export function PresentedItemTab({ refOfTab, describe, ...props }: Omit<Parameters<typeof ItemTab>[0], "kind" | "icon" | "name"> & {
  refOfTab: TabRef; describe: ReturnType<typeof useTabPresentation>;
}) {
  const presentation = usePresentedTab(refOfTab, describe);
  return <ItemTab {...props} {...presentation} kind={refOfTab.kind} />;
}

/** A desk column's tab: its name shortens in a bar with no room for every name, it moves to make room for a tab being
 *  dragged (the only thing it animates), leaves a bar with no room for it even so, and lays no ground while it is the place a dragged tab left (center.css). */
const DESK_TAB = "min-w-(--desk-tab-min) data-desk-tucked:hidden transition-transform duration-(--motion-base) data-active:transition-transform [&:not([data-active]):active]:duration-(--motion-base) motion-reduce:transition-none motion-reduce:data-active:transition-none data-desk-dragging:bg-transparent! not-data-active:data-desk-menu:bg-hover not-data-active:data-desk-menu:text-ink";

/** One opened item's tab: its face shows the item, its × closes it. */
export function ItemTab({ kind, icon, tone = "text-muted", mark, name, accessibleName, tip = name, active, onPick, onClose, desktopId, fresh, tabProps }: {
  kind: string;
  icon: IconName;
  tone?: string;
  mark?: ReactNode;
  name: string;
  accessibleName?: string;
  tip?: string;
  active: boolean;
  onPick?: () => void;
  onClose?: () => void;
  desktopId?: string;
  fresh?: boolean;
  tabProps?: Pick<React.ComponentProps<"button">, "id" | "tabIndex" | "aria-controls">;
}) {
  const { t } = useTranslation("ui");
  const closeLabel = t("inbox.tabs.close", { name: accessibleName ?? name });
  // Of the tabs several panes show, the key closes one, which moves with the focus: read as the pointer or focus comes.
  const [front, setFront] = useState(false);
  const readFront = desktopId ? () => setFront(frontDeskTab()?.id === desktopId) : undefined;
  return (
    <div data-inbox-tab={kind} data-desk-tab={desktopId} data-desk-fixed={desktopId && kind in kinds && isFixedKind(kind as keyof typeof kinds) ? "" : undefined} data-active={active || undefined}
      className={cn(ITEM_TAB, desktopId && DESK_TAB)}>
      <button
        type="button"
        role="tab"
        aria-label={accessibleName}
        aria-selected={active}
        onClick={onPick}
        className={cn("flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-control pe-1 text-left", desktopId && "cursor-grab touch-none active:cursor-grabbing")}
        // A tip that only repeats the name shows where the name is cut (a title does that itself).
        {...(tip === name ? { title: name } : inboxTip(tip))}
        {...tabProps}
      >
        {mark ?? <Icon name={icon} data-inbox-tab-icon className={tone} />}
        {/* As wide as its bolder self whether shown or not, as TabLabel's, so choosing a tab moves none beside it. */}
        <span data-inbox-tab-name data-text={name} className="grid min-w-0 grid-cols-[minmax(0,auto)] after:invisible after:h-0 after:overflow-hidden after:font-medium after:whitespace-nowrap after:content-[attr(data-text)_/_'']">
          <span className="truncate">{name}</span>
        </span>
        {fresh && <NewDot><span className="sr-only">{t("inbox.tabs.historyUpdated")}</span></NewDot>}
      </button>
      {onClose && <button
        type="button"
        data-inbox-tab-close
        aria-label={closeLabel}
        onClick={onClose}
        className={cn(ITEM_TAB_CLOSE, "size-5 text-soft in-data-active:text-muted")}
        {...inboxTip(closeLabel)}
        {...tipKey((desktopId ? front : active) ? closeTabShortcut() : undefined)}
        onPointerEnter={readFront}
        onFocus={readFront}
      >
        <Icon name="close" className="size-3" />
      </button>}
    </div>
  );
}

const renderFileProse = (words: string) => <MarkdownBody text={words} task={null} onFollow={openTaskLink} />;

type TabBodyProps = {
  task: string;
  project: string;
  files?: FilesTask;
  context?: ContextTask;
  activeTab: TabRef<ItemKind>;
  deliverables?: OpenTaskData["deliverables"];
  showSource: boolean;
  onShowSource: (next: boolean) => void;
  inPanel?: boolean;
};

export function OpenTaskTabBody(props: TabBodyProps) {
  const { task, activeTab } = props;
  const fileEntry = useViewerEntry();
  // The files tab stands at the URL: the folder it opens at, and what is opened over it.
  const onFiles = useViewStore(state => activeTab.kind === "files" && state.reader.pane === "files");
  const filesPath = useViewStore(state => onFiles && state.filePath?.taskId === task ? state.filePath.path : undefined);
  const filesView = useViewStore(state => onFiles ? state.view : null);
  // Another point of the same check is the check's own to go on to (CheckStage).
  const point = activeTab.kind === "check-catalog" ? `${activeTab.check ?? ""}:${activeTab.path ?? ""}` : "";
  const desk = useContext(DeskTabsContext);
  const takesKeys = useDeskTabTakesKeys(desk, activeTab), current = takesKeys || !!props.inPanel;
  return <OpenedPlace id={`${task}:${tabId(activeTab)}:${point}`} within={task}>
    <TabBody {...props} current={current} fileEntry={fileEntry} filesPath={filesPath} filesView={filesView} />
  </OpenedPlace>;
}

const TabBody = memo(function TabBody({
  task,
  project,
  files,
  context,
  deliverables,
  activeTab,
  showSource,
  onShowSource,
  inPanel = false,
  fileEntry,
  filesPath,
  filesView,
  current,
}: TabBodyProps & { /** The tab a key is meant for. */ current: boolean; fileEntry: ReturnType<typeof useViewerEntry>; filesPath?: string; filesView: string | null }) {
  const desk = useContext(DeskTabsContext);
  if (activeTab.kind === "file") {
    const { view } = tabAddress(task, activeTab);
    const target = view ? viewerTarget(view) : null;
    const { path } = activeTab;
    const owner = tabOwner(task, activeTab);
    return (
      <ViewerEntryId key={`${fileEntry ?? ""}:${tabId(activeTab)}`} value={fileEntry}>
        {target?.kind === "file" && (target.where === "code" || target.reads === "diff")
          ? <DockedFileViewer target={target} renderProse={renderFileProse} onFollow={openTaskLink} />
          : <CenterFileViewer owner={owner} path={path}
              tabLabel={labelForFile(owner === task ? deliverables ?? [] : [], path)}
              showSource={showSource}
              onShowSource={onShowSource} />}
      </ViewerEntryId>
    );
  }

  if (activeTab.kind === "deliverable") {
    const { deliverableId } = activeTab;
    const changeView = inPanel
      ? (changes: DeliverableView) => changePhoneTab(task, activeTab, changes)
      : desk ? (changes: DeliverableView) => changeDeskTab(desk, activeTab, changes) : undefined;
    return (
      <DeliverableStage
        key={deliverableId}
        target={{ kind: "deliverable", id: deliverableId, ...deliverableViewOf(activeTab) }}
        onFollow={openTaskLink}
        presentation={inPanel ? "panel" : "pane"}
        onViewChange={changeView}
      />
    );
  }

  if (activeTab.kind === "deliverable-html") {
    return <DeliverableHtml key={tabId(activeTab)} target={activeTab} />;
  }

  if (activeTab.kind === "deliverable-diff") {
    return (
      <ViewerEntryId key={tabId(activeTab)} value={fileEntry}>
        <DeliverableGitDiff target={activeTab} onFollow={openTaskLink} inPanel={!!inPanel} />
      </ViewerEntryId>
    );
  }

  if (activeTab.kind === "automation") {
    return <AutomationTab key={tabId(activeTab)} task={task} tab={activeTab} inPanel={inPanel}
      onDeleted={() => desk && !inPanel ? closeDeskTabById(desk, tabId(activeTab)) : closePhoneTab(task, tabId(activeTab))} />;
  }

  if (activeTab.kind === "files") {
    return files ? <FilesPane inPanel={inPanel} key={task} task={files} project={project} path={filesPath ?? activeTab.path ?? ""} view={inPanel ? null : filesView} entry={fileEntry} /> : <RegionSkeleton shape="reports" />;
  }

  if (activeTab.kind === "context") {
    return context ? <ContextTab key={task} task={context} /> : <RegionSkeleton shape="reports" />;
  }

  if (activeTab.kind === "stats") {
    return (
      <div ref={measureScrollGutter} data-sheet-scroll data-widget-page="stats" className="min-h-0 flex-1 overflow-auto scroll-gutter">
        <div data-reading-column="" className={COLUMN.body}>
          <TurnWordsScope>
            <TaskStats taskId={task} />
          </TurnWordsScope>
        </div>
      </div>
    );
  }

  if (activeTab.kind === "check-catalog") {
    return <CheckCatalog task={{ id: task, projectId: project }} owner={tabOwner(task, activeTab)} view={activeTab} />;
  }

  if (activeTab.kind === "turns") {
    const owner = tabOwner(task, activeTab);
    return <>
      {task !== ANALYSIS_DESK && (inPanel ? <HeadAction><CheckCatalogButton taskId={owner} /></HeadAction>
        : <PaneBar className="pane-side"><div className="flex justify-end"><CheckCatalogButton taskId={owner} /></div></PaneBar>)}
      <DeskTabReading key={`${task}:${owner}`} desk={desk} tabId={tabId(activeTab)}><OpenTaskTurnsBody taskId={owner} focusedTurn={activeTab.turnKey} /></DeskTabReading>
    </>;
  }

  const id = tabId(activeTab);
  const change = <K extends ItemKind>(tab: TabRef<K>, changes: Partial<TabRef<K>>, stepped: boolean) => {
    const write = stepped ? "step" : "over";
    if (inPanel) changePhoneTab(task, tab, changes, write);
    else if (desk) changeDeskTab(desk, tab, changes, write);
  };
  if (activeTab.kind === "app-automations") {
    const { Surface } = taskAutomationsSurface;
    return <DeskTabReading key={`${task}:${id}`} desk={desk} tabId={id}><Surface task={task} /></DeskTabReading>;
  }

  if (activeTab.kind === "app-automation-calendar") {
    const { Surface } = taskCalendarSurface;
    return <DeskTabReading key={`${task}:${id}`} desk={desk} tabId={id}><Surface task={task} /></DeskTabReading>;
  }

  if (activeTab.kind === "app-changes") {
    const { Surface } = taskChangesSurface;
    return <DeskTabReading key={`${task}:${id}`} desk={desk} tabId={id}>
      <Surface task={task} seq={activeTab.seq} current={current} onMove={({ seq }) => change(activeTab, { seq }, changeHistoryMoved({ seq: activeTab.seq }, { seq }))} /></DeskTabReading>;
  }

  if (activeTab.kind === "app-group") {
    const { Surface } = taskGroupSurface;
    return <DeskTabReading key={`${task}:${id}:${activeTab.group}`} desk={desk} tabId={id}>
      <Surface task={task} group={activeTab.group} seq={activeTab.seq} current={current} onMove={(to) => {
        const place = { group: activeTab.group, seq: activeTab.seq };
        change(activeTab, to, changeHistoryMoved(place, { ...place, ...to }));
      }} /></DeskTabReading>;
  }

  if (activeTab.kind === "change-history" || activeTab.kind === "change-list") {
    const { Surface } = changeListSurface;
    return <DeskTabReading key={id} desk={desk} tabId={id}><Surface whole={activeTab.kind === "change-history"} place={activeTab.changes} current={current}
      onChange={(changes) => change(activeTab, { changes }, changeHistoryMoved(activeTab.changes, changes))} /></DeskTabReading>;
  }

  if (activeTab.kind === "automation-list") {
    const { Surface } = automationListSurface;
    return <DeskTabReading key={id} desk={desk} tabId={id}><Surface task={task} view={activeTab}
      onChange={(view) => change(activeTab, view, automationsStepped(activeTab.automations, view.automations))} /></DeskTabReading>;
  }

  const owner = tabOwner(task, activeTab);
  return <DeskTabReading key={id} desk={desk} tabId={id}>
    {task !== ANALYSIS_DESK && <CheckTabBar owner={owner} task={task} />}
    <OpenTaskChecklistBody taskId={owner} itemId={activeTab.itemId} seq={activeTab.seq} inPanel={inPanel} showTitle={!inPanel || owner !== task} />
  </DeskTabReading>;
});

/** The list one thing was opened from: where it already stands, else in the place of the button that goes back to it. */
const backToList = (task: string, kind: AddedTab) => addInboxTab(task, kind, deskSourceSlot() ?? undefined);

/**
 * One automation beside a task: over it, the way back to the automations where their tab is open, else to what they came
 * to, with the way on to them at the end; over a run of it, back to its results.
 */
function AutomationTab({ task, tab, inPanel, onDeleted }: { task: string; tab: TabRef<"automation">; inPanel: boolean; onDeleted: () => void }) {
  const { t } = useTranslation("automations");
  const id = tab.automationId, shown = useAutomationTab(task, tab, inPanel);
  const name = useCachedAutomationList().data?.automations.find(each => each.id === id)?.name;
  const { view, show } = shown, listed = useAutomationListOpen();
  const back = listed ? { back: t("list.title"), onBack: openAutomations } : { back: t("taskTab.title"), onBack: () => backToList(task, "app-automations") };
  const screen = !listed && <GearButton data-automations-open-screen {...inPanel ? { label: t("openInScreen"), onClick: () => openAutomationInFace(id, view) }
    : { label: t("openScreen"), onClick: openAutomations }} />;
  return <>
    <PaneBar className="pane-side">{view.run === undefined ? <DetailBar {...back}><HeadAction>{screen}</HeadAction></DetailBar>
      : <RunBar id={id} name={name} run={view.run} show={show} onBack={() => show(automationResults)}>{screen}</RunBar>}</PaneBar>
    <LazyAutomationWindow id={id} mode="embedded" tab={shown} onDeleted={onDeleted} />
  </>;
}

/** Over one check beside a task: back to the list its checks stand in, and on to the checks to reuse. */
function CheckTabBar({ task, owner }: { task: string; owner: string }) {
  const { t } = useTranslation("reader");
  return <PaneBar className="pane-side"><DetailBar back={t("turns.checklist.back")} onBack={() => backToList(task, "turns")}><HeadAction><CheckCatalogButton taskId={owner} /></HeadAction></DetailBar></PaneBar>;
}

/** Keeps a desk tab's place in its reading; a phone's panel keeps its own. */
function DeskTabReading({ desk, tabId, children: body }: { desk: string | null; tabId: string; children: ReactNode }) {
  const reading = useDeskTabReading(desk, tabId);
  return reading ? <ViewerReadingScope value={reading}>{body}</ViewerReadingScope> : body;
}

function OpenTaskTurnsBody({ taskId, focusedTurn }: { taskId: string; focusedTurn?: string }) {
  const { t } = useTranslation("reader");
  const { turns, checklist, hasOlderTurns, checksLoading, turnsLoading, loadOlderTurns, loadingOlderTurns, failure, retry } = useTaskTurnChecks(taskId, focusedTurn);
  const asked = useInboxStore(state => state.turnsAsked?.taskId === taskId ? state.turnsAsked : null);
  const onShown = useInboxStore(state => state.finishTurnsAsked);
  const { value: openCheck } = useVisibleTaskTab(taskId, ref => ref.kind === "checklist" ? openCheckKey(ref.itemId, ref.seq) : undefined);
  const { initial, note } = useViewerReading();
  // Asked for, the list goes to that turn instead of where it was last read.
  const [place] = useState(() => asked ? { ...initial, scroll: undefined } : initial);
  const scroll = useComposedRefs<HTMLDivElement>(useViewerScroll({ initial: place, note }), measureScrollGutter);
  const onFolds = useCallback((unfolded: string[]) => note({ unfolded }), [note]);

  const hasTurns = !!checklist && (turns.length > 0 || hasOlderTurns);
  return (
    // The rows hang: their ground reaches past the line their words stand on.
    <div ref={scroll} data-sheet-scroll data-widget-page="turns" className="min-h-0 flex-1 overflow-auto scroll-gutter-ground">
      <div data-reading-column="" className={COLUMN.body}>
        {hasTurns ? <TurnWordsScope><NewsList deps={[turns, checklist]}>
          <TurnCheckIndexList taskId={taskId} checklist={checklist} turns={turns} mode="tab"
            focusedTurn={focusedTurn} openCheck={openCheck} opening={{ asked, onShown, kept: place?.unfolded, onFolds }} hasOlderTurns={hasOlderTurns} onLoadOlder={() => void loadOlderTurns()}
            loadingOlder={loadingOlderTurns} onJumpTurn={key => jumpFromInboxTurns(taskId, key)}
            onSelectItem={(id, seq) => openInboxCheck(taskId, id, seq)} />
        </NewsList></TurnWordsScope> : checksLoading || turnsLoading ? <RegionSkeleton shape="checklist" />
          : !failure && <Message tone="empty" title={t("turns.navigation.empty")} />}
        {failure && <ReadFailure error={failure} retry={retry} />}
      </div>
    </div>
  );
}

/** The list of the deliverables and the other files, and the file the URL opens over it. */
function FilesPane({ task, project, path, view, entry, inPanel }: {
  task: FilesTask; project: string; path: string; view: string | null; entry: ReturnType<typeof useViewerEntry>; inPanel?: boolean;
}) {
  const content = useRef<HTMLDivElement>(null);
  const placing = useRef<string | null>(null);
  const { noteScroll } = useReaderRestoration(content, true, task.id, "files", path, task.id, true, fixedHeader, fixedHeader, placing);
  const scroller = useComposedRefs<HTMLDivElement>(content, measureScrollGutter);
  // The files sheet is the reader's own, so it keeps the reader's style scope. The file viewer opened over it stands
  // outside that scope, on its own opaque surface.
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div data-inbox-center className="contents">
        <div ref={scroller} data-sheet-scroll data-widget-page="files" data-reader-content className="min-h-0 flex-1 overflow-auto text-base scroll-gutter [overflow-wrap:anywhere]"
          onScroll={(event) => noteScroll(event.currentTarget.scrollTop)}>
          <div data-reading-column="" className={COLUMN.body}>
            <FilesTab task={task} path={path} named={inPanel} />
          </div>
        </div>
      </div>
      <ViewerAt task={{ id: task.id, projectId: project }} address={view} entry={entry} renderProse={renderFileProse} onFollow={openTaskLink} />
    </div>
  );
}

// Context shares the reader's navigation step and reference restoration, with a fixed tab bar.
const fixedHeader = () => {};
function ContextTab({ task }: { task: ContextTask }) {
  const content = useRef<HTMLDivElement>(null);
  const placing = useRef<string | null>(null);
  const { noteScroll } = useReaderRestoration(content, true, task.id, "about", null, task.id, true, fixedHeader, fixedHeader, placing);
  const scroller = useComposedRefs<HTMLDivElement>(content, measureScrollGutter);
  return (
    <div ref={scroller} data-sheet-scroll data-widget-page="context" data-reader-content className="min-h-0 flex-1 overflow-auto scroll-gutter"
      onScroll={event => noteScroll(event.currentTarget.scrollTop)}>
      <div data-reading-column="" className={cn(COLUMN.body, "text-sm")}>
        <ContextPage task={task} onFollow={openTaskLink} />
      </div>
    </div>
  );
}

function useCheckTabRead(taskId: string, itemId?: string): CheckStageChecklist {
  const root = useWorkspaceInfo(info => info.root);
  const history = useTaskHistory(root, taskId);
  const last = history.data?.pages[0]?.checklist;
  const read = useChecklistRead(taskId, last);
  const checklist = read.data?.checklist;
  const ordered = useMemo(() => checklist ? orderedCheckItems(checklist) : [], [checklist]);
  const item = (itemId ? ordered.find(entry => entry.item.id === itemId) : ordered[0])?.item;
  // A held checklist stands while it is read again; only a first read without data waits or fails.
  if (read.data !== undefined || (history.data !== undefined && last === undefined)) {
    return { state: "ready", item };
  }
  const waitingOn = history.data === undefined ? history : read;
  if (waitingOn.isError) {
    return { state: "failed", error: waitingOn.error, retry: () => waitingOn.refetch({ cancelRefetch: false }) };
  }
  return { state: "pending" };
}

/** The check a tab is on: the one it names, or the task's first. */
function useOpenedCheck(taskId: string, named: string) {
  const checklist = useCheckTabRead(taskId, named);
  return { checklist, itemId: named || (checklist.state === "ready" ? checklist.item?.id : undefined) };
}

function OpenTaskChecklistBody({ taskId, itemId, seq, inPanel, showTitle }: { taskId: string; itemId: string; seq?: number; inPanel: boolean; showTitle: boolean }) {
  const { t } = useTranslation(["ui", "reader"]);
  const task = useReaderTask(taskId);
  const { task: readTask } = useReferenceTask(taskId, !task);
  const projectId = task?.projectId ?? readTask?.projectId;
  const { checklist, itemId: resolvedId } = useOpenedCheck(taskId, itemId);

  if (resolvedId) {
    return (
      <CheckStage
        key={`${taskId}/${resolvedId}`}
        target={{ kind: "checklist", task: taskId, item: resolvedId, seq }}
        checklist={checklist}
        projectId={projectId}
        presentation={inPanel ? "panel" : "pane"}
        showTitle={showTitle}
      />
    );
  }

  if (checklist.state === "failed") {
    return (
      <div className="flex min-h-0 flex-1 flex-col p-4">
        <ReadFailure error={checklist.error} what={t("reader:turns.checklist.unread")} retry={checklist.retry} size="region" />
      </div>
    );
  }

  if (checklist.state === "pending") {
    return (
      <div className="p-6">
        <RegionSkeleton shape="checklist" />
      </div>
    );
  }

  return (
    <div className="flex flex-1 items-center justify-center p-8">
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
  const { body, failed, file, canToggleSource, takes } = useTabFile(owner, path, showSource);
  const showPath = path !== tabLabel;
  const narrow = useNarrow();
  const attachScroll = useViewerScroll(useViewerReading());
  const fileScroll = useComposedRefs<HTMLDivElement>(attachScroll, measureScrollGutter);
  const date = file && formatLogTime(file.at, i18n.language);
  const hasTools = canToggleSource || takes.text !== null || !!takes.save;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {(!failed || showPath || date || hasTools) && <div ref={panelBar} data-inbox-subbar data-inbox-file-bar data-panel-bar="" className="flex flex-none flex-wrap items-center gap-x-2 gap-y-1 py-1">
        {/* The path takes its width first: what no longer fits beside it goes to the next line. */}
        {showPath && (
          <span className="flex min-w-0 items-center gap-2">
            <Icon name={iconForFile(path)} className="text-soft" />
            <span className="min-w-0 truncate font-mono text-muted" {...inboxTip(path)}>{path}</span>
          </span>
        )}
        {date && (
          <span data-inbox-file-date className="whitespace-nowrap tabular-nums text-soft" {...inboxTip(date)}>
            {date}
          </span>
        )}
        <div className="ms-auto flex flex-none items-center gap-1">
          <ViewMarks source={canToggleSource && { value: showSource, onChange: onShowSource }} />
          <HeadTakes takes={takes} words={!narrow} />
        </div>
      </div>}
      <div ref={fileScroll} data-sheet-scroll data-inbox-file-scroll className="min-h-0 flex-1 overflow-auto scroll-gutter-bleed">
        {body}
      </div>
    </div>
  );
}
