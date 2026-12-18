import { createPortal } from "react-dom";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { deliverablePartPath, totalTokenCounters, type ChecklistSummary, type ChecklistVerdictVersionRef, type TaskChecklistView } from "@alpacawork/contract";
import { isFinished } from "@alpacawork/contract/branch";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { useWaited } from "@/components/ui/loadable";
import { Bar, OverviewWidgetFace, RegionSkeleton } from "@/components/ui/skeleton";
import { TaskId } from "@/components/ui/task-id";
import { TaskIcon } from "@/components/ui/state-label";
import { taskLook, useTaskLook, type LookTask, type Tone } from "@/components/ui/tone";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { turnResources } from "@/data/turns";
import type { Task, TaskDetail } from "@/data/types";
import { startOrderOf, waitersOf } from "@/domain/start-order";
import { WORK_FOLDER, baseName, folderOf, isMedia, type FileShelves, type TaskFile } from "@/domain/task-files";
import { childProgress, childrenOf, type TaskIndex } from "@/domain/tasks";
import { formatLogTime } from "@/domain/time";
import { tokenText } from "@/domain/tokens";
import { useCachedAutomationList, useTaskAutomationRuns } from "@/features/automations/home-data";
import { outcomeWord } from "@/features/automations/home-data";
import { FamilyTree } from "@/features/reader/FamilyTree";
import { Worked } from "@/features/reader/turns/TaskStats";
import { Thumb } from "@/features/reader/files/FilesTab";
import { useShelfSheet } from "@/features/reader/files/file-shelves";
import { TurnWordsScope, useTaskMarks } from "@/features/reader/turns/task-facts";
import { EMPTY_CHECKLIST, tries, turnBoundaries, useChecklistRead, type TurnBoundary } from "@/features/reader/turns/turn-checks";
import { TurnCheckIndexList } from "@/features/reader/turns/TurnChecks";
import { useTurnWords } from "@/features/reader/turns/turn-words";
import { cn } from "@/lib/utils";
import { openTaskLink } from "@/state/bootstrap";
import { useViewStore } from "@/state/view-store";
import { iconForFile } from "./side-preview";
import { useSideTaskData, type DeliverableSummary, type SideDeliverable } from "./side-shared";
import { CHECK_MARK, CHECK_TONE, CHECK_RANK, CheckCatalogButton, countChecks } from "@/features/reader/turns/Checklist";
import { deliverableTypeBadge } from "@/features/reader/DeliverablePartView";
import { VerdictSquare } from "@/features/reader/VerdictSquare";
import { ColumnEdge, type RightPlacement } from "./column-width";
import { useDeskPeekVisibility, useDeskTabs, useVisibleTaskTab } from "./desk-tabs";
import { ShowingInColumn } from "./ShowingInColumn";
import type { TabRef } from "./tab-kinds";
import { useRightPeek } from "./right-peek";
import {
  openInboxAutomationRun,
  openInboxCheck,
  openInboxDeliverable,
  openInboxFile,
  openInboxFiles,
  openInboxPage,
  tabFromView,
  type InboxSectionKey,
  useInboxStore,
} from "./state";
import { TaskLine } from "./TaskLine";
import { PinIcon } from "./ui/pin-icon";
import { inboxTip } from "./ui/tooltip";

type CheckItem = TaskChecklistView["groups"][number]["items"][number];
type AutomationRun = NonNullable<ReturnType<typeof useTaskAutomationRuns>["data"]>[number];
type RelatedTask = Pick<Task, "id" | "title" | "state" | "ball"> & { rowFacts: Task["rowFacts"] | null };

/** One record a card can list. Its key is what the new-arrival marks remember it by. */
type Item =
  | { kind: "check"; key: string; item: CheckItem; path: string | null }
  | { kind: "deliverable"; key: string; item: DeliverableSummary }
  | { kind: "file"; key: string; file: TaskFile; label: string }
  | { kind: "made"; key: string; automationId: string; runNumber?: number; name: string }
  | { kind: "run"; key: string; run: AutomationRun; name: string }
  | { kind: "task"; key: string; task: RelatedTask; role: DependencyRole }
  | { kind: "relative"; key: string; task: RelatedTask };

/** How a task bears on the start of the one read: it is waited for, it waits for this one, or it was waited for and is finished. */
type DependencyRole = "waitsFor" | "waiter" | "done";
type Lists = ReturnType<typeof useSideTaskData>["lists"];

/** Compact figure and semantic tone shown on the collapsed right strip. */
type WidgetBrief = {
  value: string;
  tone?: "ng" | "done";
  ng?: number;
};

/** What a part of a share bar says: a check's verdict, or the look of a child task. */
type PartTone = "ok" | "ng" | "unchecked" | "working" | "turn" | "error";
type BarPart = { tone: PartTone; share: number };

/**
 * What a card says while it stands folded (the phone's details): figures for its heading's line, how its records
 * divide, and the few records it names. A record that needs attention is named first; one named only because the
 * card has nothing wrong is `quiet`.
 */
