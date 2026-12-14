import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { deliverablePartPath, totalTokenCounters, type ChecklistSummary, type ChecklistVerdictVersionRef, type TaskChecklistView } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { useWaited } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useLiveRun, usePeopleStatusFor, useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { turnResources } from "@/data/turns";
import type { Task, TaskDetail } from "@/data/types";
import { agentModelName } from "@/domain/agent-label";
import { startOrderOf, waitersOf } from "@/domain/start-order";
import { WORK_FOLDER, baseName, folderOf, isMedia, type FileShelves, type TaskFile } from "@/domain/task-files";
import { childProgress, type TaskIndex } from "@/domain/tasks";
import { formatLogTime } from "@/domain/time";
import { tokenText } from "@/domain/tokens";
import { useCachedAutomationList, useTaskAutomationRuns } from "@/features/automations/data";
import { openAutomation } from "@/features/automations/open";
import { outcomeWord } from "@/features/automations/words";
import { useActivityText, useDuration } from "@/features/people/labels";
import { FamilyTree } from "@/features/reader/FamilyTree";
import { liveRuns } from "@/domain/working";
import { Worked } from "@/features/reader/turns/TaskStats";
import { Thumb } from "@/features/reader/files/FilesTab";
import { useShelfSheet } from "@/features/reader/files/file-shelves";
import { TurnWordsScope, useTaskMarks } from "@/features/reader/turns/task-facts";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { useTurnWords } from "@/features/reader/turns/turn-words";
import { cn } from "@/lib/utils";
import { openTaskLink } from "@/state/bootstrap";
import { useViewStore } from "@/state/view-store";
import { iconForFile } from "./side-preview";
import { useSideTaskData, type DeliverableSummary, type SideDeliverable } from "./side-shared";
import { CHECK_MARK, CHECK_TONE, CHECK_RANK, countChecks } from "@/features/reader/turns/Checklist";
import { deliverableTypeBadge } from "@/features/reader/DeliverablePartView";
import { VerdictSquare } from "@/features/reader/VerdictSquare";
import type { RightPlacement } from "./column-width";
import { useRightPeek } from "./right-peek";
import {
  openInboxCheck,
  openInboxDeliverable,
  openInboxFile,
  openInboxFiles,
  openInboxPage,
  tabFromView,
  type InboxPage,
  type InboxSectionKey,
  useInboxStore,
} from "./state";
import { TaskLine } from "./TaskLine";
import { PinIcon } from "./ui/pin-icon";
import { inboxTip } from "./ui/tooltip";

type CheckItem = TaskChecklistView["groups"][number]["items"][number];
type AutomationRun = NonNullable<ReturnType<typeof useTaskAutomationRuns>["data"]>[number];
type AgentRun = ReturnType<typeof usePeopleStatusFor>["runs"] extends ReadonlyMap<string, infer R> ? R : never;
type RelatedTask = Pick<Task, "id" | "title" | "state" | "ball"> & { rowFacts: Task["rowFacts"] | null };

/** One record a card can list. Its key is what the new-arrival marks remember it by. */
type Item =
  | { kind: "agent"; key: string; run: AgentRun }
  | { kind: "check"; key: string; item: CheckItem; path: string | null }
  | { kind: "deliverable"; key: string; item: DeliverableSummary }
  | { kind: "file"; key: string; file: TaskFile; label: string }
  | { kind: "made"; key: string; automationId: string; name: string }
  | { kind: "run"; key: string; run: AutomationRun; name: string }
  | { kind: "task"; key: string; task: RelatedTask; role: DependencyRole };

/** How a task bears on the start of the one read: it is waited for, it waits for this one, or it was waited for and is finished. */
type DependencyRole = "waitsFor" | "waiter" | "done";
type Lists = ReturnType<typeof useSideTaskData>["lists"];

/** Compact figure and semantic tone shown on the collapsed right strip. */
type WidgetBrief = {
  value: string;
  tone?: "working" | "ng" | "done";
  ng?: number;
};

/**
 * A card of the right column. `rows` show at rest, `rest` behind "n more", `folded` behind "OK n" (passed checks).
 * `signature` lists every record with its version, so a record whose line is new reads as arrived.
 */
type Widget = {
  key: InboxSectionKey;
  icon: IconName;
  count?: number;
  brief?: WidgetBrief;
  /** The task tree's card: how many of the task's children are finished; absent when it has none. */
  progress?: { done: number; total: number };
  rows: Item[];
  rest: Item[];
  folded: Item[];
  signature?: string;
};

export type WidgetFacts = {
  task: Task;
  detail: TaskDetail | undefined;
  index: TaskIndex;
  lists: Lists;
  checklist: TaskChecklistView | undefined;
  deliverables: readonly SideDeliverable[];
  deliverableEntities?: readonly DeliverableSummary[];
  agentRuns: readonly AgentRun[];
  automationRuns: readonly AutomationRun[] | undefined;
  automationNames: ReadonlyMap<string, string>;
  hasStats: boolean;
};

/** How many records each card lists at rest; the rest wait behind "n more". */
const AT_REST = 3;
const capCount = (n: number) => (n > 99 ? "99+" : String(n));
const ITEM_SEP = "\n";
const signatureOf = (items: readonly Item[], version: (item: Item) => string) =>
  items.map((item) => `${item.key}@${version(item)}`).join(ITEM_SEP);
const signedKey = (line: string) => line.slice(0, line.lastIndexOf("@"));

/** How far a level of the task tree stands in from the one above (--inbox-sp-3): the column is narrow, and the branch lines carry the levels. */
const TREE_STEP = 12;

function widget(key: InboxSectionKey, icon: IconName, items: Item[], extra: Partial<Widget> = {}, limit = AT_REST): Widget {
  return { key, icon, rows: items.slice(0, limit), rest: items.slice(limit), folded: [], ...extra };
}

/**
 * The one place that decides which cards show and what each lists, in the fixed order the user judges a task:
 * is it still running, did the checks pass, what came out, where it sits among its parent and children, what its start
 * waits for. A card with nothing in it is left out.
 */
