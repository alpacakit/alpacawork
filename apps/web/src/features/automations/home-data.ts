import type { TFunction } from "i18next";
import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { automationInputResultSchema } from "@alpacawork/contract/automation";
import { api } from "@/data/resources";
import { useWorkspaceInfo } from "@/data/queries";
import { useWorkspaceSelector } from "@/data/workspace-store";
import type { Task } from "@/data/types";
import { useViewStore } from "@/state/view-store";
import { inProject, triggerCategory } from "@/domain/automations";
import { automationAttention } from "./attention";
import { automationRuntimeModule } from "./runtime-lazy";
import type { Automation, AutomationList, ListedAutomation, Run } from "./shape";

/**
 * The tasks automations made (of one automation, or of all), as the workspace's index has them now: each with its state,
 * in one string. It moves when one of them changes state, appears, or leaves the index as it finishes, so a read keyed
 * by it is read again then, as the list of tasks itself is.
 */
export const madeTasksKey = (tasks: readonly Pick<Task, "id" | "state" | "madeBy">[], automation: string | null): string =>
  tasks.flatMap(task => task.madeBy && (automation === null || task.madeBy.automationId === automation) ? [`${task.id}:${task.state}`] : []).join(" ");

export function useMadeTasks(automation: string | null): string {
  return useWorkspaceSelector(data => madeTasksKey(data.tasks, automation));
}

/** Subscribes to the already-loaded automation list without triggering a fetch from isolated components like Reader. */
export function useCachedAutomationList() {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  return useQuery<AutomationList>({
    queryKey: ["automations", root, version],
    enabled: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const runtime = automationRuntimeModule.load();
      const answer = await api.request(commandRoute("automation/list"), runtime.then(mod => mod.automationProgramListResultSchema), signal);
      return (await runtime).toList(answer);
    },
  });
}

/** Live automation runs that were triggered by events on `taskId`, newest first (skipped unless task-event automations exist). */
export function useTaskAutomationRuns(taskId: string | null) {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  const automations = useCachedAutomationList().data?.automations;
  const hasTaskAutomations = !!automations?.some(item => triggerCategory((item.live ?? item.latest).when.event) === "task");
  return useQuery<Run[]>({
    queryKey: ["automation-task-runs", root, taskId, version],
    enabled: !!root && !!taskId && hasTaskAutomations,
    staleTime: Infinity,
    placeholderData: (previous, query) => query?.queryKey[2] === taskId ? previous : undefined,
    queryFn: async ({ signal }) => {
      const runtime = automationRuntimeModule.load();
      const answer = await api.request(`${commandRoute("automation/run/list")}?task=${encodeURIComponent(taskId!)}&limit=10`,
        runtime.then(mod => mod.automationProgramRunsViewSchema), signal);
      const { toRunSummary } = await runtime;
      return answer.runs.map(run => toRunSummary(run.automationId, run));
    },
  });
}

/**
 * One directory serves the table, the home's waiting rows and the face's dot.
 */
export function useAutomationList() {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  const client = useQueryClient();
  return useQuery<AutomationList>({ queryKey: ["automations", root, version], enabled: !!root, staleTime: Infinity,
    placeholderData: (previous, query) => query?.queryKey[1] === root ? previous : undefined,
    queryFn: async ({ signal }) => {
      const snapshotKey = ["automations-snapshot", root];
      const snapshot = client.getQueryData<{ version: string; list: AutomationList }>(snapshotKey);
      const cursor = snapshot?.version !== version ? snapshot?.list.cursor : undefined;
      const params = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const runtime = automationRuntimeModule.load();
      const answer = await api.request(commandRoute("automation/list") + params, runtime.then(mod => mod.automationProgramListResultSchema), signal);
      const list = (await runtime).toList(answer, cursor ? snapshot?.list : undefined);
      if (!signal.aborted) client.setQueryData(snapshotKey, { version, list });
      return list;
    } });
}

/** The automations of the project in view (every project's when none is chosen). */
export function useAutomationsInView(): { automations: ListedAutomation[] | undefined; list: AutomationList | undefined; failed: unknown; retry: () => unknown } {
  const list = useAutomationList();
  const project = useViewStore(state => state.project);
  const projects = useWorkspaceInfo(info => info.projects);
  const automations = useMemo(() => list.data?.automations.filter(automation => inProject(automation.project, project, projects)), [list.data, project, projects]);
  return { automations, list: list.data,
    failed: list.error, retry: list.refetch };
}

/**
 * The automations in view that ask for a look (a run failed, it went off by itself, a new version waits to be turned
 * on), each with what asks and since when: the newest of its reasons.
 */
export function useAutomationsAttention() {
  const { automations } = useAutomationsInView();
  return (automations ?? []).flatMap(automation => {
    const attention = automationAttention(automation);
    return attention ? [{ automation, attention }] : [];
  });
}

/** One automation by its ID, deleted ones too (a task made by one names it after it is gone). */
export function useAutomation(id: string | null) {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  const made = useMadeTasks(id);
  return useQuery<Automation>({ queryKey: ["automation", root, id, version, made], enabled: !!root && id !== null, staleTime: Infinity,
    placeholderData: (previous, query) => query?.queryKey[2] === id ? previous : undefined, retry: false,
    queryFn: async ({ signal }) => {
      const runtime = automationRuntimeModule.load();
      const answer = await api.request(`${commandRoute("automation/get")}?automation=${encodeURIComponent(id!)}`, runtime.then(mod => mod.automationProgramViewResultSchema), signal);
      return (await runtime).toAutomation(answer.automation);
    } });
}

/**
 * What a signal handed to a task a run made: read only when the person opens it. It is the
 * sender's material, never part of the instruction (the task's AI reads it by a command the same way).
 */
export function outcomeWord(t: TFunction<"automations">, run: Pick<Run, "state">): string {
  switch (run.state) {
    case "done": return t("ui:state.done");
    case "stopped": return t("ui:state.stopped");
    default: return (t as unknown as (key: string) => string)(`runs.state.${run.state}`);
  }
}

export function useRunInput(task: string | null) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ["automation-input", root, task], enabled: !!root && !!task, staleTime: Infinity,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/input")}?task=${encodeURIComponent(task!)}`, automationInputResultSchema, signal)
      .then(answer => answer.data) });
}
