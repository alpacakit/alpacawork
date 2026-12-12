import { useMemo } from "react";
import type { LiveRunDTO, TaskRowDTO } from "@alpacawork/contract/control";
import { useWorkspaceSelector } from "@/data/workspace-store";
import { liveRuns } from "@/domain/working";
type Running = { run: LiveRunDTO; task: TaskRowDTO | undefined };

/** Every working agent run, newest started first: one square each. */
export function useRunning(): Running[] {
  const people = useWorkspaceSelector((data) => data.people);
  return useMemo(() => {
    return liveRuns(people.runs.values()).map(run => ({ run, task: people.tasks.get(run.taskId) }));
  }, [people]);
}
