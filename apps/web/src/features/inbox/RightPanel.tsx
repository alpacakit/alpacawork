import { FreshBadge, NewDot } from "@/components/ui/new-mark";
import { createPortal } from "react-dom";
import { Fragment, memo, useCallback, useEffect, useId, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { deliverablePartPath, totalTokenCounters, type ChecklistSummary, type ChecklistVerdictVersionRef, type HistoryEntry, type HistorySummary, type TaskChecklistView } from "@alpacawork/contract";
import { isFinished } from "@alpacawork/contract/branch";
import { DisclosureBody, DisclosureChevron, MoreLine } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { ReadFailure, useKeptWhileWaiting } from "@/components/ui/loadable";
import { Bar, OverviewWidgetFace, RegionSkeleton } from "@/components/ui/skeleton";
import { TaskId } from "@/components/ui/task-id";
import { TaskIcon } from "@/components/ui/state-label";
import { taskLook, useTaskLook, type LookTask, type Tone } from "@/components/ui/tone";
import { usePolicies } from "@/data/policies";
import { useOutOfReach } from "@/data/reach";
import { useTaskIndexFor } from "@/data/queries";
import type { Task, TaskDetail } from "@/data/types";
import { startOrderOf, waitersOf } from "@/domain/start-order";
import { WORK_FOLDER, baseName, folderOf, isMedia, type FileShelves, type TaskFile } from "@/domain/task-files";
import { childProgress, childrenOf, type TaskIndex } from "@/domain/tasks";
import { formatGlanceTime, formatLogTime } from "@/domain/time";
import { tokenText } from "@/domain/tokens";
import { useChangeGroupEdit, useChangeGroups, useProjectNames, useTaskChangeSummary } from "@/features/change-history/data";
import { groupTitle, historyEntrySummary, historyEntryTitle } from "@/features/change-history/format";
import { GroupRows, useGroupToday } from "@/features/change-history/GroupRows";
import { useCachedAutomationList, useTaskAutomationRuns } from "@/features/automations/home-data";
import { outcomeWord } from "@/features/automations/home-data";
import { ROW_THUMB } from "@/features/reader/deliverable-look";
import { FamilyTree } from "@/features/reader/FamilyTree";
import { LiveWorkTime, ModelShares } from "@/features/reader/turns/TaskStats";
import { Thumb } from "@/features/reader/files/FilesTab";
import { useShelfSheet } from "@/features/reader/files/file-shelves";
import { TurnWordsScope, useTaskRunStats } from "@/features/reader/turns/task-facts";
import { tries, useTaskTurnChecks, type TurnBoundary } from "@/features/reader/turns/turn-checks";
import { TurnCheckIndexList } from "@/features/reader/turns/TurnChecks";
import { useTurnWords } from "@/features/reader/turns/turn-words";
import { useDeviceValue } from "@/lib/device-storage";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { openTaskLink } from "@/state/bootstrap";
import { iconForFile } from "./side-preview";
import { useSideTaskData, type DeliverableSummary, type SideDeliverable } from "./side-shared";
import { CheckCatalogButton, countChecks } from "@/features/reader/turns/Checklist";
import { deliverableTypeBadge } from "@/features/reader/DeliverablePartView";
import { VerdictSquare } from "@/features/reader/VerdictSquare";
import type { RightPlacement } from "./column-width";
import { FILTER_TAB } from "@/components/ui/tabs";
import { useVisibleTaskTab } from "./desk-tabs";
import { RightDock, type DockContent } from "./RightDock";
import { OtherFiles } from "@/features/reader/files/OtherFiles";
import { deliverableTurns, type TurnVersion } from "./deliverable-turns";
import { DeliverableTurnList } from "./DeliverableTurnList";
import type { Kind, TabRef } from "./tab-kinds";
import {
  openInboxAutomationRun,
  openInboxCheck,
  openInboxDeliverable,
  openInboxFile,
  openInboxFiles,
  openInboxGroup,
  openInboxOwn,
  openInboxPage,
  openInboxTurns,
  type InboxSectionKey,
  useInboxStore,
} from "./state";
import { foldCard, groupCard, groupOfCard, orderWith, overviewLayout, showCard, useCardFolded, type TaskCardKey } from "./overview-layout";
import { CardChooser, OverviewStack } from "./OverviewStack";
import { TaskLine } from "./TaskLine";
import { inboxTip } from "./ui/tooltip";
import { Button } from "@/components/ui/button";
import { CHECK_TONE, CHECK_MARK, CHECK_RANK } from "@/components/ui/check-look";

type CheckItem = TaskChecklistView["groups"][number]["items"][number];
type AutomationRun = NonNullable<ReturnType<typeof useTaskAutomationRuns>["data"]>[number];
type RelatedTask = Pick<Task, "id" | "title" | "state" | "ball"> & { rowFacts: Task["rowFacts"] | null };

/** One record a card can list. Its key is what the new-arrival marks remember it by. */
type Item =
  | { kind: "check"; key: string; item: CheckItem; path: string | null }
  | { kind: "deliverable"; key: string; item: DeliverableSummary }
  | { kind: "file"; key: string; file: TaskFile; label: string }
  | { kind: "change"; key: string; entry: HistoryEntry }
  | { kind: "changes-git"; key: string; count: number }
  | { kind: "made"; key: string; automationId: string; runNumber?: number; name: string }
  | { kind: "run"; key: string; run: AutomationRun; name: string }
  | { kind: "task"; key: string; task: RelatedTask; role: DependencyRole }
  | { kind: "relative"; key: string; task: RelatedTask; pressing: boolean };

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
  lines: Line[];
};
/** A record on one line; `quiet` unless it needs attention. */
type Line = { item: Item; quiet: boolean };

/**
 * What a card says on a computer: the few records worth a glance. A card with a tab leaves the others to it; `rest`
 * holds them, behind "n more", for the checks, which are read here as well, and for a card no tab lists.
 */
type Summary = { bar?: BarPart[]; lines: Line[]; rest: Line[] };

/**
 * A card of the right column. `summary` is what a computer shows of it; the phone unfolds it to all: `rows` show at rest, `rest` behind "n more", `folded` behind "OK n" (passed checks).
 * `signature` lists every record with its version, so a record whose line is new reads as arrived.
 */
type Widget = {
  key: InboxSectionKey;
  icon: IconName;
  /** A group's, which the reader named. */
  name?: string;
  count?: number;
  brief?: WidgetBrief;
  /** Set on the cards the phone folds; a card without one always shows whole. */
  gist?: Gist;
  summary: Summary;
  /** The task tree's card: how many of the task's children are finished; absent when it has none. */
  progress?: { done: number; total: number };
  rows: Item[];
  rest: Item[];
  folded: Item[];
  signature?: string;
  /** The task has nothing for it: it stands only where the reader added it. A group's card says here that it is off. */
  empty?: true;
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
  changes?: HistorySummary;
  hasStats: boolean;
  hasTurns?: boolean;
  /** A project's own policy. */
  policy?: string;
};

/** How many records each card lists at rest; the rest wait behind "n more". */
const AT_REST = 3;
const capCount = (n: number) => (n > 99 ? "99+" : String(n));
const ITEM_SEP = "\n";
const signatureOf = (items: readonly Item[], version: (item: Item) => string) =>
  items.map((item) => `${item.key}@${version(item)}`).join(ITEM_SEP);
const signedKey = (line: string) => line.slice(0, line.lastIndexOf("@"));

const CARD_ICON: Record<TaskCardKey, IconName> = {
  artifacts: "folder", checklist: "checks", automations: "reload", family: "family", context: "file", changes: "changes", stats: "activity", dependencies: "swap",
};

function widget(key: InboxSectionKey, items: Item[], extra: Partial<Widget> = {}, limit = AT_REST): Widget {
  return { key, icon: groupOfCard(key) === undefined ? CARD_ICON[key as TaskCardKey] : "sliders", rows: items.slice(0, limit), rest: items.slice(limit), folded: [], summary: { lines: [], rest: [] }, ...extra };
}

/** Whether a record needs the reader: a failed check or run, a deliverable with a failed check, a task waited for or stuck. */
function needsAttention(item: Item): boolean {
  switch (item.kind) {
    case "check": return item.item.status === "ng";
    // A dropped deliverable's verdicts no longer ask for anything.
    case "deliverable": return !item.item.dropped_at && (item.item.verdict_summary?.ng ?? 0) > 0;
    case "run": return item.run.state === "failed";
    case "task": return item.role === "waitsFor";
    case "relative": return item.pressing;
    default: return false;
  }
}