export function widgetsOf(facts: WidgetFacts): Widget[] {
  const { task, detail, index, lists, checklist, deliverables, deliverableEntities, agentRuns, automationRuns, automationNames, hasStats } = facts;
  const list: Widget[] = [];

  if (agentRuns.length) {
    list.push(
      widget("running", "play", agentRuns.map((run) => ({ kind: "agent", key: run.id, run })), {
        brief: { value: capCount(agentRuns.length), tone: "working" },
      }),
    );
  }

  if (checklist && countChecks(checklist.summary) > 0) {
    const { ok, ng } = checklist.summary;
    const total = countChecks(checklist.summary);
    const tone: WidgetBrief["tone"] = ng > 0 ? "ng" : ok === total ? "done" : undefined;
    type CheckEntry = Extract<Item, { kind: "check" }>;
    const all: CheckEntry[] = checklist.groups
      .flatMap((group) => group.items.map((item): CheckEntry => ({ kind: "check", key: item.id, item, path: group.path ?? null })))
      .filter((entry) => entry.item.status !== "excluded")
      .sort((a, b) => CHECK_RANK[a.item.status] - CHECK_RANK[b.item.status]);
    const pending = all.filter((entry) => entry.item.status !== "ok");
    const passed = all.filter((entry) => entry.item.status === "ok");
    const shown = pending.length > 0 ? pending : passed;
    const folded = pending.length > 0 ? passed : [];
    list.push(
      widget("checklist", "checks", shown, {
        folded,
        brief: { value: `${capCount(ok)}/${capCount(total)}`, ...(tone ? { tone } : {}), ...(ng > 0 ? { ng } : {}) },
        signature: signatureOf(all, (entry) => (entry.kind === "check" ? entry.item.status : "")),
      }, pending.length > 0 ? AT_REST : 6),
    );
  }

  if (deliverableEntities && deliverableEntities.length > 0) {
    const ordered: Item[] = [...deliverableEntities]
      .sort((a, b) => {
        const dropDiff = Number(!!a.dropped_at) - Number(!!b.dropped_at);
        if (dropDiff !== 0) return dropDiff;
        return (b.updated_at ?? "").localeCompare(a.updated_at ?? "");
      })
      .map((item): Item => ({ kind: "deliverable", key: item.id, item }));
    list.push(
      widget("artifacts", "folder", ordered, {
        count: deliverableEntities.length,
        brief: { value: capCount(deliverableEntities.length) },
        signature: signatureOf(ordered, (entry) => (entry.kind === "deliverable" ? `${entry.item.latest ?? 0}:${entry.item.updated_at ?? ""}` : "")),
      }, 6),
    );
  } else if (deliverables.length) {
    const newest = [...deliverables]
      .sort((a, b) => b.file.at.localeCompare(a.file.at))
      .map((entry): Item => ({ kind: "file", key: entry.file.name, file: entry.file, label: entry.label }));
    list.push(
      widget("artifacts", "folder", newest, {
        count: deliverables.length,
        brief: { value: capCount(deliverables.length) },
        signature: signatureOf(newest, (entry) => (entry.kind === "file" ? (entry.file.revision ?? entry.file.at) : "")),
      }),
    );
  }

  const runs = (automationRuns ?? [])
    .filter((run) => run.state !== "skipped")
    .sort((a, b) => Number(b.state === "failed") - Number(a.state === "failed") || b.at.localeCompare(a.at));
  if (task.madeBy || runs.length) {
    const made: Item[] = task.madeBy
      ? [{ kind: "made", key: `made:${task.madeBy.automationId}`, automationId: task.madeBy.automationId, name: task.madeBy.name || automationNames.get(task.madeBy.automationId) || task.madeBy.automationId }]
      : [];
    const runItems = runs.map((run): Item => ({
      kind: "run",
      key: `${run.automationId}:${run.number}`,
      run,
      name: automationNames.get(run.automationId) ?? run.automationId,
    }));
    list.push(
      widget("automations", "reload", [...made, ...runItems], {
        count: runs.length || undefined,
        brief: runs.length > 0 ? { value: capCount(runs.length) } : undefined,
        signature: automationRuns ? signatureOf(runItems, (entry) => (entry.kind === "run" ? entry.run.state : "")) : undefined,
      }, made.length + 2),
    );
  }

  // The tree shows where there is a family to show (main's rule, related-lists.ts). The children's figure is the
  // server's count (childProgress) and nothing else, so the strip, the heading and the tooltip cannot disagree.
  if (lists?.family?.entry) {
    const progress = childProgress(task.id, index);
    const counted = progress.total > 0;
    list.push(
      widget("family", "family", [], counted
        ? {
            progress,
            brief: { value: `${capCount(progress.done)}/${capCount(progress.total)}`, ...(progress.done === progress.total ? { tone: "done" as const } : {}) },
          }
        : {}),
    );
  }

  const order = startOrderOf(task, index);
  const dependencies: Item[] = [
    ...(order?.after.filter((each) => !each.finished) ?? []).map((each): Item => ({ kind: "task", key: `after:${each.id}`, task: each, role: "waitsFor" })),
    ...waitersOf(task.id, index).map((each): Item => ({ kind: "task", key: `waiter:${each.id}`, task: each, role: "waiter" })),
    ...(order?.after.filter((each) => each.finished) ?? []).map((each): Item => ({ kind: "task", key: `after:${each.id}`, task: each, role: "done" })),
  ];
  if (dependencies.length) list.push(widget("dependencies", "swap", dependencies, { count: dependencies.length }));

  if (hasStats || agentRuns.length) list.push(widget("stats", "activity", []));

  const context = detail?.values.context;
  if (typeof context === "string" && context.trim()) list.push(widget("context", "file", []));

  return list;
}

/**
 * Whether the Files entry stands where the artifacts card would be: the task has files to open, but its card has no
 * deliverable to list them under. The phone's details and the desktop's right column read the same rule.
 */
export function showsFilesEntry(widgets: readonly Widget[], detail: TaskDetail | undefined): boolean {
  return !widgets.some((card) => card.key === "artifacts") && !!detail?.files.length;
}

/**
 * Without deliverable entities, expanding the card lists every task file, so "more" counts all files beyond the
 * visible rows: the hidden deliverables, the folder's other files (logs, data) and the work files.
 */
export function filesBeyondRows(card: Widget, shelves: FileShelves): number {
  return Math.max(0, shelves.folder.length + shelves.work.length - card.rows.length);
}

/** Whether the column has anything to draw: a card, or the Files entry standing in for a missing one. */
export function hasRightContent(widgets: readonly Widget[], detail: TaskDetail | undefined): boolean {
  return widgets.length > 0 || showsFilesEntry(widgets, detail);
}

type OpenTaskData = ReturnType<typeof useSideTaskData> & { task: Task };

const EMPTY_WIDGETS: Widget[] = [];
const NO_AGENT_RUNS: readonly AgentRun[] = [];
const NO_AUTOMATION_NAMES: ReadonlyMap<string, string> = new Map();

/** Everything the cards are made from, read for the opened task. */
export function useWidgets({ task, detail, index, lists, deliverables, deliverableEntities }: OpenTaskData) {
  const root = useWorkspaceInfo((info) => info.root);
  const { id } = task;
  const history = useTaskHistory(root, id);
  const lastCheck = history.data?.pages[0]?.checklist;
  const checkQuery = useChecklistRead(id, lastCheck);
  const noChecklist = !!history.data && lastCheck === undefined;
  const checksLoading = !noChecklist && (history.isPending || checkQuery.isPending);
  const automationQuery = useTaskAutomationRuns(id);
  const automationRuns = automationQuery.data;
  const cachedAutomations = useCachedAutomationList().data?.automations;
  const automationNames = useMemo(
    () => (cachedAutomations?.length ? new Map(cachedAutomations.map((item) => [item.id, item.name])) : NO_AUTOMATION_NAMES),
    [cachedAutomations],
  );
  // Subscribe only to Run lifetimes for this task; each AgentRow reads its own live activity ticks.
  const people = usePeopleStatusFor(id, false);
  const taskRuns = people.runsByTask.get(id);
  const agentRuns = useMemo(() => {
    if (!taskRuns?.length) return NO_AGENT_RUNS;
    const live = liveRuns(taskRuns);
    return live.length ? live : NO_AGENT_RUNS;
  }, [taskRuns]);
  const { self } = useTaskMarks(id);
  const hasStats = self !== undefined;
  const checklist = checkQuery.data?.checklist;

  const widgets = useMemo(
    () => widgetsOf({ task, detail, index, lists, checklist, deliverables, deliverableEntities, agentRuns, automationRuns, automationNames, hasStats }),
    [task, detail, index, lists, checklist, deliverables, deliverableEntities, agentRuns, automationRuns, automationNames, hasStats],
  );
  const detailLoading = !detail || detail.id !== id;
  const automationLoading = automationQuery.isLoading;
  return { widgets, loading: detailLoading || checksLoading || automationLoading, checklist };
}

/**
 * One arrival rule for every card, all of which are always open:
 * - The first signature seen for a task and card is the baseline.
 * - While the column shows, records new since the baseline get the dot and the new pill until another task opens.
 * - While the column is folded, the card's icon on the thin rail gets the dot instead.
 */