export type Gist = {
  /** Checks: how many passed out of all, and how many failed. */
  tally?: { ok: string; ng: number };
  /** Automations: one mark for each of the latest times they ran, oldest first. */
  marks?: { key: string; failed: boolean }[];
  bar?: BarPart[];
  lines: { item: Item; quiet: boolean }[];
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
  /** Set on the cards the phone folds; a card without one always shows whole. */
  gist?: Gist;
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
  automationRuns: readonly AutomationRun[] | undefined;
  automationNames: ReadonlyMap<string, string>;
  hasStats: boolean;
  hasTurns?: boolean;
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

/** How many records a folded card names. */
const GIST_NAMED = 2;
/** How many of the latest automation runs a folded card marks. */
const GIST_RUN_MARKS = 12;
/** Up to this many children, the tree's bar has one part for each; past it, one part for each look they share. */
const GIST_EACH_CHILD = 24;

/**
 * The records a folded card names: the ones that need attention, in the order given; or, when none does, its first
 * `calm` records, said quietly.
 */
function gistLines(items: readonly Item[], needsAttention: (item: Item) => boolean, calm: number): Gist["lines"] {
  const urgent = items.filter(needsAttention);
  return urgent.length > 0
    ? urgent.slice(0, GIST_NAMED).map((item) => ({ item, quiet: false }))
    : items.slice(0, calm).map((item) => ({ item, quiet: true }));
}

/** How the checks divide: passed, failed, yet to be checked. */
const checkShares = (summary: ChecklistSummary): BarPart[] =>
  ([["ok", summary.ok], ["ng", summary.ng], ["unchecked", summary.unchecked]] as const)
    .flatMap(([tone, share]) => (share > 0 ? [{ tone, share }] : []));

/** A child's part of the tree's bar says its look; one that has not started, waits or is held stays neutral. */
const CHILD_PART: Partial<Record<Tone, PartTone>> = { working: "working", turn: "turn", error: "error" };
const CHILD_PART_ORDER: readonly PartTone[] = ["ok", "working", "turn", "error", "unchecked"];
/** How pressing a child still going is, the most pressing first: failed, waiting on the user, held. Infinity: not at all. */
const childRank = (child: Task): number => {
  const { tone } = taskLook(child);
  return tone === "error" ? 0 : tone === "turn" ? 1 : child.state === "held" ? 2 : Infinity;
};

/**
 * How a task's children divide: the finished ones (the server's count, as the heading says them), then the ones still
 * going, by their look. Children the screen has not read count as not started, so the bar is always the whole count.
 */
function childShares(progress: { done: number; total: number }, going: readonly Task[]): BarPart[] {
  const counts = new Map<PartTone, number>([["ok", progress.done], ["unchecked", Math.max(0, progress.total - progress.done - going.length)]]);
  for (const child of going) {
    const tone = CHILD_PART[taskLook(child).tone] ?? "unchecked";
    counts.set(tone, (counts.get(tone) ?? 0) + 1);
  }
  const each = [...counts.values()].reduce((sum, share) => sum + share, 0) <= GIST_EACH_CHILD;
  return CHILD_PART_ORDER.flatMap((tone) => {
    const share = counts.get(tone) ?? 0;
    if (share === 0) return [];
    return each ? Array.from({ length: share }, () => ({ tone, share: 1 })) : [{ tone, share }];
  });
}

/**
 * The one place that decides which cards show and what each lists, in the fixed order the user judges a task:
 * did the checks pass, what came out, where it sits among its parent and children, what its start
 * waits for. A card with nothing in it is left out.
 */
export function widgetsOf(facts: WidgetFacts): Widget[] {
  const { task, detail, index, lists, checklist, deliverables, deliverableEntities, automationRuns, automationNames, hasStats, hasTurns } = facts;
  const list: Widget[] = [];

  if (checklist && (countChecks(checklist.summary) > 0 || (task.kind === "task" && !!hasTurns))) {
    const { ok, ng } = checklist.summary;
    const total = countChecks(checklist.summary);
    const tone: WidgetBrief["tone"] = ng > 0 ? "ng" : total > 0 && ok === total ? "done" : undefined;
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
        gist: {
          tally: { ok: `${capCount(ok)}/${capCount(total)}`, ng },
          bar: checkShares(checklist.summary),
          lines: gistLines(all, (entry) => entry.kind === "check" && entry.item.status === "ng", 0),
        },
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
        // A dropped deliverable's verdicts no longer ask for anything.
        gist: { lines: gistLines(ordered, (entry) => entry.kind === "deliverable" && !entry.item.dropped_at && (entry.item.verdict_summary?.ng ?? 0) > 0, 1) },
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
        gist: { lines: gistLines(newest, () => false, 1) },
        signature: signatureOf(newest, (entry) => (entry.kind === "file" ? (entry.file.revision ?? entry.file.at) : "")),
      }),
    );
  }

  const runs = (automationRuns ?? [])
    .filter((run) => run.state !== "skipped")
    .sort((a, b) => Number(b.state === "failed") - Number(a.state === "failed") || b.at.localeCompare(a.at));
  if (task.madeBy || runs.length) {
    const made: Item[] = task.madeBy
      ? [{ kind: "made", key: `made:${task.madeBy.automationId}`, automationId: task.madeBy.automationId, runNumber: task.madeBy.runNumber, name: task.madeBy.name || automationNames.get(task.madeBy.automationId) || task.madeBy.automationId }]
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
        gist: {
          // One run is the line under the heading already; marks say how several went.
          ...(runs.length > 1
            ? {
                marks: [...runs]
                  .sort((a, b) => a.at.localeCompare(b.at))
                  .slice(-GIST_RUN_MARKS)
                  .map((run) => ({ key: `${run.automationId}:${run.number}`, failed: run.state === "failed" })),
              }
            : {}),
          lines: gistLines(runItems.length > 0 ? runItems : made, (entry) => entry.kind === "run" && entry.run.state === "failed", 1),
        },
        signature: automationRuns ? signatureOf(runItems, (entry) => (entry.kind === "run" ? entry.run.state : "")) : undefined,
      }, made.length + 2),
    );
  }

  // The tree shows where there is a family to show (main's rule, related-lists.ts). The children's figure is the
  // server's count (childProgress) and nothing else, so the strip, the heading and the tooltip cannot disagree.
  if (lists?.family?.entry) {
    const progress = childProgress(task.id, index);
    const counted = progress.total > 0;
    // The index holds the children still going. A stopped child is not counted (childProgress), so it is not drawn.
    const going = childrenOf(task.id, index).filter((child) => !isFinished(child.state));
    const pressing = going
      .filter((child) => childRank(child) < Infinity)
      .sort((a, b) => childRank(a) - childRank(b))
      .map((child): Item => ({ kind: "relative", key: child.id, task: child }));
    const parent = task.parent ? index.byId.get(task.parent) : undefined;
    list.push(
      widget("family", "family", [], counted
        ? {
            progress,
            brief: { value: `${capCount(progress.done)}/${capCount(progress.total)}`, ...(progress.done === progress.total ? { tone: "done" as const } : {}) },
            gist: { bar: childShares(progress, going), lines: gistLines(pressing, () => true, 0) },
          }
        // Without children, where the task sits is its parent.
        : { gist: { lines: gistLines(parent ? [{ kind: "relative", key: parent.id, task: parent }] : [], () => false, 1) } }),
    );
  }

  const order = startOrderOf(task, index);
  const dependencies: Item[] = [
    ...(order?.after.filter((each) => !each.finished) ?? []).map((each): Item => ({ kind: "task", key: `after:${each.id}`, task: each, role: "waitsFor" })),
    ...waitersOf(task.id, index).map((each): Item => ({ kind: "task", key: `waiter:${each.id}`, task: each, role: "waiter" })),
    ...(order?.after.filter((each) => each.finished) ?? []).map((each): Item => ({ kind: "task", key: `after:${each.id}`, task: each, role: "done" })),
  ];
  if (dependencies.length) {
    list.push(
      widget("dependencies", "swap", dependencies, {
        count: dependencies.length,
        gist: { lines: gistLines(dependencies, (entry) => entry.kind === "task" && entry.role === "waitsFor", 1) },
      }),
    );
  }

  if (hasStats) list.push(widget("stats", "activity", []));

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

