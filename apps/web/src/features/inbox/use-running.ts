import { useMemo } from "react";
import type { LiveRunDTO, TaskRowDTO } from "@alpacawork/contract/control";
import { useWorkspaceSelector } from "@/data/workspace-store";
import type { Task } from "@/data/types";
import { liveRuns } from "@/domain/working";
import { pathTo, type TaskIndex } from "@/domain/tasks";
type Running = { run: LiveRunDTO; task: TaskRowDTO | undefined };

/**
 * The working agent runs on the given rows and under them, newest started first: one square each. A run elsewhere in
 * the workspace (another project's, or a task the list does not show) is not the list's work and has no square.
 */
export function useRunning(tops: readonly Task[], index: TaskIndex): Running[] {
  const people = useWorkspaceSelector((data) => data.people);
  return useMemo(() => {
    const shown = new Set(tops.map(task => task.id));
    return liveRuns(people.runs.values())
      .filter(run => pathTo(run.taskId, index).some(task => shown.has(task.id)))
      .map(run => ({ run, task: people.tasks.get(run.taskId) }));
  }, [people, tops, index]);
}
