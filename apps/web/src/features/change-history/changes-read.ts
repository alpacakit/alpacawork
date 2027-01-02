import { useMemo } from "react";
import { useBesideScope } from "@/features/inbox/use-beside-scope";
import { useViewStore } from "@/state/view-store";
import { NARROWING, useChangeHistoryList, useReadToEnd, useTaskChangeVersion, WHOSE } from "./data";
import { foldsRuns, groupEntriesByDay, listedForTask, listedLines } from "./grouping";
import { isOneDay, type ChangeHistoryPlace } from "./place";
import type { ChangesContent } from "./tab-places";

/**
 * The task a list beside it follows. `taskTree`: shows only what the task and the tasks below it changed; `taskProject`:
 * only the project's. `version` moves when the task may have changed something new.
 */
export type TaskOfChanges = { taskTree?: string; taskProject?: string; version: string | undefined };

export function useTaskOfChanges(task: string, content: ChangesContent): TaskOfChanges {
  const { taskTree, project: taskProject } = useBesideScope(task, content);
  return { taskTree, taskProject, version: useTaskChangeVersion(task) };
}

/** Beside one task the last list stays too while another scope's is read. */
const BESIDE_TASK = [...NARROWING, ...WHOSE];

/**
 * The changes at `place` by day, newest first: the same read for the list and for a change opened from it, which takes
 * its neighbours from there. `opened`: that change; at the end of what is read, the next one is still to come.
 */
export function useChangesRead(place: ChangeHistoryPlace, task: TaskOfChanges | undefined, opened?: number) {
  const inView = useViewStore((state) => state.project);
  const listQuery = useChangeHistoryList({
    // One item's changes are its own, whichever project is in view.
    project: task || place.target ? null : inView,
    taskProject: task?.taskProject,
    taskTree: task?.taskTree,
    group: place.group,
    kind: place.kind,
    target: place.target,
    q: place.q,
    day: place.day,
  }, task?.taskTree && task.version, task ? BESIDE_TASK : NARROWING);
  // The list is drawn by the filters it answers, so that a choice changes it once: when its answer is here.
  const { entries, asked } = listQuery, { taskTree, group } = asked;
  const inGroup = group !== undefined;
  const dayGroups = useMemo(() => groupEntriesByDay(listedForTask(entries, taskTree), Date.now(), inGroup), [entries, taskTree, inGroup]);
  const isFiltered = Boolean(asked.q || asked.kind || asked.target || asked.day);
  /** What a filter or a scope leaves: every line of it is shown, the small changes and the user's own too. */
  const narrowed = isFiltered || !!taskTree || !!asked.taskProject;
  const fold = foldsRuns(narrowed, group);
  const lines = useMemo(() => listedLines(dayGroups, fold), [dayGroups, fold]);
  // Today and the one day a filter asks for are read to their end, as a line stands for all its task did that day.
  const last = dayGroups.at(-1);
  useReadToEnd(listQuery, last !== undefined && (last.isToday || isOneDay(asked.day) || opened !== undefined && !!lines.at(-1)?.line.seqs.has(opened)));
  return { listQuery, dayGroups, isFiltered, narrowed, fold, lines };
}