/** Everything the cards are made from, read for the opened task. */
export function useWidgets({ task, detail, index, lists, deliverables, deliverableEntities }: OpenTaskData) {
  const root = useWorkspaceInfo((info) => info.root);
  const { id } = task;
  const history = useTaskHistory(root, id);
  const pages = history.data?.pages;
  const turns = useMemo(() => turnBoundaries(pages), [pages]);
  const lastCheck = pages?.[0]?.checklist;
  const checkQuery = useChecklistRead(id, lastCheck);
  const noChecklist = !!history.data && lastCheck === undefined;
  const checksLoading = !noChecklist && (history.isPending || checkQuery.isPending);
  const automationQuery = useTaskAutomationRuns(id);
  const automationRuns = automationQuery.data;
  const cachedAutomations = useCachedAutomationList().data?.automations;
  const automationNames = useMemo(
    () => new Map(cachedAutomations?.map((item) => [item.id, item.name]) ?? []),
    [cachedAutomations],
  );
  const { self } = useTaskMarks(id);
  const hasStats = self !== undefined;
  const hasTurns = turns.length > 0;
  const checklist = checkQuery.data?.checklist ?? (noChecklist && task.kind === "task" && hasTurns ? EMPTY_CHECKLIST : undefined);

  const widgets = useMemo(
    () => widgetsOf({ task, detail, index, lists, checklist, deliverables, deliverableEntities, automationRuns, automationNames, hasStats, hasTurns }),
    [task, detail, index, lists, checklist, deliverables, deliverableEntities, automationRuns, automationNames, hasStats, hasTurns],
  );
  const detailLoading = !detail || detail.id !== id;
  const automationLoading = automationQuery.isLoading;
  return {
    widgets,
    loading: detailLoading || checksLoading || automationLoading,
    checklist,
    turns,
    hasOlderTurns: !!history.hasNextPage,
    loadOlderTurns: history.fetchNextPage,
    loadingOlderTurns: history.isFetchingNextPage,
  };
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

/** Placeholder right column before the first snapshot: pinned overview panel or 44px strip. */
export const RightPanelSkeleton = memo(function RightPanelSkeleton({ placement }: { placement: RightPlacement }) {
  if (placement === "pinned") {
    return (
      <div aria-hidden="true" data-inbox-right="pinned" data-inbox-right-skeleton className="animate-placeholder">
        <div data-inbox-right-panel data-state="pinned">
          <div data-inbox-right-head className="items-center">
            <Bar className="h-3.5 w-10" />
            <span className="flex size-(--inbox-ctrl-h) flex-none items-center justify-center">
              <Bar className="size-(--inbox-sp-4) rounded-xs" />
            </span>
          </div>
          <div data-widget-right className="overflow-hidden">
            <div data-inbox-widget-skeleton="primary"><OverviewWidgetFace primary /></div>
            <div data-inbox-widget-skeleton="secondary"><OverviewWidgetFace primary={false} /></div>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div aria-hidden="true" data-inbox-right="closed" data-inbox-right-skeleton className="animate-placeholder">
      <div data-inbox-right-strip>
        <span className="flex size-(--inbox-ctrl-h) flex-none items-center justify-center">
          <Bar className="size-(--inbox-sp-4) rounded-xs" />
        </span>
        <div data-inbox-right-strip-widgets>
          {[0, 1, 2, 3].map((index) => (
            <span key={index} className="flex size-(--inbox-ctrl-h) flex-none items-center justify-center">
              <Bar className="size-(--inbox-sp-4) rounded-xs" />
            </span>
          ))}
        </div>
      </div>
    </div>
  );
});

type DeskRight = {
  visible: boolean;
  resize: boolean;
  overviewHost: HTMLElement | null;
  overviewShown: boolean;
  render: (pin: ReactNode, expanded: boolean) => ReactNode;
  strip: (open: (event: MouseEvent<HTMLButtonElement>) => void, expanded: boolean) => ReactNode;
  overviewInRight: boolean;
  showOverview: () => void;
};

export const InboxRightPanel = memo(function InboxRightPanel({ placement, desk }: { placement: RightPlacement; desk?: DeskRight }) {
  const { task, detail, shelves, index, lists, deliverables, deliverableEntities } = useSideTaskData();
  const { t } = useTranslation("ui");
  const openData = useMemo<OpenTaskData | null>(
    () => (task ? { task, detail, shelves, index, lists, deliverables, deliverableEntities } : null),
    [task, detail, shelves, index, lists, deliverables, deliverableEntities],
  );
  return openData ? (
    <TaskRightPanel placement={placement} data={openData} desk={desk} />
  ) : (
    <RightPanel placement={placement} widgets={EMPTY_WIDGETS} desk={desk}>
      {() => <p data-widget-empty className="m-0">{t("inbox.nothingChosen")}</p>}
    </RightPanel>
  );
});

type ReadySnapshot = {
  task: Task;
  detail: TaskDetail | undefined;
  shelves: FileShelves | undefined;
  index: TaskIndex;
  lists: Lists;
  widgets: Widget[];
  checklist: TaskChecklistView | undefined;
  turns: readonly TurnBoundary[];
  hasOlderTurns: boolean;
  loadOlderTurns: () => void;
  loadingOlderTurns: boolean;
};

function TaskRightPanel({ data, placement, desk }: { data: OpenTaskData; placement: RightPlacement; desk?: DeskRight }) {
  const { task, detail, shelves, index, lists } = data;
  const { widgets, loading, checklist, turns, hasOlderTurns, loadOlderTurns, loadingOlderTurns } = useWidgets(data);
  const { t } = useTranslation("ui");
  // Keep the last complete set inert until the shared loading delay elapses, adjusting state during render so ready updates commit once.
  const waited = useWaited(loading);
  const loadOlder = useCallback(() => { void loadOlderTurns(); }, [loadOlderTurns]);
  const ready = useMemo(
    () => (loading ? null : { task, detail, shelves, index, lists, widgets, checklist, turns, hasOlderTurns, loadOlderTurns: loadOlder, loadingOlderTurns }),
    [loading, task, detail, shelves, index, lists, widgets, checklist, turns, hasOlderTurns, loadOlder, loadingOlderTurns],
  );
  const [held, setHeld] = useState<ReadySnapshot | null>(ready);
  if (ready !== null && held !== ready) setHeld(ready);
  else if (waited && held !== null) setHeld(null);
  const shown = waited ? null : ready ?? held;
  const holding = loading && shown !== null;

  return (
    <RightPanel
      placement={placement}
      arrivalsTask={shown?.task}
      widgets={shown?.widgets ?? EMPTY_WIDGETS}
      busy={holding}
      desk={desk}
    >
      {({ arrived }) => !shown ? (
        <>
          <div data-inbox-widget-skeleton="primary"><RegionSkeleton shape="overviewPrimary" /></div>
          <div data-inbox-widget-skeleton="secondary"><RegionSkeleton shape="overviewSecondary" /></div>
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
            turns={shown.turns}
            hasOlderTurns={shown.hasOlderTurns}
            loadOlderTurns={shown.loadOlderTurns}
            loadingOlderTurns={shown.loadingOlderTurns}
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
  desk,
  children,
}: {
  placement: RightPlacement;
  arrivalsTask?: Task;
  widgets: Widget[];
  busy?: boolean;
  desk?: DeskRight;
  children: (arrivals: ReturnType<typeof useArrivals>) => ReactNode;
}) {
  const { t } = useTranslation("ui");
  const request = useDeskTabs((state) => desk ? state.peekRequest : undefined);
  const interaction = useRightPeek(placement === "pinned", request, desk?.visible ?? true);
  const { mode, pinned, peek, instant } = interaction;
  useDeskPeekVisibility(!!desk?.visible && peek);
  const arrivals = useArrivals(arrivalsTask, widgets, desk ? desk.overviewShown : pinned || peek);
  const label = t("inbox.side");
  // One press handler for the pin for as long as the column stands, so the pin is not drawn again with each task.
  const togglePin = useRef(interaction.togglePin);
  togglePin.current = interaction.togglePin;
  const pin = useCallback(() => togglePin.current(), []);
  const onPin = placement === "compact" ? undefined : pin;
  const pinButton = useMemo(() => onPin && <PinButton pinned={pinned} onClick={onPin} />, [onPin, pinned]);
  const overview = <div data-widget-right aria-busy={busy || undefined} inert={busy}>{children(arrivals)}</div>;
  const portal = desk?.overviewHost ? createPortal(overview, desk.overviewHost) : null;
  if (desk && !desk.visible) return portal;
  const panel = (
    <div
      data-inbox-right={mode}
      data-desk-right={desk ? "" : undefined}
      ref={interaction.rootRef}
      onPointerEnter={interaction.onPointerEnter}
      onPointerLeave={interaction.onPointerLeave}
    >
      {!pinned && (
        <RightStrip
          label={label}
          widgets={desk && !desk.overviewInRight ? EMPTY_WIDGETS : widgets}
          extra={desk?.strip(interaction.openTab, peek)}
          fresh={arrivals.fresh}
          peek={peek}
          busy={busy}
          onPin={onPin}
          onOpen={(key, event) => {
            interaction.openSection(key, event, desk?.showOverview);
          }}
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
        {desk ? desk.render(pinButton, pinned || peek) : <>
          <header data-inbox-right-head>
            <h2 data-inbox-right-title>{label}</h2>
            {pinButton}
          </header>
          {(pinned || peek) && overview}
        </>}
      </aside>
    </div>
  );
  if (!desk) return panel;
  const sideMode = pinned ? "pinned" : "strip";
  return <>
    <div data-inbox-col data-inbox-side={sideMode} className="flex min-h-0 min-w-0 flex-col">
      {pinned && desk.resize && <ColumnEdge column="right" />}
      {panel}
    </div>
    {portal}
  </>;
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
  extra,
}: {
  label: string;
  widgets: Widget[];
  fresh: (key: InboxSectionKey) => boolean;
  peek: boolean;
  busy: boolean;
  onPin?: () => void;
  onOpen: (key: InboxSectionKey, event: MouseEvent<HTMLButtonElement>) => void;
  extra?: ReactNode;
}) {
  const { t } = useTranslation("ui");
  return (
    <section data-inbox-right-strip aria-label={label}>
      {onPin && <PinButton pinned={false} covered={peek} side="left" onClick={onPin} />}
      {extra}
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

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function useOverviewTab(taskId: string, matches: (ref: TabRef) => boolean) {
  const { value, entry } = useVisibleTaskTab(taskId, (ref) => matches(ref) ? true : undefined);
  return { active: !!value, at: entry?.at };
}

/** The signature changes only when this kind's open items change. */
function useOpenTabKeys(taskId: string, kind: "file" | "deliverable" | "checklist"): ReadonlySet<string> {
  const signature = useDeskTabs((state) => JSON.stringify(state.tasks[taskId]?.open.flatMap(({ ref }) => {
    if (ref.kind !== kind) return [];
    const key = ref.kind === "file" ? ref.path : ref.kind === "deliverable" ? ref.deliverableId : ref.itemId;
    return key ? [key] : [];
  }) ?? []));
  return useMemo(() => signature === "[]" ? EMPTY_STRING_SET : new Set<string>(JSON.parse(signature)), [signature]);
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
  turns,
  hasOlderTurns,
  loadOlderTurns,
  loadingOlderTurns,
  arrived,
}: {
  task: Task;
  detail: TaskDetail | undefined;
  shelves: FileShelves | undefined;
  index: TaskIndex;
  lists: Lists;
  widgets: Widget[];
  checklist: TaskChecklistView | undefined;
  turns: readonly TurnBoundary[];
  hasOlderTurns: boolean;
  loadOlderTurns: () => void;
  loadingOlderTurns: boolean;
  arrived: Arrived;
  phone?: boolean;
}) {
  const { t } = useTranslation(["ui", "reader"]);
  const deliverableNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const card of widgets) {
      if (card.key !== "artifacts") continue;
      for (const item of [...card.rows, ...card.rest]) {
        if (item.kind === "deliverable") names.set(item.item.id, item.item.name);
      }
    }
    return names;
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
              phone={phone}
            />
          ) : null;
        }
        if (card.key === "stats") {
          return <StatsCard key={card.key} taskId={task.id} phone={phone} />;
        }
        if (card.key === "context") {
          return <ContextWidgetCard key={card.key} taskId={task.id} card={card} label={label} />;
        }
        if (card.key === "checklist") {
          return (
            <ChecklistWidgetCard
              key={card.key}
              taskId={task.id}
              projectId={task.projectId}
              card={card}
              label={label}
              checklist={checklist}
              deliverableNames={deliverableNames}
              turns={turns}
              hasOlderTurns={hasOlderTurns}
              loadOlderTurns={loadOlderTurns}
              loadingOlderTurns={loadingOlderTurns}
              arrived={arrived}
              phone={phone}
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
              phone={phone}
            />
          );
        }
        return <ListWidgetCard key={card.key} taskId={task.id} card={card} label={label} arrived={arrived} phone={phone} />;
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
  phone,
}: {
  taskId: string;
  card: Widget;
  label: string;
  root: Task;
  index: TaskIndex;
  phone?: boolean;
}) {
  const { t } = useTranslation("ui");
  const onPick = useCallback((id: string) => {
    if (id !== taskId) openTaskLink(id);
  }, [taskId]);
  return (
    <WidgetSection card={card} label={label} count={childrenWords(card, t)} folds={phone}>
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
    </WidgetSection>
  );
}

function ContextWidgetCard({ taskId, card, label }: { taskId: string; card: Widget; label: string }) {
  const { active, at } = useOverviewTab(taskId, (ref) => ref.kind === "context");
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
      {at && <ShowingInColumn at={at} />}
      <Icon name="right" data-widget-caption-icon />
    </button>
  );
}

function FilesEntryButton({ taskId, phone }: { taskId: string; phone?: boolean }) {
  const { t } = useTranslation("reader");
  const { active } = useOverviewTab(taskId, (ref) => ref.kind === "files");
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
  projectId,
  card,
  label,
  checklist,
  deliverableNames,
  turns,
  hasOlderTurns,
  loadOlderTurns,
  loadingOlderTurns,
  arrived,
  phone,
}: {
  taskId: string;
  projectId: string;
  card: Widget;
  label: string;
  checklist: TaskChecklistView | undefined;
  deliverableNames: ReadonlyMap<string, string>;
  turns: readonly TurnBoundary[];
  hasOlderTurns: boolean;
  loadOlderTurns: () => void;
  loadingOlderTurns: boolean;
  arrived: Arrived;
  phone?: boolean;
}) {
  const { t } = useTranslation("ui");
  const [moreOpen, setMoreOpen] = useState(false);
  const [okOpen, setOkOpen] = useState(false);
  const { active: isHistory } = useOverviewTab(taskId, (ref) => ref.kind === "history");
  const turnMode = phone || !isHistory ? "accordion" as const : "index" as const;
  const focusedTurn = useInboxStore((state) => state.turnJump?.taskId === taskId ? state.turnJump.turnKey : null);
  const jumpToTurn = useInboxStore((state) => state.jumpToTurn);
  const { value: activeCheck } = useVisibleTaskTab(taskId, (ref) => ref.kind === "checklist" ? ref.itemId : undefined);
  const openChecks = useOpenTabKeys(taskId, "checklist");
  const source = useInboxStore((state) => state.sourceCheckByTask[taskId]);
  const { active: sourceShown } = useOverviewTab(taskId, (ref) => ref.kind === "deliverable" && ref.deliverableId === source?.deliverableId);
  const originCheckId = !activeCheck && sourceShown ? source?.itemId : undefined;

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

  const flatList = (
    <>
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
    </>
  );
  return (
    <WidgetSection card={card} label={label} count={card.count} folds={phone}
      action={<CheckCatalogButton taskId={taskId} projectId={projectId} />}>
      {checklist && <CheckFigure summary={checklist.summary} />}
      {checklist && turns.length > 0 ? (
        <TurnCheckIndexList
          taskId={taskId}
          checklist={checklist}
          turns={turns}
          mode={turnMode}
          hasOlderTurns={hasOlderTurns}
          onLoadOlder={loadOlderTurns}
          loadingOlder={loadingOlderTurns}
          onSelectItem={(itemId, seq) => openInboxCheck(taskId, itemId, seq)}
          onJumpTurn={(turnKey) => jumpToTurn(taskId, turnKey)}
          focusedTurn={turnMode === "index" ? focusedTurn : null}
        />
      ) : flatList}
    </WidgetSection>
  );
}