/** The first few of `items`; the others are kept only for a card that unfolds to them. */
function summaryOf(items: readonly Item[], { bar, unfolds }: { bar?: BarPart[]; unfolds?: boolean } = {}): Summary {
  const lines = items.map((item): Line => ({ item, quiet: !needsAttention(item) }));
  return { bar, lines: lines.slice(0, AT_REST), rest: unfolds ? lines.slice(AT_REST) : [] };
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
function gistLines(items: readonly Item[], calm: number): Gist["lines"] {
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
 * The one place that decides which cards a task has and what each lists. A card with nothing in it is left out; where
 * each stands, and whether the reader wants it, is the Overview's layout (overview-layout.ts).
 */
export function widgetsOf(facts: WidgetFacts): Widget[] {
  const { task, detail, index, lists, checklist, deliverables, deliverableEntities, automationRuns, automationNames, changes, hasStats, hasTurns, policy } = facts;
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
      widget("checklist", shown, {
        folded,
        brief: { value: `${capCount(ok)}/${capCount(total)}`, ...(tone ? { tone } : {}), ...(ng > 0 ? { ng } : {}) },
        gist: {
          tally: { ok: `${capCount(ok)}/${capCount(total)}`, ng },
          bar: checkShares(checklist.summary),
          lines: gistLines(all, 0),
        },
        summary: summaryOf(all, { bar: checkShares(checklist.summary), unfolds: true }),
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
      widget("artifacts", ordered, {
        count: deliverableEntities.length,
        brief: { value: capCount(deliverableEntities.length) },
        gist: { lines: gistLines(ordered, 1) },
        summary: summaryOf(ordered),
        signature: signatureOf(ordered, (entry) => (entry.kind === "deliverable" ? `${entry.item.latest ?? 0}:${entry.item.updated_at ?? ""}` : "")),
      }, 6),
    );
  } else if (deliverables.length) {
    const newest = [...deliverables]
      .sort((a, b) => b.file.at.localeCompare(a.file.at))
      .map((entry): Item => ({ kind: "file", key: entry.file.name, file: entry.file, label: entry.label }));
    list.push(
      widget("artifacts", newest, {
        count: deliverables.length,
        brief: { value: capCount(deliverables.length) },
        gist: { lines: gistLines(newest, 1) },
        summary: summaryOf(newest),
        signature: signatureOf(newest, (entry) => (entry.kind === "file" ? (entry.file.revision ?? entry.file.at) : "")),
      }),
    );
  }

  // Settings changes are named; the commits and pull requests are only counted.
  if (changes && changes.lines > 0) {
    const named = changes.latest.map((entry): Item => ({ kind: "change", key: `change:${entry.seq}`, entry }));
    const git: Item[] = changes.git > 0 ? [{ kind: "changes-git", key: "changes-git", count: changes.git }] : [];
    const items = [...named, ...git];
    list.push(
      widget("changes", items, {
        count: changes.lines,
        brief: { value: capCount(changes.lines) },
        gist: { lines: gistLines(items, GIST_NAMED) },
        // The commits' count keeps its line, however many settings changes there are.
        summary: summaryOf([...named.slice(0, AT_REST - git.length), ...git]),
        signature: signatureOf(items, (entry) => (entry.kind === "changes-git" ? String(entry.count) : "")),
      }, items.length),
    );
  }

  const runs = (automationRuns ?? [])
    .filter((run) => run.state !== "skipped")
    .sort((a, b) => Number(b.state === "failed") - Number(a.state === "failed") || b.at.localeCompare(a.at));
  if (task.madeBy || runs.length) {
    const made: Item[] = task.madeBy
      ? [{ kind: "made", key: `made:${task.madeBy.automationId}`, automationId: task.madeBy.automationId, runNumber: task.madeBy.runNumber, name: task.madeBy.name || automationNames.get(task.madeBy.automationId) || task.madeBy.automationId }]
      : [];
    const runItems = runs.map((run): Extract<Item, { kind: "run" }> => ({
      kind: "run",
      key: `${run.automationId}:${run.number}`,
      run,
      name: automationNames.get(run.automationId) ?? run.automationId,
    }));
    // Each automation by how it last went; what it did before is the tab's.
    const latest = runItems.filter(({ run }) => !runs.some((other) => other.automationId === run.automationId && other.at > run.at));
    list.push(
      widget("automations", [...made, ...runItems], {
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
          lines: gistLines(runItems.length > 0 ? runItems : made, 1),
        },
        summary: summaryOf([...made, ...latest]),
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
      .map((child): Item => ({ kind: "relative", key: child.id, task: child, pressing: true }));
    const parent = task.parent ? index.byId.get(task.parent) : undefined;
    // Without children, where the task sits is its parent.
    const above: Item[] = parent ? [{ kind: "relative", key: parent.id, task: parent, pressing: false }] : [];
    list.push(
      widget("family", [], counted
        ? {
            progress,
            brief: { value: `${capCount(progress.done)}/${capCount(progress.total)}`, ...(progress.done === progress.total ? { tone: "done" as const } : {}) },
            gist: { bar: childShares(progress, going), lines: gistLines(pressing, 0) },
          }
        : { gist: { lines: gistLines(above, 1) } }),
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
      widget("dependencies", dependencies, {
        count: dependencies.length,
        gist: { lines: gistLines(dependencies, 1) },
        summary: summaryOf(dependencies, { unfolds: true }),
      }),
    );
  }

  if (hasStats) list.push(widget("stats", []));

  // What the Context page shows (TaskAbout): the values, and a project's own policy.
  const context = detail?.values.context;
  if (typeof context === "string" && context.trim() || policy) list.push(widget("context", []));

  return list;
}

/**
 * Whether the Files entry stands where the artifacts card would be: the task has files to open, but its card has no
 * deliverable to list them under. The phone's details and the desktop's right column read the same rule.
 */
export function showsFilesEntry(cards: readonly Pick<Widget, "key">[], detail: TaskDetail | undefined): boolean {
  return !cards.some((card) => card.key === "artifacts") && !!detail?.files.length;
}

/**
 * Without deliverable entities, expanding the card lists every task file, so "more" counts all files beyond the
 * visible rows: the hidden deliverables, the folder's other files (logs, data) and the work files.
 */
export function filesBeyondRows(card: Widget, shelves: FileShelves): number {
  return Math.max(0, shelves.folder.length + shelves.work.length - card.rows.length);
}

export type OpenTaskData = ReturnType<typeof useSideTaskData> & { task: Task };

const EMPTY_WIDGETS: Widget[] = [];

/** The cards a task has nothing for, the same objects each time so that none is drawn again. */
const EMPTY_CARD = Object.fromEntries((Object.keys(CARD_ICON) as TaskCardKey[]).map((key) => [key, { ...widget(key, []), empty: true }])) as Partial<Record<InboxSectionKey, Widget>>;

/** One task's cards and everything they draw from. */
type OverviewContent = Pick<OpenTaskData, "task" | "detail" | "shelves" | "index" | "lists"> & {
  /** The cards in view, in the reader's order. */
  widgets: Widget[];
  /** Every card there is, in the reader's order, those not in view included. */
  offered: Widget[];
  /** Why a card's records could not be read: without them a card that is empty may not be. */
  failures: Partial<Record<InboxSectionKey, unknown>>;
  checklist: TaskChecklistView | undefined;
  /** A project's own policy. */
  policy?: string;
  turns: readonly TurnBoundary[];
  hasOlderTurns: boolean;
  loadOlderTurns: () => void;
  loadingOlderTurns: boolean;
};

export type OverviewRead = {
  /** What is here so far. */
  content: OverviewContent;
  loading: boolean;
  /** Whether `content` is all there is to show: everything is here, or the rest is not on its way. */
  complete: boolean;
  /** Whether the task itself is not on its way. */
  stopped: boolean;
};

/** Everything the cards are made from, read for the opened task. */
export function useWidgets({ task, detail, detailStopped, shelves, index, lists, deliverables, deliverableEntities, deliverablesLoading, deliverablesError }: OpenTaskData): OverviewRead {
  const { id } = task;
  const { turns, checklist: checks, historyLoading, checksLoading, turnsLoading, failure, hasOlderTurns, loadOlderTurns: fetchOlderTurns, loadingOlderTurns } = useTaskTurnChecks(id);
  const unreachable = useOutOfReach();
  // The checks are listed by turn: until the turns are here they have no list to stand in. Without turns to come, they are listed plainly.
  const turnsAwaited = turnsLoading && !failure && !unreachable;
  const checklist = turnsAwaited ? undefined : checks;
  const automationQuery = useTaskAutomationRuns(id);
  const automationRuns = automationQuery.data;
  const { data: automationList, error: automationListError } = useCachedAutomationList();
  const cachedAutomations = automationList?.automations;
  const automationNames = useMemo(
    () => new Map(cachedAutomations?.map((item) => [item.id, item.name]) ?? []),
    [cachedAutomations],
  );
  // History says which figures are current: read before it, they would be read again.
  const { query: stats, ready: hasStats } = useTaskRunStats(id, "self", !historyLoading);
  const hasTurns = turns.length > 0 || hasOlderTurns;
  const policy = usePolicies(id, task.kind === "project").policyOf(id)?.text;
  const changes = useTaskChangeSummary(id, !historyLoading);

  const layout = useDeviceValue(overviewLayout);
  const cards = useMemo(
    () => widgetsOf({ task, detail, index, lists, checklist, deliverables, deliverableEntities, automationRuns, automationNames, changes: changes.data, hasStats, hasTurns, policy }),
    [task, detail, index, lists, checklist, deliverables, deliverableEntities, automationRuns, automationNames, changes.data, hasStats, hasTurns, policy],
  );
  const { t: tc } = useTranslation("changes");
  const groups = useChangeGroups();
  const groupCards = useMemo(
    () => groups?.map((group) => widget(groupCard(group.id), [], { name: groupTitle(tc, group), ...!group.widget && { empty: true as const } })) ?? [],
    [groups, tc],
  );
  const { widgets, offered } = useMemo(() => {
    // A group deleted since the order was saved has no card.
    const all = orderWith(layout, groupCards.map(({ key }) => key))
      .flatMap((key) => [...cards, ...groupCards].find((card) => card.key === key) ?? EMPTY_CARD[key] ?? []);
    return { widgets: all.filter(({ key, empty }) => layout.shown[key] ?? !empty), offered: all };
  }, [cards, groupCards, layout]);
  const failures = useMemo(
    () => ({ artifacts: deliverablesError, checklist: failure, automations: automationQuery.error ?? automationListError, changes: changes.error }),
    [deliverablesError, failure, automationQuery.error, automationListError, changes.error],
  );
  const loadOlderTurns = useCallback(() => { void fetchOlderTurns(); }, [fetchOlderTurns]);
  const content = useMemo(
    () => ({ task, detail, shelves, index, lists, widgets, offered, failures, checklist, policy, turns, hasOlderTurns, loadOlderTurns, loadingOlderTurns }),
    [task, detail, shelves, index, lists, widgets, offered, failures, checklist, policy, turns, hasOlderTurns, loadOlderTurns, loadingOlderTurns],
  );
  const detailLoading = !detail || detail.id !== id;
  const loading = detailLoading || checksLoading || turnsAwaited || deliverablesLoading || automationQuery.isLoading || changes.isLoading || stats.isLoading || !groups;
  return {
    content,
    loading,
    complete: !loading || (cards.length > 0 && (unreachable || detailStopped)),
    stopped: detailStopped,
  };
}

/**
 * One arrival rule for every card:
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

export type Arrived = (card: InboxSectionKey, itemKey: string) => boolean;

/** New-arrival pill for rows with records the user has yet to see. */
function FreshMark() {
  const { t } = useTranslation("ui");
  return <FreshBadge>{t("inbox.newBadge")}</FreshBadge>;
}

/** Placeholder right column before the first snapshot: pinned overview panel or 44px strip. */
export const RightPanelSkeleton = memo(function RightPanelSkeleton({ placement }: { placement: RightPlacement }) {
  if (placement === "pinned") {
    return (
      <div aria-hidden="true" data-inbox-right="pinned" data-inbox-right-skeleton className="animate-placeholder">
        <div data-inbox-right-panel data-state="pinned">
          <div data-inbox-right-head className="pane-side items-center">
            <Bar className="h-3.5 w-10" />
            <span className="flex size-(--control) flex-none items-center justify-center">
              <Bar className="size-4 rounded-mark" />
            </span>
          </div>
          <div data-widget-right className="pane-side overflow-hidden">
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
        <span className="flex size-(--control) flex-none items-center justify-center">
          <Bar className="size-4 rounded-mark" />
        </span>
        <div data-inbox-right-strip-widgets>
          {[0, 1, 2, 3].map((index) => (
            <span key={index} className="flex size-(--control) flex-none items-center justify-center">
              <Bar className="size-4 rounded-mark" />
            </span>
          ))}
        </div>
      </div>
    </div>
  );
});

type DeskRight = DockContent & {
  overviewHost: HTMLElement | null;
  overviewShown: boolean;
  overviewInRight: boolean;
  showOverview: () => void;
};

export const InboxRightPanel = memo(function InboxRightPanel({ placement, desk }: { placement: RightPlacement; desk?: DeskRight }) {
  const { task, detail, detailStopped, shelves, index, lists, deliverables, deliverableEntities, deliverablesLoading, deliverablesError } = useSideTaskData();
  const { t } = useTranslation("ui");
  const openData = useMemo<OpenTaskData | null>(
    () => (task ? { task, detail, detailStopped, shelves, index, lists, deliverables, deliverableEntities, deliverablesLoading, deliverablesError } : null),
    [task, detail, detailStopped, shelves, index, lists, deliverables, deliverableEntities, deliverablesLoading, deliverablesError],
  );
  return openData ? (
    <TaskRightPanel placement={placement} data={openData} desk={desk} />
  ) : (
    <RightPanel placement={placement} widgets={EMPTY_WIDGETS} desk={desk}>
      {() => <p className={EMPTY_NOTE}>{t("inbox.nothingChosen")}</p>}
    </RightPanel>
  );
});

/**
 * What the Overview shows while a task is read, wherever it stands: another task's last complete cards until the shared
 * loading delay elapses, then none (its skeleton); the same task's stay until the next complete set. State is adjusted
 * during render so ready updates commit once.
 */
export function useShownOverview({ content, complete, stopped }: OverviewRead) {
  const ready = complete ? content : null;
  const { kept, held, busy, waited } = useKeptWhileWaiting(ready, content.task.id, each => each.task.id, stopped);
  return { shown: ready ?? kept, held, busy, waited };
}

/** The Overview before any of its cards are here. */
export function TaskOverviewSkeleton({ phone, standing }: { phone?: boolean; standing?: boolean }) {
  const part = (name: "primary" | "secondary") => phone ? { "data-phone-skeleton": true } : { "data-inbox-widget-skeleton": name };
  return <>
    <div {...part("primary")}><RegionSkeleton shape="overviewPrimary" standing={standing} /></div>
    <div {...part("secondary")}><RegionSkeleton shape="overviewSecondary" standing={standing} /></div>
  </>;
}

/** The Overview's cards, their skeleton before any are here, or the line that says there are none. */
export function OverviewCards({ shown, arrived, phone, waited }: {
  shown: OverviewContent | null; arrived: Arrived; phone?: boolean;
  /** The wait ran out on another task's cards (useShownOverview). */
  waited?: boolean;
}) {
  if (!shown) return <TaskOverviewSkeleton phone={phone} standing={waited} />;
  return <TurnWordsScope><Widgets key={shown.task.id} {...shown} arrived={arrived} phone={phone} /></TurnWordsScope>;
}

function TaskRightPanel({ data, placement, desk }: { data: OpenTaskData; placement: RightPlacement; desk?: DeskRight }) {
  const { shown, held, busy, waited } = useShownOverview(useWidgets(data));
  // The rail's icons keep their places while the task is read, without the figures of the task left (WidgetStrip's `busy`).
  return (
    <RightPanel placement={placement} arrivalsTask={shown?.task} widgets={held?.widgets ?? EMPTY_WIDGETS} busy={busy} desk={desk}>
      {({ arrived }) => <OverviewCards shown={shown} arrived={arrived} waited={waited} />}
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
  const arrivals = useArrivals(arrivalsTask, widgets, desk?.overviewShown ?? placement === "pinned");
  const overview = <div ref={measureScrollGutter} data-widget-right className="pane-side scroll-gutter-bleed" aria-busy={busy || undefined} inert={busy}>{children(arrivals)}</div>;
  const portal = desk?.overviewHost ? createPortal(overview, desk.overviewHost) : null;
  return <>
    <RightDock placement={placement} desk={desk} body={overview} widgets={(interaction) =>
      <WidgetStrip widgets={desk && !desk.overviewInRight ? EMPTY_WIDGETS : widgets}
        fresh={arrivals.fresh} peek={interaction.peek} busy={busy}
        onOpen={(key, event) => interaction.openSection(key, event, desk?.showOverview)} />}
    />
    {portal}
  </>;
}

type Words = ReturnType<typeof useTranslation<"ui">>["t"];

/** A card's name. The tree and the dependencies keep the names main gives them (reader). */
export function cardLabel({ key, name }: Pick<Widget, "key" | "name">, t: Words): string {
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
    case "changes":
      return t("inbox.view.changes");
    default:
      return name!;
  }
}

/** "Children 1/2 done", for the tree's heading and its strip button; nothing for a task without children. */
const childrenWords = (card: Pick<Widget, "progress">, t: Words) =>
  card.progress ? t("inbox.widgets.children", { done: card.progress.done, n: card.progress.total }) : undefined;

export function stripButtonLabel(card: Pick<Widget, "key" | "name" | "brief" | "progress">, t: Words) {
  const title = cardLabel(card, t);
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

/** A section with nothing to list says so on the pane's line. */
const EMPTY_NOTE = "m-0 px-pane py-4 text-sm text-soft";

/** A strip button that carries a figure: the icon over it, from the top of a taller cell. */
const STRIP_FIGURE_CELL = "h-(--layout-strip-cell-h) flex-col justify-start gap-0.5 pt-1.5";

function WidgetStrip({
  widgets,
  fresh,
  peek,
  busy,
  onOpen,
}: {
  widgets: Widget[];
  fresh: (key: InboxSectionKey) => boolean;
  peek: boolean;
  busy: boolean;
  onOpen: (key: InboxSectionKey, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const { t } = useTranslation("ui");
  return (
      <div data-inbox-right-strip-widgets aria-busy={busy || undefined} inert={busy}>
        {widgets.map((card) => {
          // While another task is read, a figure keeps its room and says nothing: it is the task left's.
          const buttonLabel = busy ? cardLabel(card, t) : stripButtonLabel(card, t);
          const tone = busy ? undefined : card.brief?.tone;
          return (
            <Button
              key={card.key}
              type="button"
              variant="quiet"
              size="icon"
              data-tone={tone}
              className={card.brief ? STRIP_FIGURE_CELL : undefined}
              onClick={(event) => onOpen(card.key, event)}
              aria-label={buttonLabel}
              aria-expanded={peek}
              aria-controls="inbox-right-panel"
              tabIndex={peek ? -1 : undefined}
              {...inboxTip(buttonLabel, "left")}
            >
              <Icon name={tone === "ng" ? CHECK_MARK.ng : card.icon} className={cn(tone === "ng" && "text-(--sent-back)", tone === "done" && "text-done")} />
              {card.brief && (
                <span aria-hidden="true" className={cn("text-center text-micro font-medium tabular-nums", tone === "ng" ? "text-(--sent-back)" : "text-muted")}>
                  {!busy && card.brief.value}
                </span>
              )}
              {!busy && fresh(card.key) && <NewDot className="absolute end-1.5 top-1.5" aria-hidden="true" />}
            </Button>
          );
        })}
      </div>
  );
}

function useOverviewTab(taskId: string, matches: (ref: TabRef) => boolean) {
  const { value } = useVisibleTaskTab(taskId, (ref) => matches(ref) ? true : undefined);
  return !!value;
}

/** Keyed by task so expanded lists fold back when another task opens. */
export const Widgets = memo(function Widgets({
  phone,
  task,
  detail,
  shelves,
  index,
  lists,
  widgets: inView,
  offered,
  failures,
  checklist,
  policy,
  turns,
  hasOlderTurns,
  loadOlderTurns,
  loadingOlderTurns,
  arrived,
}: OverviewContent & { arrived: Arrived; phone?: boolean }) {
  const { t } = useTranslation(["ui", "reader"]);
  const filled = offered.filter((card) => !card.empty);
  // The phone folds every card already and has no way to add one, so it shows each the task has something for.
  const widgets = phone ? filled : inView;
  const artifacts = offered.find(({ key }) => key === "artifacts");
  const deliverableNames = useMemo(() => new Map([...artifacts?.rows ?? [], ...artifacts?.rest ?? []]
    .flatMap((item): [string, string][] => item.kind === "deliverable" ? [[item.item.id, item.item.name]] : [])), [artifacts]);

  const { mutate: editGroup } = useChangeGroupEdit();
  const showInView = (key: InboxSectionKey, on: boolean) => {
    const group = groupOfCard(key);
    if (group === undefined) overviewLayout.set(showCard(overviewLayout.get(), key, on));
    else editGroup({ id: group, input: { widget: on } });
  };

  const draw = (card: Widget, label: string) => {
    const group = groupOfCard(card.key);
    if (group !== undefined) return <GroupWidgetCard taskId={task.id} card={card} label={label} group={group} phone={phone} />;
    if (card.empty) {
      const error = failures[card.key];
      return <DeskCard taskId={task.id} card={card} label={label} count={error ? undefined : t("inbox.widgets.empty")}>
        {error ? <ReadFailure error={error} /> : null}
      </DeskCard>;
    }
    if (card.key === "family") {
      const root = lists?.family?.root;
      return root ? (
        <FamilyWidgetCard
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
      return <StatsCard taskId={task.id} phone={phone} />;
    }
    if (card.key === "context") {
      return <ContextWidgetCard taskId={task.id} detail={detail} policy={policy} card={card} label={label} phone={phone} />;
    }
    if (!phone) {
      return <SummaryCard taskId={task.id} card={card} label={label} arrived={arrived} />;
    }
    if (card.key === "checklist") {
      return (
        <ChecklistWidgetCard
          taskId={task.id}
          card={card}
          label={label}
          checklist={checklist}
          deliverableNames={deliverableNames}
          turns={turns}
          hasOlderTurns={hasOlderTurns}
          loadOlderTurns={loadOlderTurns}
          loadingOlderTurns={loadingOlderTurns}
          arrived={arrived}
        />
      );
    }
    if (card.key === "artifacts") {
      return (
        <ArtifactsWidgetCard
          taskId={task.id}
          card={card}
          label={label}
          detail={detail}
          shelves={shelves}
          arrived={arrived}
        />
      );
    }
    return <ListWidgetCard taskId={task.id} card={card} label={label} arrived={arrived} />;
  };
  const cards = widgets.map((card) => {
    const label = cardLabel(card, t);
    return { key: card.key, label, node: draw(card, label) };
  });
  // A task whose only files are work files gets a way to them, in place of the artifacts card.
  const files = showsFilesEntry(filled, detail) && <FilesEntryButton taskId={task.id} phone={phone} />;
  const nothing = !filled.length && !widgets.length && !files && <p className={cn(EMPTY_NOTE, phone && "px-0")}>{t("inbox.widgets.nothing")}</p>;
  if (phone) return <>{cards.map(({ key, node }) => <Fragment key={key}>{node}</Fragment>)}{files}{nothing}</>;
  return <>
    <OverviewStack cards={cards} />
    {files}
    {nothing}
    <CardChooser cards={offered.map((card) => ({ key: card.key, label: cardLabel(card, t) }))} shown={new Set(widgets.map(({ key }) => key))} onShow={showInView} />
  </>;
});

const FamilyWidgetCard = memo(function FamilyWidgetCard({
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
  const tree = <FamilyTree root={root} current={taskId} index={index} onPick={openTaskLink} phone={phone} />;
  if (phone) return <PhoneSection card={card} label={label} count={childrenWords(card, t)}>{tree}</PhoneSection>;
  return (
    <DeskCard taskId={taskId} card={card} label={label} count={childrenWords(card, t)}>
      {tree}
    </DeskCard>
  );
});

/** A text at a glance runs its lines together: headings would read as stray words there, and the marks that open a line as stray signs. */
const HEADING_LINE = /^\s*#+\s.*$/gm;
const BLOCK_MARK = /^\s*(?:#+|[-*>])\s+/gm;
const glanceOf = (text: string) => (text.replace(HEADING_LINE, "").trim() || text).replace(BLOCK_MARK, "");

const ContextWidgetCard = memo(function ContextWidgetCard({ taskId, detail, policy, card, label, phone }: { taskId: string; detail: TaskDetail | undefined; policy?: string; card: Widget; label: string; phone?: boolean }) {
  if (phone) {
    return (
      <button
        type="button"
        data-inbox-widget={card.key}
        data-widget-open={card.key}
        onClick={() => openInboxPage(taskId, "context")}
        className="flex w-full cursor-pointer items-center text-left"
      >
        <LinkLine icon={card.icon} label={label} />
      </button>
    );
  }
  const about = [detail?.values.values.goal, detail?.values.context, policy].find((text): text is string => typeof text === "string" && !!text.trim());
  return (
    <DeskCard taskId={taskId} card={card} label={label}>
      {about && <p dir="auto" className="m-0 line-clamp-2 wrap-anywhere text-sm text-muted">{glanceOf(about)}</p>}
    </DeskCard>
  );
});

/** One group of the change history: how much changed today, in every task, and the latest of it. */
const GroupWidgetCard = memo(function GroupWidgetCard({ taskId, card, label, group, phone }: { taskId: string; card: Widget; label: string; group: number; phone?: boolean }) {
  const today = useGroupToday(group);
  const open = (seq?: number) => openInboxGroup(taskId, group, seq);
  const body = today.error ? <ReadFailure error={today.error} /> : <GroupRows today={today} onOpen={open} />;
  return phone
    ? <PhoneSection card={card} label={label} action={<Button type="button" variant="quiet" size="icon" data-widget-open={card.key} aria-label={label} onClick={() => open()}><Icon name="right" className="size-3" /></Button>} count={today.words}>{body}</PhoneSection>
    : <DeskCard taskId={taskId} card={card} label={label} count={today.words}>{body}</DeskCard>;
});

/** A line that only leads elsewhere: its name and the arrow. */
function LinkLine({ icon, label }: { icon: IconName; label: string }) {
  return (
    <>
      <Icon name={icon} data-widget-caption-icon />
      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{label}</span>
      <Icon name="right" data-widget-caption-icon />
    </>
  );
}

function FilesEntryButton({ taskId, phone }: { taskId: string; phone?: boolean }) {
  const { t } = useTranslation("reader");
  const active = useOverviewTab(taskId, (ref) => ref.kind === "files");
  return (
    <button
      type="button"
      data-reader-entry="files"
      {...(phone
        ? { "data-phone-link": true }
        : { "data-inbox-widget": "files", "data-active": active || undefined })}
      onClick={() => openInboxFiles(taskId)}
      className={cn("flex cursor-pointer items-center text-left", phone && "w-full")}
    >
      <LinkLine icon="folder" label={t("files.otherFiles")} />
    </button>
  );
}

const ChecklistWidgetCard = memo(function ChecklistWidgetCard({
  taskId,
  card,
  label,
  checklist,
  deliverableNames,
  turns,
  hasOlderTurns,
  loadOlderTurns,
  loadingOlderTurns,
  arrived,
}: {
  taskId: string;
  card: Widget;
  label: string;
  checklist: TaskChecklistView | undefined;
  deliverableNames: ReadonlyMap<string, string>;
  turns: readonly TurnBoundary[];
  hasOlderTurns: boolean;
  loadOlderTurns: () => void;
  loadingOlderTurns: boolean;
  arrived: Arrived;
}) {
  const { t } = useTranslation("ui");
  const [moreOpen, setMoreOpen] = useState(false);
  const [okOpen, setOkOpen] = useState(false);
  const { value: activeCheck } = useVisibleTaskTab(taskId, (ref) => ref.kind === "checklist" ? ref.itemId : undefined);

  useEffect(() => {
    if (!activeCheck) return;
    if (!card.folded.some((item) => item.kind === "check" && item.key === activeCheck)) return;
    setOkOpen(true);
  }, [activeCheck, card.folded]);

  const row = (item: Item) => {
    if (item.kind !== "check") return null;
    return (
      <CheckRow
        key={item.key}
        item={item.item}
        verdictVersions={checklist?.verdictVersions}
        deliverableNames={deliverableNames}
        active={activeCheck === item.key}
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
        {card.rows.map(row)}
      </ul>
      {moreCount > 0 && (
        <>
          <DisclosureBody open={moreOpen}>
            <ul className="m-0 flex list-none flex-col p-0">
              <Grouped items={card.rest} row={row} />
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
          <DisclosureBody open={okOpen}>
            <ul className="m-0 flex list-none flex-col p-0">
              <Grouped items={card.folded} row={row} />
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
  const turnList = checklist && (turns.length > 0 || hasOlderTurns) && (
    <TurnCheckIndexList
      taskId={taskId}
      checklist={checklist}
      turns={turns}
      mode="accordion"
      initialVisibleTurns={1}
      hasOlderTurns={hasOlderTurns}
      onLoadOlder={loadOlderTurns}
      loadingOlder={loadingOlderTurns}
      onSelectItem={(itemId, seq) => openInboxCheck(taskId, itemId, seq)}
    />
  );
  return (
    <PhoneSection card={card} label={label} action={<CheckCatalogButton taskId={taskId} />}>
      {checklist && <CheckFigure summary={checklist.summary} />}
      {turnList || flatList}
    </PhoneSection>
  );
});

const ArtifactsWidgetCard = memo(function ArtifactsWidgetCard({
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
  const entities = useMemo(() => [...card.rows, ...card.rest].flatMap((item) => item.kind === "deliverable" ? [item.item] : []), [card]);
  const byTurn = useMemo(() => deliverableTurns(entities), [entities]);
  const hasDeliverableEntities = entities.length > 0;
  const artifactFiles = detail && shelves ? { task: detail, shelves } : null;
  const otherFilesCount = artifactFiles ? artifactFiles.shelves.folder.length + artifactFiles.shelves.work.length : 0;
  const moreCount = !artifactFiles ? card.rest.length : filesBeyondRows(card, artifactFiles.shelves);
  const restFresh = card.rest.some((item) => arrived(card.key, item.key));

  const arrivedForFile = useCallback((name: string) => arrived(card.key, name), [arrived, card.key]);
  const onOpenFile = useCallback((path: string) => openInboxFile(taskId, path), [taskId]);

  const row = (item: Item) => {
    const isFresh = arrived(card.key, item.key);
    if (item.kind === "file" && detail) {
      return (
        <li key={item.key}>
          <ScanFileRow
            task={detail}
            file={item.file}
            title={item.label}
            fresh={isFresh}
            onClick={() => openInboxFile(taskId, item.file.name)}
          />
        </li>
      );
    }
    return null;
  };

  const turnRow = (entry: { item: DeliverableSummary; version?: TurnVersion }) => (
    <DeliverableEntityRow
      key={entry.item.id + "@" + (entry.version?.number ?? "latest")}
      taskId={taskId}
      item={entry.item}
      version={entry.version}
      fresh={arrived(card.key, entry.item.id)}
    />
  );

  return (
    <PhoneSection card={card} label={label} count={card.count}>
      {hasDeliverableEntities ? (
        <DeliverableTurnList taskId={taskId} index={byTurn} row={turnRow} />
      ) : artifactFiles && moreCount > 0 ? (
        <>
          <DisclosureBody open={!moreOpen}>
            <ul className="m-0 flex list-none flex-col p-0">
              {card.rows.map(row)}
            </ul>
          </DisclosureBody>
          <DisclosureBody open={moreOpen} release>
            <ArtifactsScanList
              {...artifactFiles}
              arrived={arrivedForFile}
              onOpenFile={onOpenFile}
            />
          </DisclosureBody>
        </>
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col p-0">
            {card.rows.map(row)}
          </ul>
          {moreCount > 0 && (
            <DisclosureBody open={moreOpen}>
              <ul className="m-0 flex list-none flex-col p-0">
                <Grouped items={card.rest} row={row} />
              </ul>
            </DisclosureBody>
          )}
        </>
      )}
      {moreCount > 0 && !hasDeliverableEntities && (
        <MoreLine
          label={moreOpen ? t("inbox.widgets.collapse") : t("inbox.widgets.more", { n: moreCount })}
          open={moreOpen}
          fresh={!moreOpen && restFresh}
          onClick={() => setMoreOpen((prev) => !prev)}
        />
      )}
      {hasDeliverableEntities && artifactFiles && otherFilesCount > 0 && (
        // Another kind of thing than the rows above, not more of them: it stands a step apart, its name over what it opens.
        <OtherFiles count={otherFilesCount} className="mt-2" bodyClassName="pt-1">
          <ArtifactsScanList
            {...artifactFiles}
            arrived={arrivedForFile}
            onOpenFile={onOpenFile}
          />
        </OtherFiles>
      )}
    </PhoneSection>
  );
});

/** What a computer shows of a card: how its records divide, then the few worth a glance, one line each. */
function SummaryCard({ taskId, card, label, arrived }: { taskId: string; card: Widget; label: string; arrived: Arrived }) {
  const { t } = useTranslation("ui");
  const { summary } = card;
  const lines = [...summary.lines, ...summary.rest];
  const news = [...card.rows, ...card.rest, ...card.folded].filter((item) => arrived(card.key, item.key));
  const checks = card.key === "checklist";
  // The commits have a count of their own on their line, which the heading's would contradict.
  const count = checks ? (summary.bar?.length ? card.brief && t("inbox.right.ok", { n: card.brief.value }) : t("inbox.widgets.empty")) : card.key === "changes" ? undefined : card.count;
  return (
    <DeskCard taskId={taskId} card={card} label={label} count={count} ng={card.brief?.ng}
      fresh={news.length > 0} unlisted={news.some(({ key }) => !lines.some(({ item }) => item.key === key))}
      action={checks && <CheckCatalogButton taskId={taskId} />}>
      {(!!summary.bar?.length || lines.length > 0) && <SummaryLines taskId={taskId} summary={summary} arrived={(key) => arrived(card.key, key)} />}
    </DeskCard>
  );
}

function SummaryLines({ taskId, summary: { bar, lines, rest }, arrived }: { taskId: string; summary: Summary; arrived?: (itemKey: string) => boolean }) {
  const { t } = useTranslation("ui");
  const [more, setMore] = useState(false);
  const row = ({ item, quiet }: Line) => <SummaryLine key={item.key} taskId={taskId} item={item} quiet={quiet} fresh={!!arrived?.(item.key)} />;
  return (
    <>
      {bar && <ShareBar parts={bar} />}
      {lines.length > 0 && <ul className="m-0 flex list-none flex-col p-0">{lines.map(row)}</ul>}
      {rest.length > 0 && (
        <>
          <DisclosureBody open={more} release><ul className="m-0 flex list-none flex-col p-0">{rest.map(row)}</ul></DisclosureBody>
          <MoreLine
            label={more ? t("inbox.widgets.collapse") : t("inbox.widgets.more", { n: rest.length })}
            open={more}
            fresh={!more && rest.some(({ item }) => arrived?.(item.key))}
            onClick={() => setMore(!more)}
          />
        </>
      )}
    </>
  );
}

/** What pressing a record's line opens, and the tab that then stands for it. */
function lineTarget(taskId: string, item: Item): { open: () => void; tab?: (ref: TabRef) => boolean } {
  const run = (automationId: string, runNumber?: number) => ({
    open: () => openInboxAutomationRun(taskId, automationId, runNumber),
    tab: (ref: TabRef) => ref.kind === "automation" && ref.automationId === automationId && ref.runNumber === runNumber,
  });
  switch (item.kind) {
    case "check": return { open: () => openInboxCheck(taskId, item.key), tab: (ref) => ref.kind === "checklist" && ref.itemId === item.key };
    case "deliverable": return { open: () => openInboxDeliverable(taskId, item.key), tab: (ref) => ref.kind === "deliverable" && ref.deliverableId === item.key };
    case "file": return { open: () => openInboxFile(taskId, item.key), tab: (ref) => ref.kind === "file" && ref.path === item.key };
    case "made": return run(item.automationId, item.runNumber);
    case "run": return run(item.run.automationId, item.run.number);
    case "change":
    case "changes-git": return { open: () => openInboxOwn(taskId, "app-changes") };
    case "task":
    case "relative": return { open: () => openTaskLink(item.task.id) };
  }
}

/** A record of a card's summary: pressed, it opens. A check is a sentence, which takes two lines; anything else is a name on one. */
function SummaryLine({ taskId, item, quiet, fresh }: Line & { taskId: string; fresh: boolean }) {
  const { mark, name, end } = useRecordLine(item, quiet, formatGlanceTime);
  const { open, tab } = lineTarget(taskId, item);
  const active = useOverviewTab(taskId, (ref) => !!tab?.(ref));
  const source = useInboxStore((state) => state.sourceCheckByTask[taskId]);
  const sourceShown = useOverviewTab(taskId, (ref) => ref.kind === "deliverable" && ref.deliverableId === source?.deliverableId);
  const sentence = item.kind === "check";
  const dropped = item.kind === "deliverable" && !!item.item.dropped_at;
  return (
    <li>
      <button type="button" data-inbox-scan-row data-summary-line={item.key} data-active={active || undefined} aria-current={active ? "true" : undefined}
        data-origin={sentence && sourceShown && source?.itemId === item.key || undefined}
        onClick={open} className={cn("flex min-w-0 cursor-pointer gap-2 text-left", sentence ? "items-start" : "items-center")}>
        <span className={sentence ? FIRST_LINE_MARK : "lead"}>{mark}</span>
        <span data-widget-row-title dir="auto" className={cn("min-w-0 flex-1", sentence ? "line-clamp-2 wrap-anywhere" : "truncate", dropped && "line-through opacity-60", !active && fresh && "font-medium")}>{name}</span>
        {fresh && <FreshMark />}
        {end}
      </button>
    </li>
  );
}

const ListWidgetCard = memo(function ListWidgetCard({ taskId, card, label, arrived }: { taskId: string; card: Widget; label: string; arrived: Arrived }) {
  const { t } = useTranslation("ui");
  const [moreOpen, setMoreOpen] = useState(false);
  const row = (item: Item) => {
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
      case "change":
        return <ChangeRow key={item.key} entry={item.entry} fresh={isFresh} onOpen={() => openInboxOwn(taskId, "app-changes")} />;
      case "changes-git":
        return <ChangeGitRow key={item.key} count={item.count} fresh={isFresh} onOpen={() => openInboxOwn(taskId, "app-changes")} />;
      default:
        return null;
    }
  };

  const moreCount = card.rest.length;
  const restFresh = card.rest.some((item) => arrived(card.key, item.key));

  return (
    <PhoneSection card={card} label={label} count={card.count}>
      <ul className="m-0 flex list-none flex-col p-0">
        {card.rows.map(row)}
      </ul>
      {moreCount > 0 && (
        <>
          <DisclosureBody open={moreOpen}>
            <ul className="m-0 flex list-none flex-col p-0">
              <Grouped items={card.rest} row={row} />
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
    </PhoneSection>
  );
});
/**
 * Calm, scannable file index for the right column.
 * Uses the exact same quiet FreshMark as Checklist and Runs; clicking opens the file in a wide center tab.
 */
function ArtifactsScanList({
  task,
  shelves,
  arrived,
  onOpenFile,
}: {
  task: TaskDetail;
  shelves: FileShelves;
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
        className={cn(FILTER_TAB, "group max-w-[min(var(--layout-file-tab-max),100%)]")}
      >
        <span className="min-w-0 truncate">{label}</span>
        <span data-widget-meta className="flex-none tabular-nums group-data-active:text-muted">{count}</span>
      </button>
    );
  };

  return (
    <div className="flex flex-col gap-1">
      {(top.length > 0 || shelves.work.length > 0) && (
        <div role="toolbar" aria-label={t("files.path")} data-widget-tabs className="flex flex-wrap items-center">
          {shelves.folder.length > 0 && tab("", t("files.all"), shelves.folder.length)}
          {top.map((item) => tab(item.path, baseName(item.path), item.count))}
          {shelves.work.length > 0 && tab(WORK_FOLDER, t("files.work"), shelves.work.length)}
        </div>
      )}

      {!inView.length && (
        <div className="px-2 py-4">
          <Message tone="empty" icon="folder" title={t("files.empty")} />
        </div>
      )}

      {inView.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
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

/** The mark of a row of two or more lines: in the lead column, centred on the first line. */
const FIRST_LINE_MARK = "lead h-[calc(var(--text-base)*var(--text-base--line-height))]";

function ScanFileRow({
  task,
  file,
  title,
  fresh,
  onClick,
}: {
  task: TaskDetail;
  file: TaskFile;
  title: ReactNode;
  fresh: boolean;
  onClick: () => void;
}) {
  const { i18n } = useTranslation("ui");
  const active = useOverviewTab(task.id, (ref) => ref.kind === "file" && ref.path === file.name);
  const media = isMedia(file.name);
  return (
    <button
      type="button"
      data-inbox-scan-row
      data-active={active || undefined}
      aria-current={active ? "true" : undefined}
      onClick={onClick}
      className="flex min-w-0 cursor-pointer items-center gap-2 text-left"
    >
      {media ? (
        <span className="block size-4 flex-none overflow-hidden rounded-mark border border-line bg-well">
          <Thumb task={task} file={file} className="size-full" />
        </span>
      ) : (
        <Icon name={iconForFile(file.name)} className="text-muted" />
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1">
          <span data-widget-row-title className={cn("min-w-0 truncate text-ink", !active && fresh && "font-medium")}>
            {title}
          </span>
        </span>
      </span>
      <span className="flex flex-none flex-col items-end gap-0.5">
        {fresh && <FreshMark />}
        <span data-widget-meta className="tabular-nums">{formatLogTime(file.at, i18n.language)}</span>
      </span>
    </button>
  );
}

type CardTab = { tab: Kind; group?: number; open: (taskId: string) => void };

/** Where a card's heading leads: the tab that has all of it, and the tab that then stands open. A card without one is all there is. */
const OPENS: Partial<Record<InboxSectionKey, CardTab>> = {
  checklist: { tab: "turns", open: openInboxTurns },
  artifacts: { tab: "files", open: openInboxFiles },
  changes: { tab: "app-changes", open: (taskId) => openInboxOwn(taskId, "app-changes") },
  automations: { tab: "app-automations", open: (taskId) => openInboxOwn(taskId, "app-automations") },
  stats: { tab: "stats", open: (taskId) => openInboxPage(taskId, "stats") },
  context: { tab: "context", open: (taskId) => openInboxPage(taskId, "context") },
};

function opensOf(key: InboxSectionKey): CardTab | undefined {
  const group = groupOfCard(key);
  return group === undefined ? OPENS[key] : { tab: "app-group", group, open: (taskId) => openInboxGroup(taskId, group) };
}

type SectionProps = {
  taskId: string;
  card: Pick<Widget, "key" | "icon" | "gist">;
  label: string;
  count?: ReactNode;
  /** How many of its checks fail, said after the count on a computer. */
  ng?: number;
  /** Said in place of the count while the card stands folded on a computer. */
  brief?: ReactNode;
  /** It holds a record the reader has yet to see, which it says while folded, and unfolded too when none of its lines is that record. */
  fresh?: boolean;
  unlisted?: boolean;
  action?: ReactNode;
  /** Without any, the card is its heading. */
  children?: ReactNode;
};

/**
 * On a computer a card's heading is one press from edge to edge, and the mark at its end says what it does: it folds the
 * card to that line and back, for every task (overview-layout.ts). The tab that has all of it opens from a mark of its
 * own beside it; a card that is only its heading has nothing to fold, so there the whole line opens the tab.
 */
function DeskCard({ taskId, card, label, count, ng, brief, fresh, unlisted, action, children }: SectionProps) {
  const { t } = useTranslation("ui");
  const id = useId();
  const kept = useCardFolded(card.key);
  const folded = !children || kept;
  const opens = opensOf(card.key);
  const active = useOverviewTab(taskId, (ref) => ref.kind === opens?.tab && (ref.kind !== "app-group" || ref.group === opens.group));
  const openTab = opens && (() => opens.open(taskId));
  const counted = brief && folded ? undefined : count;
  const tabMark = children && openTab;
  const openLabel = t("deliverable.openInTab", { ns: "reader" });
  const line = (
    <>
      <span className="col-start-1 flex min-w-0 items-center gap-2">
        <Icon name={card.icon} data-widget-caption-icon />
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {/* Where the figures do not fit after the name (a long word, a narrow column), they stand under it whole. Beside
              a brief the name keeps its own width, so the line stands still while the brief's room opens and closes. */}
          <span className={cn("flex flex-wrap items-center gap-x-2", brief ? "max-w-full flex-none" : "min-w-0")}>
            <span className="min-w-0 max-w-full truncate text-sm font-semibold text-ink">{label}</span>
            {(counted !== undefined || !!ng) && (
              <span className="flex min-w-0 items-center gap-x-2 tabular-nums">
                {counted !== undefined && <span data-widget-caption-count className="min-w-0 truncate">{counted}</span>}
                {!!ng && <span data-widget-ng className="flex-none">{t("inbox.right.ng", { n: ng })}</span>}
              </span>
            )}
          </span>
          {(brief || fresh) && (
            <span data-widget-brief data-shown={folded || unlisted || undefined} aria-hidden={!folded && !unlisted} className={brief ? undefined : "flex-none"}>
              <span className="flex min-w-0 items-center">
                {brief}
                {fresh && <NewDot aria-hidden="true" />}
              </span>
            </span>
          )}
        </span>
      </span>
      <span className="col-start-3 flex">
        {children ? <DisclosureChevron open={!folded} /> : openTab && <Icon name="right" className="size-3 flex-none text-soft" />}
      </span>
    </>
  );
  const fold = () => overviewLayout.set(foldCard(overviewLayout.get(), card.key));
  const press = children ? fold : openTab;
  return (
    <section data-inbox-widget={card.key} data-fold-surface="" aria-label={label} tabIndex={-1} className="flex flex-col">
      <div data-widget-caption className="grid flex-none items-center">
        {press ? (
          <button type="button" data-widget-heading {...(children ? { "aria-expanded": !folded, "aria-controls": id } : { "data-widget-open": card.key })}
            data-active={active && !children || undefined} onClick={press} className="focus-inset grid cursor-pointer grid-cols-subgrid items-center text-start">
            {line}
          </button>
        ) : <span data-widget-heading className="grid grid-cols-subgrid items-center">{line}</span>}
        {(action || tabMark) && (
          <span data-widget-caption-action className="flex flex-none items-center">
            {action}
            {tabMark && (
              <Button type="button" variant="quiet" size="icon" data-widget-open={card.key} data-active={active || undefined} className="data-active:bg-tint"
                aria-label={`${label} ${openLabel}`} onClick={openTab} {...inboxTip(openLabel)}>
                <Icon name="externalLink" className="size-3.5" />
              </Button>
            )}
          </span>
        )}
      </div>
      {children && (
        <DisclosureBody id={id} open={!folded}>
          <div data-widget-body className="flex flex-col">{children}</div>
        </DisclosureBody>
      )}
    </section>
  );
}

/**
 * On a phone a card with a gist stands folded to it: pressed anywhere it unfolds in place to what it lists, and its
 * heading folds it back.
 */
function PhoneSection({ card, label, count, action, children }: Pick<SectionProps, "card" | "label" | "count" | "action" | "children">) {
  const [open, setOpen] = useState(false);
  const { gist } = card;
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
      <DisclosureBody open={open}>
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
      {/* As on a computer's cards, figures that do not fit after the name stand under it whole. */}
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
        <span className="min-w-0 max-w-full flex-auto truncate text-sm font-semibold text-ink">{label}</span>
        {figure}
        {count !== undefined && <span data-widget-caption-count className="max-w-full flex-none tabular-nums">{count}</span>}
      </span>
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
    <span data-widget-gist-figure aria-hidden={hidden || undefined} className="flex flex-none items-center gap-2 tabular-nums">
      {marks && (
        <span aria-hidden="true" className="flex items-center gap-0.5">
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

/** What a line says of a record: its mark, its name, and what ends the line. */
function useRecordLine(item: Item, quiet: boolean, timeText: (iso: string, locale: string) => string) {
  const { t, i18n } = useTranslation("ui");
  const { t: ta } = useTranslation("automations");
  const { t: tc } = useTranslation("changes");
  const projectNames = useProjectNames();
  // A record that asks for attention carries the failed verdict's mark; a task says it by its own look.
  const marked = (calm: ReactNode) => (quiet ? calm : <VerdictSquare kind="ng" size="sm" />);
  const icon = (name: IconName, tone = "text-muted") => <Icon name={name} className={tone} />;
  const time = (at: string) => <span data-widget-meta className="flex-none tabular-nums">{timeText(at, i18n.language)}</span>;
  let mark: ReactNode;
  let name: ReactNode;
  let end: ReactNode = null;
  switch (item.kind) {
    case "check":
      mark = marked(icon(CHECK_MARK[item.item.status], CHECK_TONE[item.item.status]));
      name = item.item.text;
      break;
    case "deliverable": {
      const ng = needsAttention(item) ? item.item.verdict_summary?.ng : 0;
      mark = marked(icon(item.item.primary_path ? iconForFile(item.item.primary_path) : "file"));
      name = item.item.name;
      end = (
        <>
          {!!ng && <span data-widget-ng className="flex-none tabular-nums">{t("inbox.right.ng", { n: ng })}</span>}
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
    case "change":
      mark = icon("changes");
      name = historyEntryTitle(item.entry, tc, projectNames);
      end = time(new Date(item.entry.at).toISOString());
      break;
    case "changes-git":
      mark = icon("code");
      name = t("inbox.widgets.changes.git", { count: item.count });
      break;
    case "task":
    case "relative":
      mark = <TaskIcon task={item.task} />;
      name = <><GistTaskWord task={item.task} /><TaskId id={item.task.id} data-widget-meta /> {item.task.title}</>;
      end = item.kind === "task" ? <span data-widget-meta className="flex-none">{t(`inbox.widgets.role.${item.role}`)}</span> : null;
      break;
  }
  return { mark, name, end };
}

/** One record a folded card names: its mark under the heading's icon, its name on one line, and what ends the line. */
function GistLine({ item, quiet }: Line) {
  const { mark, name, end } = useRecordLine(item, quiet, formatLogTime);
  return (
    <div data-widget-gist-line data-quiet={quiet || undefined} className="flex min-w-0 items-center gap-2">
      <span className="lead">{mark}</span>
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
      <div className="flex items-baseline gap-1">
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

const DeliverableEntityRow = memo(function DeliverableEntityRow({
  taskId,
  item,
  version,
  fresh,
}: {
  taskId: string;
  item: DeliverableSummary;
  /** The version a turn left; without it the row shows the latest. */
  version?: TurnVersion;
  fresh: boolean;
}) {
  const { t, i18n } = useTranslation("reader");
  const number = version?.number ?? item.latest;
  const past = number !== null && number !== item.latest;
  const active = useOverviewTab(taskId, (ref) => ref.kind === "deliverable" && ref.deliverableId === item.id
    && (ref.version ?? item.latest) === number);
  const thumbnail = version ? version.thumbnail : item.thumbnail;
  const hasThumb = number !== null && !!thumbnail;
  const badge = deliverableTypeBadge(item.primary_path);
  const ng = (version ? version.ng : item.verdict_summary?.ng) ?? 0;
  const change = version ? version.change : item.change;
  // Under a turn the turn's head says when.
  const at = version ? null : item.updated_at;

  return (
    <li>
      <button
        type="button"
        data-inbox-scan-row="card"
        data-deliverable-row={item.id}
        data-deliverable-version={number ?? undefined}
        data-active={active || undefined}
        aria-current={active ? "true" : undefined}
        onClick={() => openInboxDeliverable(taskId, item.id, past ? { version: number! } : undefined)}
        className="flex min-w-0 cursor-pointer items-center gap-2 text-left"
      >
        <span className={ROW_THUMB}>
          {hasThumb ? (
            <img
              alt=""
              loading="lazy"
              className="size-full object-cover"
              src={deliverablePartPath(item.id, version?.thumbnail_version ?? number!, thumbnail!)}
            />
          ) : (
            <span className="font-mono">{badge}</span>
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-1">
            <span
              data-widget-row-title
              className={cn(
                "min-w-0 flex-1 truncate text-ink",
                item.dropped_at && "line-through opacity-60",
                !active && fresh && "font-medium",
              )}
            >
              {item.name}
            </span>
            {at && (
              <time
                dateTime={at}
                data-widget-meta
                className="flex-none tabular-nums"
              >
                {formatLogTime(at, i18n.language)}
              </time>
            )}
          </span>
          <span data-widget-meta className="flex min-w-0 items-center gap-1 tabular-nums">
            {number !== null && <span className="flex-none">{t("deliverable.version", { n: number })}</span>}
            {ng > 0 && (
              <span className="inline-flex flex-none items-center gap-0.5 font-medium text-(--sent-back)">
                <VerdictSquare kind="ng" />
                <span>NG {ng}</span>
              </span>
            )}
            {change && (
              <span className="min-w-0 flex-1 truncate text-soft" title={change}>
                · {change}
              </span>
            )}
          </span>
        </span>
      </button>
    </li>
  );
});

function CheckRow({
  item,
  verdictVersions,
  deliverableNames,
  active,
  fresh,
  onOpen,
}: {
  item: CheckItem;
  verdictVersions?: Record<string, ChecklistVerdictVersionRef[]>;
  deliverableNames: ReadonlyMap<string, string>;
  active: boolean;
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
        aria-current={active ? "true" : undefined}
        onClick={onOpen}
        className="flex min-w-0 cursor-pointer items-start gap-2 text-left"
      >
        {item.status === "ok" || item.status === "ng" ? (
          <span className={FIRST_LINE_MARK}><VerdictSquare kind={item.status} /></span>
        ) : (
          <span className={FIRST_LINE_MARK}><Icon name={CHECK_MARK[item.status]} className={CHECK_TONE[item.status]} /></span>
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-start gap-1">
            <span data-widget-row-title className={cn("min-w-0 flex-1 line-clamp-2 wrap-anywhere text-ink", !active && fresh && "font-medium")}>{item.text}</span>
          </span>
          {(trail || subjectLabel || fresh) && (
            <span data-widget-meta className="flex min-w-0 items-center gap-1 tabular-nums">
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
function Grouped({ items, row }: { items: Item[]; row: (item: Item) => ReactNode }) {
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
            <span data-widget-group className="truncate pt-2 pb-1 font-medium">
              {path}
            </span>
          )}
          <ul className="m-0 flex list-none flex-col p-0">{list.map(row)}</ul>
        </li>
      ))}
    </>
  );
}

function useAutomationShown(taskId: string, automationId: string, runNumber?: number) {
  return useOverviewTab(taskId, (ref) => ref.kind === "automation" && ref.automationId === automationId && ref.runNumber === runNumber);
}

function MadeRow({ taskId, name, automationId, runNumber, onOpen }: {
  taskId: string; name: string; automationId: string; runNumber?: number; onOpen: () => void;
}) {
  const { t: ta } = useTranslation("automations");
  const active = useAutomationShown(taskId, automationId, runNumber);
  return (
    <li>
      <button type="button" data-inbox-scan-row data-active={active || undefined} aria-current={active ? "true" : undefined} onClick={onOpen}
        className="flex min-w-0 cursor-pointer items-center gap-2 text-left">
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
        className="flex min-w-0 cursor-pointer items-center gap-2 text-left"
      >
        <span data-widget-row-title className={cn("min-w-0 flex-1 truncate text-ink", !active && fresh && "font-medium")}>{name}</span>
        {fresh && <FreshMark />}
        <span data-widget-meta data-widget-ng={failed || undefined} className="flex-none">
          {outcomeWord(ta, run)}
        </span>
        <span data-widget-meta className="flex-none tabular-nums">{formatLogTime(run.at, i18n.language)}</span>
      </button>
    </li>
  );
}

/** One settings change: what was changed by its name, then how and when. Pressed, it opens the task's change history. */
function ChangeRow({ entry, fresh, onOpen }: { entry: HistoryEntry; fresh: boolean; onOpen: () => void }) {
  const { t, i18n } = useTranslation("changes");
  const projectNames = useProjectNames();
  return (
    <li>
      <button type="button" data-inbox-scan-row onClick={onOpen} className="flex min-w-0 cursor-pointer items-center gap-2 text-left">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span data-widget-row-title className={cn("min-w-0 truncate text-ink", fresh && "font-medium")}>
            {historyEntryTitle(entry, t, projectNames)}
          </span>
          <span data-widget-meta className="truncate tabular-nums">
            {historyEntrySummary(entry, t)} · {formatLogTime(new Date(entry.at).toISOString(), i18n.language)}
          </span>
        </span>
        {fresh && <FreshMark />}
        <Icon name="right" className="size-3 flex-none text-muted" />
      </button>
    </li>
  );
}

/** The commits and pull requests of the task, counted on one line. */
function ChangeGitRow({ count, fresh, onOpen }: { count: number; fresh: boolean; onOpen: () => void }) {
  const { t } = useTranslation("ui");
  return (
    <li>
      <button type="button" data-inbox-scan-row onClick={onOpen} className="flex min-w-0 cursor-pointer items-center gap-2 text-left">
        <span data-widget-row-title className={cn("min-w-0 flex-1 truncate text-ink", fresh && "font-medium")}>
          {t("inbox.widgets.changes.git", { count })}
        </span>
        {fresh && <FreshMark />}
        <Icon name="right" className="size-3 flex-none text-muted" />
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
        className="relative flex min-w-0 cursor-pointer items-center gap-1"
      >
        <TaskLine task={task} end={<span data-widget-meta className="flex-none">{t(`inbox.widgets.role.${role}`)}</span>} />
      </div>
    </li>
  );
}

/**
 * Work time and tokens at a glance, and on a computer the models they went to. A phone, and a folded card, say the
 * figures on the heading's line; the page the card opens has them in full.
 */
export const StatsCard = memo(function StatsCard({
  taskId,
  phone,
}: {
  taskId: string;
  phone?: boolean;
}) {
  const { t: tu } = useTranslation("ui");
  const { t } = useTurnWords();
  const { query, hasChildren: marksHasChildren } = useTaskRunStats(taskId, "self");
  const index = useTaskIndexFor(taskId);
  const hasChildren = marksHasChildren ?? ((index.childCounts?.[taskId]?.below ?? 0) > 0 || childrenOf(taskId, index).length > 0);
  if (query.isPending) return <RegionSkeleton shape="rows" />;
  // Figures that could not be read are unknown, not none.
  const stats = query.data?.stats;
  const noRecord = tu("inbox.widgets.noRecord");
  const worked = stats && <LiveWorkTime ms={stats.ms} runningSince={stats.runningSince} />;
  // Null where witnessed runs left no token record (still running or unknown).
  const tokens = stats && (stats.tokens !== null ? tokenText(totalTokenCounters(stats.tokens)) : stats.runs > 0 ? null : tokenText(0));
  const label = tu("inbox.widgets.card.stats");
  const inLine = stats ? <>{worked} · {tokens ?? noRecord}</> : noRecord;
  if (phone) {
    const live = stats?.runningSince.length ?? 0;
    const runs = stats && (live > 0
      ? t("turns.stats.runsTimesLive", { count: stats.runs, live })
      : t("turns.stats.runsTimes", { count: stats.runs }));
    return (
      <button
        type="button"
        data-inbox-widget="stats"
        data-widget-open="stats"
        onClick={() => openInboxPage(taskId, "stats")}
        className="flex w-full flex-none cursor-pointer flex-col text-left"
      >
        <Caption icon="activity" label={label} count={inLine} end={<Icon name="right" data-widget-caption-icon />} />
        {runs && (
          <span data-widget-meta className="pt-1 tabular-nums">
            {hasChildren ? t("turns.stats.runsWithScope", { runs, scope: t("turns.stats.self") }) : runs}
          </span>
        )}
      </button>
    );
  }
  const figure = (name: string, value: ReactNode) => (
    <div className="flex items-baseline gap-2">
      <dt data-widget-meta>{name}</dt>
      <dd className="m-0 text-base font-semibold tabular-nums">{value ?? <span data-widget-meta className="font-normal">{noRecord}</span>}</dd>
    </div>
  );
  return (
    <DeskCard taskId={taskId} card={STATS} label={label} count={hasChildren ? t("turns.stats.self") : undefined}
      brief={<span data-widget-caption-count className="min-w-0 truncate tabular-nums">{inLine}</span>}>
      <dl className="m-0 flex flex-wrap items-baseline gap-x-4">
        {figure(t("turns.columns.time"), worked)}
        {figure(t("turns.columns.tokens"), tokens)}
      </dl>
      {stats && <ModelShares models={stats.models} />}
    </DeskCard>
  );
});

const STATS = { key: "stats", icon: CARD_ICON.stats } as const;