function useArrivals(task: Task | undefined, widgets: Widget[], columnOpen: boolean) {
  const seen = useInboxStore((state) => (task ? state.seen[task.id] : undefined));
  const markSeen = useInboxStore((state) => state.markSeen);
  const [arrival, setArrival] = useState<{ task: string; keys: ReadonlySet<string> } | null>(null);

  useEffect(() => {
    if (!task) return;
    for (const card of widgets) {
      if (card.signature === undefined) continue;
      const before = seen?.[card.key];
      if (before === undefined) {
        markSeen(task.id, card.key, card.signature);
      } else if (columnOpen && before !== card.signature) {
        const known = new Set(before.split(ITEM_SEP));
        const keys = card.signature
          .split(ITEM_SEP)
          .filter((line) => line && !known.has(line))
          .map((line) => `${card.key}|${signedKey(line)}`);
        if (keys.length) {
          setArrival((prev) =>
            prev?.task === task.id ? { task: task.id, keys: new Set([...prev.keys, ...keys]) } : { task: task.id, keys: new Set(keys) },
          );
        }
        markSeen(task.id, card.key, card.signature);
      }
    }
  }, [task, widgets, columnOpen, seen, markSeen]);

  const taskId = task?.id;
  const fresh = useCallback(
    (key: InboxSectionKey) => {
      const card = widgets.find((w) => w.key === key);
      const before = seen?.[key];
      return !columnOpen && !!card && card.signature !== undefined && before !== undefined && before !== card.signature;
    },
    [widgets, seen, columnOpen],
  );
  const arrived = useCallback(
    (card: InboxSectionKey, itemKey: string) =>
      !!taskId && arrival?.task === taskId && arrival.keys.has(`${card}|${itemKey}`),
    [taskId, arrival],
  );
  return { fresh, arrived };
}

const noop = () => {};
type Arrived = (card: InboxSectionKey, itemKey: string) => boolean;

/** New-arrival pill for rows with records the user has yet to see. */
function FreshMark() {
  const { t } = useTranslation("ui");
  return (
    <span data-inbox-fresh-badge className="inline-flex flex-none items-center gap-(--inbox-sp-1)">
      <span data-inbox-new-dot aria-hidden="true" />
      <span>{t("inbox.newBadge")}</span>
    </span>
  );
}

export function InboxRightPanel({ placement }: { placement: RightPlacement }) {
  const { task, detail, shelves, index, lists, deliverables, deliverableEntities } = useSideTaskData();
  const { t } = useTranslation("ui");
  const openData = useMemo<OpenTaskData | null>(
    () => (task ? { task, detail, shelves, index, lists, deliverables, deliverableEntities } : null),
    [task, detail, shelves, index, lists, deliverables, deliverableEntities],
  );
  return openData ? (
    <TaskRightPanel placement={placement} data={openData} />
  ) : (
    <RightPanel placement={placement} widgets={EMPTY_WIDGETS}>
      {() => <p data-widget-empty className="m-0">{t("inbox.nothingChosen")}</p>}
    </RightPanel>
  );
}

type ReadySnapshot = {
  task: Task;
  detail: TaskDetail | undefined;
  shelves: FileShelves | undefined;
  index: TaskIndex;
  lists: Lists;
  widgets: Widget[];
  checklist: TaskChecklistView | undefined;
};

function TaskRightPanel({ data, placement }: { data: OpenTaskData; placement: RightPlacement }) {
  const { task, detail, shelves, index, lists } = data;
  const { widgets, loading, checklist } = useWidgets(data);
  const { t } = useTranslation("ui");
  // Keep the last complete set inert until the shared loading delay elapses, stored in a ref so ready updates do not trigger a second render.
  const waited = useWaited(loading);
  const ready = useMemo(
    () => (loading ? null : { task, detail, shelves, index, lists, widgets, checklist }),
    [loading, task, detail, shelves, index, lists, widgets, checklist],
  );
  const heldRef = useRef<ReadySnapshot | null>(null);
  useLayoutEffect(() => {
    if (ready || waited) heldRef.current = ready;
  }, [ready, waited]);
  const shown = waited ? null : ready ?? heldRef.current;
  const holding = loading && shown !== null;

  return (
    <RightPanel
      placement={placement}
      arrivalsTask={shown?.task}
      widgets={shown?.widgets ?? EMPTY_WIDGETS}
      busy={holding}
    >
      {({ arrived }) => !shown ? (
        <>
          <div data-inbox-widget-skeleton="primary"><RegionSkeleton shape="rows" /></div>
          <div data-inbox-widget-skeleton="secondary"><RegionSkeleton shape="rows" /></div>
        </>
      ) : !hasRightContent(shown.widgets, shown.detail) ? (
        <p data-widget-empty className="m-0">{t("inbox.widgets.nothing")}</p>
      ) : (
        <TurnWordsScope>
          <Widgets
            key={shown.task.id}
            task={shown.task}
            detail={shown.detail}
            shelves={shown.shelves}
            index={shown.index}
            lists={shown.lists}
            widgets={shown.widgets}
            checklist={shown.checklist}
            arrived={arrived}
          />
        </TurnWordsScope>
      )}
    </RightPanel>
  );
}

function RightPanel({
  placement,
  arrivalsTask,
  widgets,
  busy = false,
  children,
}: {
  placement: RightPlacement;
  arrivalsTask?: Task;
  widgets: Widget[];
  busy?: boolean;
  children: (arrivals: ReturnType<typeof useArrivals>) => ReactNode;
}) {
  const { t } = useTranslation("ui");
  const interaction = useRightPeek(placement === "pinned");
  const { mode, pinned, peek, instant } = interaction;
  const arrivals = useArrivals(arrivalsTask, widgets, pinned || peek);
  const label = t("inbox.side");
  // One press handler for the pin for as long as the column stands, so the pin is not drawn again with each task.
  const togglePin = useRef(interaction.togglePin);
  togglePin.current = interaction.togglePin;
  const pin = useCallback(() => togglePin.current(), []);
  const onPin = placement === "compact" ? undefined : pin;
  return (
    <div
      data-inbox-right={mode}
      ref={interaction.rootRef}
      onPointerEnter={interaction.onPointerEnter}
      onPointerLeave={interaction.onPointerLeave}
    >
      {!pinned && (
        <RightStrip
          label={label}
          widgets={widgets}
          fresh={arrivals.fresh}
          peek={peek}
          busy={busy}
          onPin={onPin}
          onOpen={interaction.openSection}
        />
      )}
      <aside
        id="inbox-right-panel"
        data-inbox-right-panel
        data-state={mode}
        data-instant={instant || undefined}
        aria-label={label}
        inert={mode === "closed"}
        onPointerDown={interaction.onPanelPointerDown}
      >
        <header data-inbox-right-head>
          <h2 data-inbox-right-title>{label}</h2>
          {onPin && <PinButton pinned={pinned} onClick={onPin} />}
        </header>
        <div data-widget-right aria-busy={busy || undefined} inert={busy}>
          {(pinned || peek) && children(arrivals)}
        </div>
      </aside>
    </div>
  );
}

const PinButton = memo(function PinButton({
  pinned,
  covered = false,
  side,
  onClick,
}: {
  pinned: boolean;
  covered?: boolean;
  side?: "left";
  onClick: () => void;
}) {
  const { t } = useTranslation("ui");
  const label = t(pinned ? "inbox.rightPin.unpin" : "inbox.rightPin.pin");
  return (
    <button
      type="button"
      data-inbox-icon-button
      data-inbox-right-icon-button
      data-inbox-right-pin
      onClick={onClick}
      aria-label={label}
      aria-pressed={pinned}
      tabIndex={covered ? -1 : undefined}
      {...inboxTip(label, side)}
    >
      <PinIcon />
    </button>
  );
});

type Words = ReturnType<typeof useTranslation<"ui">>["t"];