function ArtifactsWidgetCard({
  taskId,
  card,
  label,
  detail,
  shelves,
  arrived,
  phone,
}: {
  taskId: string;
  card: Widget;
  label: string;
  detail: TaskDetail | undefined;
  shelves: FileShelves | undefined;
  arrived: Arrived;
  phone?: boolean;
}) {
  const { t } = useTranslation(["ui", "reader"]);
  const [moreOpen, setMoreOpen] = useState(false);
  const [otherFilesOpen, setOtherFilesOpen] = useState(false);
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
          taskId={taskId}
          item={item.item}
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
    <WidgetSection card={card} label={label} count={card.count} folds={phone}>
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
        // Another kind of thing than the rows above, not more of them: it stands a step apart, its name over what it opens.
        <div className="mt-(--inbox-sp-2) flex flex-col">
          <MoreLine
            label={`${t("reader:files.otherFiles")} (${otherFilesCount})`}
            open={otherFilesOpen}
            fresh={false}
            onClick={() => setOtherFilesOpen((prev) => !prev)}
          />
          <DisclosureBody open={otherFilesOpen} release className="-mx-(--inbox-row-inset) px-(--inbox-row-inset)">
            <ArtifactsScanList
              {...artifactFiles}
              openPaths={openPaths}
              arrived={arrivedForFile}
              onOpenFile={onOpenFile}
            />
          </DisclosureBody>
        </div>
      )}
    </WidgetSection>
  );
}