/** A card's name. The tree and the dependencies keep the names main gives them (reader). */
export function cardLabel(key: InboxSectionKey, t: Words) {
  switch (key) {
    case "family":
      return t("family.entry", { ns: "reader" });
    case "dependencies":
      return t("entries.dependencies", { ns: "reader" });
    case "running":
      return t("inbox.widgets.card.running");
    case "checklist":
      return t("inbox.widgets.card.checklist");
    case "artifacts":
      return t("inbox.widgets.card.artifacts");
    case "automations":
      return t("inbox.widgets.card.automations");
    case "stats":
      return t("inbox.widgets.card.stats");
    case "context":
      return t("inbox.widgets.card.context");
  }
}

/** "Children 1/2 done", for the tree's heading and its strip button; nothing for a task without children. */
const childrenWords = (card: Pick<Widget, "progress">, t: Words) =>
  card.progress ? t("inbox.widgets.children", { done: card.progress.done, n: card.progress.total }) : undefined;

export function stripButtonLabel(card: Pick<Widget, "key" | "brief" | "progress">, t: Words) {
  const title = cardLabel(card.key, t);
  const children = childrenWords(card, t);
  if (children) return `${title} ${children}`;
  const { brief } = card;
  if (!brief) return title;
  if (card.key === "checklist") {
    const ok = t("inbox.right.ok", { n: brief.value });
    return brief.ng
      ? `${title} ${ok} · ${t("inbox.right.ng", { n: brief.ng })}`
      : `${title} ${ok}`;
  }
  return `${title} ${brief.value}`;
}