function ListWidgetCard({ taskId, card, label, arrived, phone }: { taskId: string; card: Widget; label: string; arrived: Arrived; phone?: boolean }) {
  const { t } = useTranslation("ui");
  const [moreOpen, setMoreOpen] = useState(false);
  const row = (_widget: Widget, item: Item) => {
    const isFresh = arrived(card.key, item.key);
    switch (item.kind) {
      case "made":
        return <MadeRow key={item.key} taskId={taskId} name={item.name} automationId={item.automationId} runNumber={item.runNumber}
          onOpen={() => openInboxAutomationRun(taskId, item.automationId, item.runNumber)} />;
      case "run":
        return <AutomationRunRow key={item.key} taskId={taskId} run={item.run} name={item.name} fresh={isFresh}
          onOpen={() => openInboxAutomationRun(taskId, item.run.automationId, item.run.number)} />;
      case "task":
        return <RelatedRow key={item.key} task={item.task} role={item.role} />;
      default:
        return null;
    }
  };

  const moreCount = card.rest.length;
  const restFresh = card.rest.some((item) => arrived(card.key, item.key));

  return (
    <WidgetSection card={card} label={label} count={card.count} folds={phone}>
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
    </WidgetSection>
  );
}
/**
 * Calm, scannable file index for the right column.
 * Uses the exact same quiet FreshMark as Checklist and Runs; clicking opens the file in a wide center tab.
 */