function RightStrip({
  label,
  widgets,
  fresh,
  peek,
  busy,
  onPin,
  onOpen,
}: {
  label: string;
  widgets: Widget[];
  fresh: (key: InboxSectionKey) => boolean;
  peek: boolean;
  busy: boolean;
  onPin?: () => void;
  onOpen: (key: InboxSectionKey, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const { t } = useTranslation("ui");
  return (
    <section data-inbox-right-strip aria-label={label}>
      {onPin && <PinButton pinned={false} covered={peek} side="left" onClick={onPin} />}
      <div data-inbox-right-strip-widgets aria-busy={busy || undefined} inert={busy}>
        {widgets.map((card) => {
          const buttonLabel = stripButtonLabel(card, t);
          const iconName = card.brief?.tone === "ng" ? CHECK_MARK.ng : card.icon;
          return (
            <button
              key={card.key}
              type="button"
              data-inbox-icon-button
              data-inbox-right-icon-button
              data-has-figure={card.brief ? "" : undefined}
              data-tone={card.brief?.tone}
              onClick={(event) => onOpen(card.key, event)}
              aria-label={buttonLabel}
              aria-expanded={peek}
              aria-controls="inbox-right-panel"
              tabIndex={peek ? -1 : undefined}
              {...inboxTip(buttonLabel, "left")}
            >
              <Icon name={iconName} data-inbox-right-strip-icon />
              {card.brief && (
                <span data-inbox-right-strip-figure aria-hidden="true">
                  {card.brief.value}
                </span>
              )}
              {fresh(card.key) && <span data-inbox-new-dot data-inbox-right-strip-dot aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </section>
  );
}

const NO_DELIVERABLE_NAMES: ReadonlyMap<string, string> = new Map();
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function useActivePage(taskId: string, page: InboxPage): boolean {
  return useViewStore((state) => {
    const tab = tabFromView(taskId, state.reader.pane, state.view);
    return tab?.kind === "page" && tab.page === page;
  });
}

function useActiveTabKey(taskId: string, kind: "file" | "deliverable" | "checklist"): string | null {
  return useViewStore((state) => {
    const tab = tabFromView(taskId, state.reader.pane, state.view);
    if (!tab || tab.kind !== kind) return null;
    return tab.kind === "file" ? tab.path : tab.kind === "deliverable" ? tab.deliverableId : tab.itemId;
  });
}

/** Open tab keys for one kind as a stable Set; opening a tab of another kind keeps the serialized selector value identical. */
function useOpenTabKeys(taskId: string, kind: "file" | "deliverable" | "checklist"): ReadonlySet<string> {
  const joined = useInboxStore((state) => {
    const tabs = state.tabsByTask[taskId];
    if (!tabs?.length) return "";
    let out = "";
    for (const tab of tabs) {
      if (tab.kind !== kind) continue;
      const key = tab.kind === "file" ? tab.path : tab.kind === "deliverable" ? tab.deliverableId : tab.itemId;
      if (key) out += `${key}\0`;
    }
    return out;
  });
  return useMemo(() => (joined ? new Set(joined.slice(0, -1).split("\0")) : EMPTY_STRING_SET), [joined]);
}

/** Keyed by task so expanded lists fold back when another task opens. */
export const Widgets = memo(function Widgets({
  phone,
  task,
  detail,
  shelves,
  index,
  lists,
  widgets,
  checklist,
  arrived,
}: {
  task: Task;
  detail: TaskDetail | undefined;
  shelves: FileShelves | undefined;
  index: TaskIndex;
  lists: Lists;
  widgets: Widget[];
  checklist: TaskChecklistView | undefined;
  arrived: Arrived;
  phone?: boolean;
}) {
  const { t } = useTranslation(["ui", "reader"]);
  const deliverableNames = useMemo(() => {
    let names: Map<string, string> | null = null;
    for (const card of widgets) {
      if (card.key !== "artifacts") continue;
      for (const item of [...card.rows, ...card.rest]) {
        if (item.kind !== "deliverable") continue;
        if (!names) names = new Map();
        names.set(item.item.id, item.item.name);
      }
    }
    return names ?? NO_DELIVERABLE_NAMES;
  }, [widgets]);

  return (
    <>
      {widgets.map((card) => {
        const label = cardLabel(card.key, t);
        if (card.key === "family") {
          const root = lists?.family?.root;
          return root ? (
            <FamilyWidgetCard
              key={card.key}
              taskId={task.id}
              card={card}
              label={label}
              root={root}
              index={index}
            />
          ) : null;
        }
        if (card.key === "stats") {
          return <StatsCard key={card.key} taskId={task.id} showChevron={phone} />;
        }
        if (card.key === "context") {
          return <ContextWidgetCard key={card.key} taskId={task.id} card={card} label={label} />;
        }
        if (card.key === "checklist") {
          return (
            <ChecklistWidgetCard
              key={card.key}
              taskId={task.id}
              card={card}
              label={label}
              checklist={checklist}
              deliverableNames={deliverableNames}
              arrived={arrived}
            />
          );
        }
        if (card.key === "artifacts") {
          return (
            <ArtifactsWidgetCard
              key={card.key}
              taskId={task.id}
              card={card}
              label={label}
              detail={detail}
              shelves={shelves}
              arrived={arrived}
            />
          );
        }
        return <ListWidgetCard key={card.key} card={card} label={label} arrived={arrived} />;
      })}
      {/* A task whose only files are work files gets a way to them, in place of the artifacts card. */}
      {showsFilesEntry(widgets, detail) && <FilesEntryButton taskId={task.id} phone={phone} />}
    </>
  );
});

function FamilyWidgetCard({
  taskId,
  card,
  label,
  root,
  index,
}: {
  taskId: string;
  card: Widget;
  label: string;
  root: Task;
  index: TaskIndex;
}) {
  const { t } = useTranslation("ui");
  const onPick = useCallback((id: string) => {
    if (id !== taskId) openTaskLink(id);
  }, [taskId]);
  return (
    <section data-inbox-widget={card.key} aria-label={label} tabIndex={-1} className="flex flex-col">
      <Caption icon={card.icon} label={label} count={childrenWords(card, t)} />
      <div data-widget-tree>
        <FamilyTree
          form="under"
          standing
          step={TREE_STEP}
          root={root}
          current={taskId}
          index={index}
          onPick={onPick}
          onClose={noop}
        />
      </div>
    </section>
  );
}

function ContextWidgetCard({ taskId, card, label }: { taskId: string; card: Widget; label: string }) {
  const active = useActivePage(taskId, "context");
  return (
    <button
      type="button"
      data-inbox-widget={card.key}
      data-active={active || undefined}
      onClick={() => openInboxPage(taskId, "context")}
      className="flex w-full cursor-pointer items-center text-left"
    >
      <Icon name={card.icon} data-widget-caption-icon />
      <span data-widget-caption-name className="min-w-0 flex-1 truncate">{label}</span>
      <Icon name="right" data-widget-caption-icon />
    </button>
  );
}

function FilesEntryButton({ taskId, phone }: { taskId: string; phone?: boolean }) {
  const { t } = useTranslation("reader");
  const active = useViewStore((state) => !phone && tabFromView(taskId, state.reader.pane, state.view)?.kind === "files");
  return (
    <button
      type="button"
      data-reader-entry="files"
      {...(phone
        ? { "data-phone-link": true }
        : { "data-inbox-widget": "files", "data-active": active || undefined })}
      onClick={() => openInboxFiles(taskId)}
      className="flex w-full cursor-pointer items-center text-left"
    >
      <Icon name="folder" data-widget-caption-icon />
      <span data-widget-caption-name className="min-w-0 flex-1 truncate">{t("entries.files")}</span>
      <Icon name="right" data-widget-caption-icon />
    </button>
  );
}

function ChecklistWidgetCard({
  taskId,
  card,
  label,
  checklist,
  deliverableNames,
  arrived,
}: {
  taskId: string;
  card: Widget;
  label: string;
  checklist: TaskChecklistView | undefined;
  deliverableNames: ReadonlyMap<string, string>;
  arrived: Arrived;
}) {
  const { t } = useTranslation("ui");
  const [moreOpen, setMoreOpen] = useState(false);
  const [okOpen, setOkOpen] = useState(false);
  const activeCheck = useActiveTabKey(taskId, "checklist");
  const activeDeliverable = useActiveTabKey(taskId, "deliverable");
  const openChecks = useOpenTabKeys(taskId, "checklist");
  const originCheckId = useInboxStore((state) => {
    if (activeCheck || activeDeliverable === null) return null;
    const source = state.sourceCheckByTask[taskId];
    return source?.deliverableId === activeDeliverable ? source.itemId : null;
  });

  useEffect(() => {
    if (!activeCheck) return;
    if (!card.folded.some((item) => item.kind === "check" && item.key === activeCheck)) return;
    setOkOpen(true);
  }, [activeCheck, card.folded]);

  const row = (_widget: Widget, item: Item) => {
    if (item.kind !== "check") return null;
    return (
      <CheckRow
        key={item.key}
        item={item.item}
        verdictVersions={checklist?.verdictVersions}
        deliverableNames={deliverableNames}
        active={activeCheck === item.key}
        inTab={openChecks.has(item.key) || originCheckId === item.key}
        fresh={arrived(card.key, item.key)}
        onOpen={() => openInboxCheck(taskId, item.key)}
      />
    );
  };

  const moreCount = card.rest.length;
  const restFresh = card.rest.some((item) => arrived(card.key, item.key));
  const foldedFresh = card.folded.some((item) => arrived(card.key, item.key));

  return (
    <section data-inbox-widget={card.key} aria-label={label} tabIndex={-1} className="flex flex-col">
      <Caption icon={card.icon} label={label} count={card.count} />
      {checklist && <CheckFigure summary={checklist.summary} />}
      <ul className="m-0 flex list-none flex-col p-0">
        {card.rows.map((item) => row(card, item))}
      </ul>
      {moreCount > 0 && (
        <>
          <DisclosureBody open={moreOpen} className="-mx-(--inbox-row-inset) px-(--inbox-row-inset)">
            <ul className="m-0 flex list-none flex-col p-0">
              <Grouped card={card} items={card.rest} row={row} />
            </ul>
          </DisclosureBody>
          <MoreLine
            label={moreOpen ? t("inbox.widgets.collapse") : t("inbox.widgets.more", { n: moreCount })}
            open={moreOpen}
            fresh={!moreOpen && restFresh}
            onClick={() => setMoreOpen((prev) => !prev)}
          />
        </>
      )}
      {card.folded.length > 0 && (
        <>
          <DisclosureBody open={okOpen} className="-mx-(--inbox-row-inset) px-(--inbox-row-inset)">
            <ul className="m-0 flex list-none flex-col p-0">
              <Grouped card={card} items={card.folded} row={row} />
            </ul>
          </DisclosureBody>
          <MoreLine
            label={okOpen ? t("inbox.widgets.collapse") : t("inbox.widgets.okMore", { n: card.folded.length })}
            open={okOpen}
            fresh={!okOpen && foldedFresh}
            onClick={() => setOkOpen((prev) => !prev)}
          />
        </>
      )}
    </section>
  );
}

function ArtifactsWidgetCard({
  taskId,
  card,
  label,
  detail,
  shelves,
  arrived,
}: {
  taskId: string;
  card: Widget;
  label: string;
  detail: TaskDetail | undefined;
  shelves: FileShelves | undefined;
  arrived: Arrived;
}) {
  const { t } = useTranslation(["ui", "reader"]);
  const [moreOpen, setMoreOpen] = useState(false);
  const [otherFilesOpen, setOtherFilesOpen] = useState(false);
  const activeFile = useActiveTabKey(taskId, "file");
  const activeDeliverable = useActiveTabKey(taskId, "deliverable");
  const openPaths = useOpenTabKeys(taskId, "file");
  const openDeliverables = useOpenTabKeys(taskId, "deliverable");

  const hasDeliverableEntities =
    card.rows.some((item) => item.kind === "deliverable") || card.rest.some((item) => item.kind === "deliverable");
  const artifactFiles = detail && shelves ? { task: detail, shelves } : null;
  const otherFilesCount = artifactFiles ? artifactFiles.shelves.folder.length + artifactFiles.shelves.work.length : 0;
  const moreCount = hasDeliverableEntities || !artifactFiles ? card.rest.length : filesBeyondRows(card, artifactFiles.shelves);
  const restFresh = card.rest.some((item) => arrived(card.key, item.key));

  const arrivedForFile = useCallback((name: string) => arrived(card.key, name), [arrived, card.key]);
  const onOpenFile = useCallback((path: string) => openInboxFile(taskId, path), [taskId]);

  const row = (_widget: Widget, item: Item) => {
    const isFresh = arrived(card.key, item.key);
    if (item.kind === "deliverable") {
      return (
        <DeliverableEntityRow
          key={item.key}
          item={item.item}
          active={activeDeliverable === item.item.id}
          inTab={openDeliverables.has(item.item.id)}
          fresh={isFresh}
          onOpen={() => openInboxDeliverable(taskId, item.item.id)}
        />
      );
    }
    if (item.kind === "file" && detail) {
      return (
        <li key={item.key}>
          <ScanFileRow
            task={detail}
            file={item.file}
            title={item.label}
            active={activeFile === item.file.name}
            inTab={openPaths.has(item.file.name)}
            fresh={isFresh}
            onClick={() => openInboxFile(taskId, item.file.name)}
          />
        </li>
      );
    }
    return null;
  };

  return (
    <section data-inbox-widget={card.key} aria-label={label} tabIndex={-1} className="flex flex-col">
      <Caption icon={card.icon} label={label} count={card.count} />
      {!hasDeliverableEntities && artifactFiles && moreCount > 0 ? (
        <>
          <DisclosureBody open={!moreOpen} className="-mx-(--inbox-row-inset) px-(--inbox-row-inset)">
            <ul className="m-0 flex list-none flex-col p-0">
              {card.rows.map((item) => row(card, item))}
            </ul>
          </DisclosureBody>
          <DisclosureBody open={moreOpen} release className="-mx-(--inbox-row-inset) px-(--inbox-row-inset)">
            <ArtifactsScanList
              {...artifactFiles}
              activePath={activeFile}
              openPaths={openPaths}
              arrived={arrivedForFile}
              onOpenFile={onOpenFile}
            />
          </DisclosureBody>
        </>
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col p-0">
            {card.rows.map((item) => row(card, item))}
          </ul>
          {moreCount > 0 && (
            <DisclosureBody open={moreOpen} className="-mx-(--inbox-row-inset) px-(--inbox-row-inset)">
              <ul className="m-0 flex list-none flex-col p-0">
                <Grouped card={card} items={card.rest} row={row} />
              </ul>
            </DisclosureBody>
          )}
        </>
      )}
      {moreCount > 0 && (
        <MoreLine
          label={moreOpen ? t("inbox.widgets.collapse") : t("inbox.widgets.more", { n: moreCount })}
          open={moreOpen}
          fresh={!moreOpen && restFresh}
          onClick={() => setMoreOpen((prev) => !prev)}
        />
      )}
      {hasDeliverableEntities && artifactFiles && otherFilesCount > 0 && (
        <>
          <DisclosureBody open={otherFilesOpen} release className="-mx-(--inbox-row-inset) px-(--inbox-row-inset)">
            <ArtifactsScanList
              {...artifactFiles}
              activePath={activeFile}
              openPaths={openPaths}
              arrived={arrivedForFile}
              onOpenFile={onOpenFile}
            />
          </DisclosureBody>
          <MoreLine
            label={
              otherFilesOpen
                ? t("inbox.widgets.collapse")
                : `${t("reader:files.otherFiles")} (${otherFilesCount})`
            }
            open={otherFilesOpen}
            fresh={false}
            onClick={() => setOtherFilesOpen((prev) => !prev)}
          />
        </>
      )}
    </section>
  );
}

function ListWidgetCard({ card, label, arrived }: { card: Widget; label: string; arrived: Arrived }) {
  const { t } = useTranslation("ui");
  const [moreOpen, setMoreOpen] = useState(false);

  const row = (_widget: Widget, item: Item) => {
    const isFresh = arrived(card.key, item.key);
    switch (item.kind) {
      case "agent":
        return <AgentRow key={item.key} run={item.run} />;
      case "made":
        return <MadeRow key={item.key} name={item.name} onOpen={() => openAutomation(item.automationId)} />;
      case "run":
        return <AutomationRunRow key={item.key} run={item.run} name={item.name} fresh={isFresh} />;
      case "task":
        return <RelatedRow key={item.key} task={item.task} role={item.role} />;
      default:
        return null;
    }
  };

  const moreCount = card.rest.length;
  const restFresh = card.rest.some((item) => arrived(card.key, item.key));

  return (
    <section data-inbox-widget={card.key} aria-label={label} tabIndex={-1} className="flex flex-col">
      <Caption icon={card.icon} label={label} count={card.count} />
      <ul className="m-0 flex list-none flex-col p-0">
        {card.rows.map((item) => row(card, item))}
      </ul>
      {moreCount > 0 && (
        <>
          <DisclosureBody open={moreOpen} className="-mx-(--inbox-row-inset) px-(--inbox-row-inset)">
            <ul className="m-0 flex list-none flex-col p-0">
              <Grouped card={card} items={card.rest} row={row} />
            </ul>
          </DisclosureBody>
          <MoreLine
            label={moreOpen ? t("inbox.widgets.collapse") : t("inbox.widgets.more", { n: moreCount })}
            open={moreOpen}
            fresh={!moreOpen && restFresh}
            onClick={() => setMoreOpen((prev) => !prev)}
          />
        </>
      )}
    </section>
  );
}
/**
 * Calm, scannable file index for the right column.
 * Uses the exact same quiet FreshMark as Checklist and Runs; clicking opens the file in a wide center tab.
 */
function ArtifactsScanList({
  task,
  shelves,
  activePath,
  openPaths,
  arrived,
  onOpenFile,
}: {
  task: TaskDetail;
  shelves: FileShelves;
  activePath: string | null;
  openPaths: ReadonlySet<string>;
  arrived: (name: string) => boolean;
  onOpenFile: (path: string) => void;
}) {
  const { t } = useTranslation("reader");
  const [folder, setFolder] = useState("");
  const { top, chip, inView, activeFolder } = useShelfSheet(shelves, folder);
  const relative = (name: string) => (name.startsWith(activeFolder) ? name.slice(activeFolder.length) : name);

  const chipBtn = (path: string, label: string, count: number, quiet = false) => {
    const current = chip === path;
    return (
      <button
        key={path || "all"}
        type="button"
        aria-pressed={current}
        onClick={() => setFolder(path)}
        className={cn(
          "inline-flex h-(--inbox-ctrl-sm-h) cursor-pointer items-center gap-(--inbox-sp-1) rounded-(--inbox-r-full) border px-(--inbox-sp-2) text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)]",
          current
            ? "border-transparent bg-[var(--inbox-tint)] font-(--inbox-fw-medium) text-ink"
            : quiet
              ? "border-dashed border-[var(--inbox-line)] bg-transparent text-muted hover:bg-[var(--inbox-hover)]"
              : "border-[var(--inbox-line)] bg-transparent text-muted hover:bg-[var(--inbox-hover)]",
        )}
      >
        <span>{label}</span>
        <span className={cn("tabular-nums", current ? "text-[var(--inbox-ink-2)]" : "text-soft")}>{count}</span>
      </button>
    );
  };

  return (
    <div className="flex flex-col gap-(--inbox-sp-2) pt-(--inbox-sp-0)">
      {(top.length > 0 || shelves.work.length > 0) && (
        <div role="toolbar" aria-label={t("files.path")} className="flex flex-wrap items-center gap-(--inbox-sp-1)">
          {shelves.folder.length > 0 && chipBtn("", t("files.all"), shelves.folder.length)}
          {top.map((item) => chipBtn(item.path, baseName(item.path), item.count))}
          {shelves.work.length > 0 && chipBtn(WORK_FOLDER, t("files.work"), shelves.work.length, true)}
        </div>
      )}

      {!inView.length && (
        <div className="px-(--inbox-sp-2) py-(--inbox-sp-4)">
          <Message tone="empty" icon="folder" title={t("files.empty")} />
        </div>
      )}

      {inView.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-(--inbox-sp-0) p-0">
          {inView.map((file) => (
            <li
              key={file.name}
            >
              <ScanFileRow
                task={task}
                file={file}
                title={
                  <>
                    <span className="text-muted">{folderOf(relative(file.name))}</span>
                    {baseName(file.name)}
                  </>
                }
                active={activePath === file.name}
                inTab={openPaths.has(file.name)}
                fresh={arrived(file.name)}
                onClick={() => onOpenFile(file.name)}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ScanFileRow({
  task,
  file,
  title,
  sub,
  active,
  inTab,
  fresh,
  onClick,
}: {
  task: TaskDetail;
  file: TaskFile;
  title: ReactNode;
  sub?: string;
  active: boolean;
  inTab: boolean;
  fresh: boolean;
  onClick: () => void;
}) {
  const { i18n } = useTranslation("ui");
  const media = isMedia(file.name);
  return (
    <button
      type="button"
      data-inbox-scan-row
      data-active={active || undefined}
      aria-current={active ? "true" : undefined}
      onClick={onClick}
      className="flex w-full min-w-0 cursor-pointer items-center gap-(--inbox-sp-2) text-left"
    >
      {media ? (
        <span className="block size-(--inbox-list-icon) flex-none overflow-hidden rounded-(--inbox-r-sm) border border-[var(--inbox-line)] bg-[var(--inbox-fill)]">
          <Thumb task={task} file={file} className="size-full" />
        </span>
      ) : (
        <Icon name={iconForFile(file.name)} className="size-(--inbox-list-icon) flex-none text-muted" />
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-(--inbox-sp-0)">
        <span className="flex min-w-0 items-center gap-(--inbox-sp-1)">
          <span data-widget-row-title className={cn("min-w-0 truncate text-ink", !active && fresh && "font-(--inbox-fw-medium)")}>
            {title}
          </span>
          {inTab && !active && (
            <span
              aria-hidden
              className="size-(--inbox-dot) flex-none rounded-(--inbox-r-full) bg-[var(--inbox-line-strong)]"
            />
          )}
        </span>
        {sub && <span data-widget-meta className="min-w-0 truncate font-mono">{sub}</span>}
      </span>
      <span className="flex flex-none flex-col items-end gap-(--inbox-sp-0)">
        {fresh && <FreshMark />}
        <span data-widget-meta className="tabular-nums">{formatLogTime(file.at, i18n.language)}</span>
      </span>
    </button>
  );
}

function Caption({ icon, label, count, end }: { icon: IconName; label: string; count?: number | string; end?: ReactNode }) {
  return (
    <div data-widget-caption className="flex flex-none items-center">
      <Icon name={icon} data-widget-caption-icon />
      <span data-widget-caption-name className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && <span data-widget-caption-count className="flex-none tabular-nums">{count}</span>}
      {end}
    </div>
  );
}

/** "OK 2/3", the failed count, and how the checks divide. */
function CheckFigure({ summary }: { summary: ChecklistSummary }) {
  const { t } = useTranslation(["ui", "reader"]);
  const total = countChecks(summary);
  return (
    <div data-widget-check-figure>
      <div className="flex items-baseline gap-(--inbox-sp-1)">
        <span data-widget-meta>{t("reader:turns.checklist.status.ok")}</span>
        <span data-widget-big className="tabular-nums">
          {summary.ok}
          <span data-widget-total>/{total}</span>
        </span>
        {summary.ng > 0 && (
          <span data-widget-ng className="ms-auto tabular-nums">
            {t("inbox.right.ng", { n: summary.ng })}
          </span>
        )}
      </div>
      <div data-widget-share aria-hidden="true">
        {summary.ok > 0 && <i data-part="ok" style={{ flexGrow: summary.ok }} />}
        {summary.ng > 0 && <i data-part="ng" style={{ flexGrow: summary.ng }} />}
        {summary.unchecked > 0 && <i data-part="unchecked" style={{ flexGrow: summary.unchecked }} />}
      </div>
    </div>
  );
}

function DeliverableEntityRow({
  item,
  active,
  inTab,
  fresh,
  onOpen,
}: {
  item: DeliverableSummary;
  active: boolean;
  inTab: boolean;
  fresh: boolean;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation("reader");
  const hasThumb = item.latest !== null && !!item.thumbnail;
  const badge = deliverableTypeBadge(item.primary_path);
  const ng = item.verdict_summary?.ng ?? 0;

  return (
    <li>
      <button
        type="button"
        data-inbox-scan-row="card"
        data-deliverable-row={item.id}
        data-active={active || undefined}
        aria-current={active ? "true" : undefined}
        onClick={onOpen}
        className="flex w-full min-w-0 cursor-pointer items-center gap-(--inbox-sp-2) text-left"
      >
        <span className="grid h-7 w-9 flex-none place-items-center overflow-hidden rounded-(--inbox-r-sm) border border-[var(--inbox-line)] bg-[var(--inbox-fill)] text-micro font-semibold text-muted">
          {hasThumb ? (
            <img
              alt=""
              loading="lazy"
              className="size-full object-cover"
              src={deliverablePartPath(item.id, item.latest!, item.thumbnail!)}
            />
          ) : (
            <span className="font-mono">{badge}</span>
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-(--inbox-sp-0)">
          <span className="flex min-w-0 items-baseline gap-(--inbox-sp-1)">
            <span
              data-widget-row-title
              className={cn(
                "min-w-0 flex-1 truncate text-ink",
                item.dropped_at && "line-through opacity-60",
                !active && fresh && "font-(--inbox-fw-medium)",
              )}
            >
              {item.name}
            </span>
            {inTab && !active && (
              <span
                aria-hidden
                className="size-(--inbox-dot) flex-none self-center rounded-(--inbox-r-full) bg-[var(--inbox-line-strong)]"
              />
            )}
            {item.updated_at && (
              <time
                dateTime={item.updated_at}
                data-widget-meta
                className="flex-none tabular-nums"
              >
                {formatLogTime(item.updated_at, i18n.language)}
              </time>
            )}
          </span>
          <span data-widget-meta className="flex min-w-0 items-center gap-(--inbox-sp-1) tabular-nums">
            {item.latest !== null && <span className="flex-none">{t("deliverable.version", { n: item.latest })}</span>}
            {ng > 0 && (
              <span className="inline-flex flex-none items-center gap-(--inbox-sp-0) font-medium text-(--sent-back)">
                <VerdictSquare kind="ng" />
                <span>NG {ng}</span>
              </span>
            )}
            {item.change && (
              <span className="min-w-0 flex-1 truncate text-soft" title={item.change}>
                · {item.change}
              </span>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

function CheckRow({
  item,
  verdictVersions,
  deliverableNames,
  active,
  inTab,
  fresh,
  onOpen,
}: {
  item: CheckItem;
  verdictVersions?: Record<string, ChecklistVerdictVersionRef[]>;
  deliverableNames: ReadonlyMap<string, string>;
  active: boolean;
  inTab: boolean;
  fresh: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation("reader");
  const verdicts = item.events.filter((e) => e.kind === "ok" || e.kind === "ng");
  const latest = verdicts.at(-1);
  const subjectRef = latest ? verdictVersions?.[String(latest.seq)]?.find((ref) => ref.role === "subject") : undefined;
  const subjectName = subjectRef ? (subjectRef.name ?? deliverableNames.get(subjectRef.deliverable) ?? null) : null;
  const subjectVersion = subjectRef?.number ?? null;
  const ngCount = verdicts.filter((v) => v.kind === "ng").length;
  const trail =
    verdicts.length > 1
      ? ngCount > 0 && item.status === "ok"
        ? ngCount > 1
          ? `NG ×${ngCount} → OK`
          : "NG → OK"
        : t("turns.checklist.timeline.nthResult", {
            n: verdicts.length,
            what: t(item.status === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg"),
          })
      : null;

  const subjectLabel = subjectName
    ? !trail && subjectVersion != null
      ? `${subjectName} · ${t("deliverable.version", { n: subjectVersion })}`
      : subjectName
    : subjectVersion != null
      ? t("deliverable.version", { n: subjectVersion })
      : null;

  return (
    <li>
      <button
        type="button"
        data-inbox-scan-row="card"
        data-check-row={item.id}
        data-active={active || undefined}
        data-in-tab={inTab || undefined}
        aria-current={active ? "true" : undefined}
        onClick={onOpen}
        className="flex w-full min-w-0 cursor-pointer items-start gap-(--inbox-sp-2) text-left"
      >
        {item.status === "ok" || item.status === "ng" ? (
          <VerdictSquare kind={item.status} className="mt-0.5" />
        ) : (
          <Icon name={CHECK_MARK[item.status]} className={cn("mt-(--inbox-sp-1) size-(--inbox-list-icon) flex-none", CHECK_TONE[item.status])} />
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-(--inbox-sp-0)">
          <span className="flex min-w-0 items-start gap-(--inbox-sp-1)">
            <span data-widget-row-title className={cn("min-w-0 flex-1 line-clamp-2 wrap-anywhere text-ink", !active && fresh && "font-(--inbox-fw-medium)")}>{item.text}</span>
            {inTab && !active && (
              <span
                aria-hidden
                className="mt-(--inbox-sp-1) size-(--inbox-dot) flex-none rounded-(--inbox-r-full) bg-[var(--inbox-line-strong)]"
              />
            )}
          </span>
          {(trail || subjectLabel || fresh) && (
            <span data-widget-meta className="flex min-w-0 items-center gap-(--inbox-sp-1) tabular-nums">
              {trail && <span className={cn("flex-none", item.status === "ng" && "text-(--sent-back)")}>{trail}</span>}
              {trail && subjectLabel && <span aria-hidden className="flex-none">·</span>}
              {subjectLabel && <span className="min-w-0 truncate text-soft">{subjectLabel}</span>}
              {fresh && <FreshMark />}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

/** Records shown after an expand, under the name of the group they belong to when they have one. */
function Grouped({
  card,
  items,
  row,
}: {
  card: Widget;
  items: Item[];
  row: (card: Widget, item: Item) => ReactNode;
}) {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const path = item.kind === "check" ? (item.path ?? "") : "";
    groups.set(path, [...(groups.get(path) ?? []), item]);
  }
  return (
    <>
      {[...groups].map(([path, list]) => (
        <li key={path || "-"} className="flex flex-col">
          {path && (
            <span data-widget-group className="truncate pt-(--inbox-sp-2) pb-(--inbox-sp-1) font-(--inbox-fw-medium)">
              {path}
            </span>
          )}
          <ul className="m-0 flex list-none flex-col p-0">{list.map((item) => row(card, item))}</ul>
        </li>
      ))}
    </>
  );
}

/** "n more" / "OK n": expands the rest of the card in place, and folds it again. */
function MoreLine({ label, open, fresh, onClick }: { label: string; open: boolean; fresh: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      data-widget-more
      aria-expanded={open}
      onClick={onClick}
      className="flex flex-none cursor-pointer items-center gap-(--inbox-sp-1) text-left"
    >
      {fresh && <span data-inbox-new-dot aria-hidden="true" />}
      <span className="min-w-0 flex-1 truncate tabular-nums">{label}</span>
      <DisclosureChevron open={open} />
    </button>
  );
}

/** A Run still at work: whether to wait is decided here. Its full story is in History, so it does not open. */
function AgentRow({ run }: { run: AgentRun }) {
  const { t } = useTranslation("ui");
  const live = useLiveRun(run.id) ?? run;
  const duration = useDuration();
  const activityText = useActivityText();
  const elapsed = duration(live.startedAt ?? live.createdAt);
  const doing = activityText(live.activity) || live.activity?.note?.text || t("inbox.runningNoActivity");
  return (
    <li data-widget-static-row className="flex items-start gap-(--inbox-sp-2)">
      <span data-widget-running-mark aria-hidden="true" className="flex-none motion-safe:animate-pulse" />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-(--inbox-sp-1)">
          <span data-widget-row-title className="min-w-0 truncate font-(--inbox-fw-medium) text-ink">
            {agentModelName(live.modelId, live.effort, live.agent).full}
          </span>
          {elapsed && <span data-widget-meta className="ms-auto flex-none tabular-nums">{elapsed}</span>}
        </span>
        <span data-widget-meta className="block truncate">{doing}</span>
      </span>
    </li>
  );
}

function MadeRow({ name, onOpen }: { name: string; onOpen: () => void }) {
  const { t: ta } = useTranslation("automations");
  return (
    <li>
      <button type="button" data-inbox-scan-row onClick={onOpen} className="flex w-full min-w-0 cursor-pointer items-center gap-(--inbox-sp-2) text-left">
        <span data-widget-meta className="flex-none">{ta("origin.chip")}</span>
        <span data-widget-row-title className="min-w-0 flex-1 truncate text-ink">{name}</span>
      </button>
    </li>
  );
}

function AutomationRunRow({ run, name, fresh }: { run: AutomationRun; name: string; fresh: boolean }) {
  const { i18n } = useTranslation("ui");
  const { t: ta } = useTranslation("automations");
  const failed = run.state === "failed";
  return (
    <li>
      <button
        type="button"
        data-inbox-scan-row
        onClick={() => openAutomation(run.automationId, "log", run.number)}
        className="flex w-full min-w-0 cursor-pointer items-center gap-(--inbox-sp-2) text-left"
      >
        <span data-widget-row-title className={cn("min-w-0 flex-1 truncate text-ink", fresh && "font-(--inbox-fw-medium)")}>{name}</span>
        {fresh && <FreshMark />}
        <span data-widget-meta data-widget-ng={failed || undefined} className="flex-none">
          {outcomeWord(ta, run)}
        </span>
        <span data-widget-meta className="flex-none tabular-nums">{formatLogTime(run.at, i18n.language)}</span>
      </button>
    </li>
  );
}

/** A task this one depends on or is waited on by: the task's line as the lists write it, ending in its role. */
function RelatedRow({ task, role }: { task: RelatedTask; role: DependencyRole }) {
  const { t } = useTranslation("ui");
  return (
    <li>
      {/* The whole row opens the task; the line's button is what the keyboard reaches, and its press comes up here. */}
      <div
        data-inbox-scan-row
        onClick={() => openTaskLink(task.id)}
        className="flex min-w-0 cursor-pointer items-center gap-(--inbox-sp-1)"
      >
        <TaskLine task={task} end={<span data-widget-meta className="flex-none">{t(`inbox.widgets.role.${role}`)}</span>} />
      </div>
    </li>
  );
}

/** Work time and tokens at a glance; the whole card opens the full stats in the middle. */
function StatsCard({
  taskId,
  showChevron,
}: {
  taskId: string;
  showChevron?: boolean;
}) {
  const { t: tu } = useTranslation("ui");
  const { t } = useTurnWords();
  const active = useActivePage(taskId, "stats");
  const root = useWorkspaceInfo(info => info.root);
  const { self } = useTaskMarks(taskId);
  const query = useQuery({ ...turnResources.stats(root, taskId, "self", self ?? ""), enabled: self !== undefined });
  const stats = query.data?.stats;
  if (self !== undefined && query.isPending) return <RegionSkeleton shape="rows" />;
  const runs = stats?.runs ?? 0;
  return (
    <button
      type="button"
      data-inbox-widget="stats"
      data-active={active || undefined}
      onClick={() => openInboxPage(taskId, "stats")}
      className="flex w-full flex-none cursor-pointer flex-col text-left"
    >
      <Caption
        icon="activity"
        label={tu("inbox.widgets.card.stats")}
        end={showChevron ? <Icon name="right" data-widget-caption-icon /> : undefined}
      />
      <dl data-widget-figures className="m-0 pt-(--inbox-sp-2)">
        <div className="contents">
          <dt data-widget-meta>{t("turns.columns.time")}</dt>
          <dd data-widget-figure className="m-0 tabular-nums">
            <Worked taskId={taskId} ended={stats?.ms ?? 0} />
          </dd>
        </div>
        <div className="contents">
          <dt data-widget-meta>{t("turns.columns.tokens")}</dt>
          <dd data-widget-figure className="m-0 tabular-nums">
            {stats && totalTokenCounters(stats.tokens) === 0 && stats.tokensUnknown > 0 ? (
              <span data-widget-meta className="font-(--inbox-fw-regular)">{tu("inbox.widgets.noRecord")}</span>
            ) : (
              tokenText(stats ? totalTokenCounters(stats.tokens) : 0)
            )}
          </dd>
        </div>
      </dl>
      <span data-widget-meta className="pt-(--inbox-sp-1) tabular-nums">{t("turns.stats.runsTimes", { count: runs })}</span>
    </button>
  );
}