function ArtifactsScanList({
  task,
  shelves,
  openPaths,
  arrived,
  onOpenFile,
}: {
  task: TaskDetail;
  shelves: FileShelves;
  openPaths: ReadonlySet<string>;
  arrived: (name: string) => boolean;
  onOpenFile: (path: string) => void;
}) {
  const { t } = useTranslation("reader");
  const [folder, setFolder] = useState("");
  const { top, chip, inView, activeFolder } = useShelfSheet(shelves, folder);
  const relative = (name: string) => (name.startsWith(activeFolder) ? name.slice(activeFolder.length) : name);

  const tab = (path: string, label: string, count: number) => {
    const current = chip === path;
    return (
      <button
        key={path || "all"}
        type="button"
        data-inbox-tab="folder"
        data-active={current || undefined}
        aria-pressed={current}
        onClick={() => setFolder(path)}
        className="inline-flex flex-none cursor-pointer items-center gap-(--inbox-sp-1)"
      >
        <span className="min-w-0 truncate">{label}</span>
        <span data-widget-meta className="flex-none tabular-nums">{count}</span>
      </button>
    );
  };

  return (
    <div className="flex flex-col gap-(--inbox-sp-1)">
      {(top.length > 0 || shelves.work.length > 0) && (
        <div role="toolbar" aria-label={t("files.path")} data-widget-tabs className="flex flex-wrap items-center">
          {shelves.folder.length > 0 && tab("", t("files.all"), shelves.folder.length)}
          {top.map((item) => tab(item.path, baseName(item.path), item.count))}
          {shelves.work.length > 0 && tab(WORK_FOLDER, t("files.work"), shelves.work.length)}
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
  inTab,
  fresh,
  onClick,
}: {
  task: TaskDetail;
  file: TaskFile;
  title: ReactNode;
  sub?: string;
  inTab: boolean;
  fresh: boolean;
  onClick: () => void;
}) {
  const { i18n } = useTranslation("ui");
  const { active, at } = useOverviewTab(task.id, (ref) => ref.kind === "file" && ref.path === file.name);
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
        {at && <ShowingInColumn at={at} />}
        {sub && <span data-widget-meta className="min-w-0 truncate font-mono">{sub}</span>}
      </span>
      <span className="flex flex-none flex-col items-end gap-(--inbox-sp-0)">
        {fresh && <FreshMark />}
        <span data-widget-meta className="tabular-nums">{formatLogTime(file.at, i18n.language)}</span>
      </span>
    </button>
  );
}

/**
 * A card's frame: its heading over what it lists. Where cards fold (the phone's details), a card with a gist stands
 * folded to it: pressed anywhere it unfolds in place to what it lists, and its heading folds it back.
 */
function WidgetSection({ card, label, count, folds, action, children }: {
  card: Widget;
  label: string;
  count?: ReactNode;
  folds?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const gist = folds ? card.gist : undefined;
  if (!gist) {
    return (
      <section data-inbox-widget={card.key} aria-label={label} tabIndex={-1} className="flex flex-col">
        <Caption icon={card.icon} label={label} count={count} action={action} />
        {children}
      </section>
    );
  }
  return (
    <section data-inbox-widget={card.key} data-widget-fold={open ? "open" : "folded"} aria-label={label} tabIndex={-1} className="flex flex-col">
      <Caption
        icon={card.icon}
        label={label}
        count={count}
        figure={<GistFigure gist={gist} hidden={open} />}
        fold={{ open, toggle: () => setOpen((prev) => !prev) }}
        action={action}
      />
      <DisclosureBody open={!open}>
        <GistBody gist={gist} />
      </DisclosureBody>
      {/* The rows hang out past the column by the row inset; the clip is that much wider so their wash is whole. */}
      <DisclosureBody open={open} className="-mx-(--inbox-row-inset) px-(--inbox-row-inset)">
        <div className="flex flex-col">{children}</div>
      </DisclosureBody>
    </section>
  );
}

function Caption({ icon, label, count, figure, end, fold, action }: {
  icon: IconName;
  label: string;
  count?: ReactNode;
  /** Said before the count while the card is folded. */
  figure?: ReactNode;
  end?: ReactNode;
  /** The heading's words are the button that folds and unfolds its card. */
  fold?: { open: boolean; toggle: () => void };
  /** A head mark at the heading's end (a gear to what stands behind the card), on the heading's line. */
  action?: ReactNode;
}) {
  const line = (
    <>
      <Icon name={icon} data-widget-caption-icon />
      <span data-widget-caption-name className="min-w-0 flex-1 truncate">{label}</span>
      {figure}
      {count !== undefined && <span data-widget-caption-count className="flex-none tabular-nums">{count}</span>}
      {end}
    </>
  );
  // A folding heading's words are its button, whose press stretches over the heading's whole line (and, folded, the whole
  // section: phone-details.css), so the chevron after it folds too; a mark stands between them, above that press.
  return (
    <div data-widget-caption className="flex flex-none items-center">
      {fold ? (
        <button
          type="button"
          data-widget-fold-head
          aria-expanded={fold.open}
          onClick={fold.toggle}
          className="flex min-w-0 flex-1 cursor-pointer items-center text-left"
        >
          {line}
        </button>
      ) : line}
      {action && <span data-widget-caption-action className="flex flex-none items-center">{action}</span>}
      {fold && <DisclosureChevron open={fold.open} />}
    </div>
  );
}

/** How records divide, as one bar. */
function ShareBar({ parts }: { parts: readonly BarPart[] }) {
  return (
    <div data-widget-share aria-hidden="true">
      {parts.map((part, at) => <i key={at} data-part={part.tone} style={{ flexGrow: part.share }} />)}
    </div>
  );
}

/**
 * What a folded card says on its heading's line; unfolded, its rows say the same in full, so it fades away and is no
 * longer read out either.
 */
function GistFigure({ gist, hidden }: { gist: Gist; hidden: boolean }) {
  const { t } = useTranslation("ui");
  const { tally, marks } = gist;
  if (!tally && !marks) return null;
  return (
    <span data-widget-gist-figure aria-hidden={hidden || undefined} className="flex flex-none items-center gap-(--inbox-sp-2) tabular-nums">
      {marks && (
        <span aria-hidden="true" className="flex items-center gap-(--inbox-sp-0)">
          {marks.map((mark) => <i key={mark.key} data-widget-run-mark data-failed={mark.failed || undefined} />)}
        </span>
      )}
      {tally && tally.ng > 0 && <span data-widget-ng>{t("inbox.right.ng", { n: tally.ng })}</span>}
      {tally && <span data-widget-caption-count>{t("inbox.right.ok", { n: tally.ok })}</span>}
    </span>
  );
}

/** A folded card under its heading: how its records divide, then the records it names. */
function GistBody({ gist }: { gist: Gist }) {
  return (
    <div data-widget-gist className="flex flex-col">
      {gist.bar && <ShareBar parts={gist.bar} />}
      {gist.lines.map((line) => <GistLine key={line.item.key} item={line.item} quiet={line.quiet} />)}
    </div>
  );
}

/** One record a folded card names: its mark under the heading's icon, its name on one line, and what ends the line. */
function GistLine({ item, quiet }: Gist["lines"][number]) {
  const { t, i18n } = useTranslation("ui");
  const { t: ta } = useTranslation("automations");
  // A record that asks for attention carries the failed verdict's mark; a task says it by its own look.
  const marked = (calm: ReactNode) => (quiet ? calm : <VerdictSquare kind="ng" size="sm" />);
  const icon = (name: IconName, tone = "text-muted") => <Icon name={name} className={cn("size-list-icon", tone)} />;
  const time = (at: string) => <span data-widget-meta className="flex-none tabular-nums">{formatLogTime(at, i18n.language)}</span>;
  let mark: ReactNode;
  let name: ReactNode;
  let end: ReactNode = null;
  switch (item.kind) {
    case "check":
      mark = marked(icon(CHECK_MARK[item.item.status], CHECK_TONE[item.item.status]));
      name = item.item.text;
      break;
    case "deliverable": {
      const ng = item.item.verdict_summary?.ng ?? 0;
      mark = marked(icon(item.item.primary_path ? iconForFile(item.item.primary_path) : "file"));
      name = item.item.name;
      end = (
        <>
          {ng > 0 && <span data-widget-ng className="flex-none tabular-nums">{t("inbox.right.ng", { n: ng })}</span>}
          {item.item.updated_at && time(item.item.updated_at)}
        </>
      );
      break;
    }
    case "file":
      mark = marked(icon(iconForFile(item.file.name)));
      name = item.label;
      end = time(item.file.at);
      break;
    case "made":
      mark = marked(icon("reload"));
      name = item.name;
      end = <span data-widget-meta className="flex-none">{ta("origin.chip")}</span>;
      break;
    case "run":
      mark = marked(<i data-widget-run-mark />);
      name = item.name;
      end = (
        <>
          <span data-widget-meta data-widget-ng={item.run.state === "failed" || undefined} className="flex-none">{outcomeWord(ta, item.run)}</span>
          {time(item.run.at)}
        </>
      );
      break;
    case "task":
    case "relative":
      mark = <TaskIcon task={item.task} className="size-list-icon" />;
      name = <><GistTaskWord task={item.task} /><TaskId id={item.task.id} data-widget-meta /> {item.task.title}</>;
      end = item.kind === "task" ? <span data-widget-meta className="flex-none">{t(`inbox.widgets.role.${item.role}`)}</span> : null;
      break;
  }
  return (
    <div data-widget-gist-line data-quiet={quiet || undefined} className="flex min-w-0 items-center gap-(--inbox-sp-2)">
      <span className="grid size-(--inbox-list-icon) flex-none place-items-center">{mark}</span>
      <span dir="auto" className="min-w-0 flex-1 truncate">{name}</span>
      {end}
    </div>
  );
}

/** A named task's state, said to a reader who cannot see its icon. */
function GistTaskWord({ task }: { task: LookTask }) {
  return <span className="sr-only">{useTaskLook(task).word} </span>;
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
      <ShareBar parts={checkShares(summary)} />
    </div>
  );
}

function DeliverableEntityRow({
  taskId,
  item,
  inTab,
  fresh,
  onOpen,
}: {
  taskId: string;
  item: DeliverableSummary;
  inTab: boolean;
  fresh: boolean;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation("reader");
  const { active, at } = useOverviewTab(taskId, (ref) => ref.kind === "deliverable" && ref.deliverableId === item.id);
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
          {at && <ShowingInColumn at={at} />}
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
  const results = tries(item);
  const latest = results.at(-1)?.event;
  const subjectRef = latest ? verdictVersions?.[String(latest.seq)]?.find((ref) => ref.role === "subject") : undefined;
  const subjectName = subjectRef ? (subjectRef.name ?? deliverableNames.get(subjectRef.deliverable) ?? null) : null;
  const subjectVersion = subjectRef?.number ?? null;
  const ngCount = results.filter(({ event }) => event.kind === "ng").length;
  // As every list of checks: an item still to check or set aside is not repainted by a past result.
  const trail =
    results.length > 1 && (item.status === "ok" || item.status === "ng")
      ? ngCount > 0 && item.status === "ok"
        ? ngCount > 1
          ? `NG ×${ngCount} → OK`
          : "NG → OK"
        : t("turns.checklist.timeline.nthResult", {
            n: results.length,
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
          /* VerdictSquare is 1rem (16px); center it against the first line of body text. */
          <VerdictSquare kind={item.status} className="mt-[calc((var(--inbox-lh-body)-1rem)/2)]" />
        ) : (
          <Icon name={CHECK_MARK[item.status]} className={cn("mt-[calc((var(--inbox-lh-body)-var(--inbox-list-icon))/2)] size-(--inbox-list-icon) flex-none", CHECK_TONE[item.status])} />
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

function useAutomationShown(taskId: string, automationId: string, runNumber?: number) {
  return useOverviewTab(taskId, (ref) => ref.kind === "automation" && ref.automationId === automationId && ref.runNumber === runNumber).active;
}

function MadeRow({ taskId, name, automationId, runNumber, onOpen }: {
  taskId: string; name: string; automationId: string; runNumber?: number; onOpen: () => void;
}) {
  const { t: ta } = useTranslation("automations");
  const active = useAutomationShown(taskId, automationId, runNumber);
  return (
    <li>
      <button type="button" data-inbox-scan-row data-active={active || undefined} aria-current={active ? "true" : undefined} onClick={onOpen}
        className="flex w-full min-w-0 cursor-pointer items-center gap-(--inbox-sp-2) text-left">
        <span data-widget-meta className="flex-none">{ta("origin.chip")}</span>
        <span data-widget-row-title className="min-w-0 flex-1 truncate text-ink">{name}</span>
      </button>
    </li>
  );
}

function AutomationRunRow({ taskId, run, name, fresh, onOpen }: {
  taskId: string; run: AutomationRun; name: string; fresh: boolean; onOpen: () => void;
}) {
  const { i18n } = useTranslation("ui");
  const { t: ta } = useTranslation("automations");
  const active = useAutomationShown(taskId, run.automationId, run.number);
  const failed = run.state === "failed";
  return (
    <li>
      <button
        type="button"
        data-inbox-scan-row
        data-active={active || undefined}
        aria-current={active ? "true" : undefined}
        onClick={onOpen}
        className="flex w-full min-w-0 cursor-pointer items-center gap-(--inbox-sp-2) text-left"
      >
        <span data-widget-row-title className={cn("min-w-0 flex-1 truncate text-ink", !active && fresh && "font-(--inbox-fw-medium)")}>{name}</span>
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

/**
 * Work time and tokens at a glance; the whole card opens the full stats. The phone says the figures on the heading's
 * line, as its folded cards do; the page it opens has them in full.
 */
function StatsCard({
  taskId,
  phone,
}: {
  taskId: string;
  phone?: boolean;
}) {
  const { t: tu } = useTranslation("ui");
  const { t } = useTurnWords();
  const { active, at } = useOverviewTab(taskId, (ref) => ref.kind === "stats");
  const root = useWorkspaceInfo(info => info.root);
  const { self } = useTaskMarks(taskId);
  const query = useQuery({ ...turnResources.stats(root, taskId, "self", self ?? ""), enabled: self !== undefined });
  const stats = query.data?.stats;
  if (self !== undefined && query.isPending) return <RegionSkeleton shape="rows" />;
  const worked = <Worked taskId={taskId} ended={stats?.ms ?? 0} />;
  // Null where the runs left no record of their tokens.
  const tokens = stats && totalTokenCounters(stats.tokens) === 0 && stats.tokensUnknown > 0 ? null : tokenText(stats ? totalTokenCounters(stats.tokens) : 0);
  const runs = t("turns.stats.runsTimes", { count: stats?.runs ?? 0 });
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
        count={phone ? <>{worked}{tokens !== null && <> · {tokens}</>} · {runs}</> : undefined}
        end={at ? <ShowingInColumn at={at} /> : phone ? <Icon name="right" data-widget-caption-icon /> : undefined}
      />
      {!phone && (
        <>
          <dl data-widget-figures className="m-0 pt-(--inbox-sp-2)">
            <div className="contents">
              <dt data-widget-meta>{t("turns.columns.time")}</dt>
              <dd data-widget-figure className="m-0 tabular-nums">{worked}</dd>
            </div>
            <div className="contents">
              <dt data-widget-meta>{t("turns.columns.tokens")}</dt>
              <dd data-widget-figure className="m-0 tabular-nums">
                {tokens ?? <span data-widget-meta className="font-(--inbox-fw-regular)">{tu("inbox.widgets.noRecord")}</span>}
              </dd>
            </div>
          </dl>
          <span data-widget-meta className="pt-(--inbox-sp-1) tabular-nums">{runs}</span>
        </>
      )}
    </button>
  );
}
