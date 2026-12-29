import type { TFunction } from "i18next";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { commandRoute } from "@alpacawork/contract/command-path";
import { automationInputResultSchema, automationPassListResultSchema, automationPassAsWrittenResultSchema, type AutomationPassMark } from "@alpacawork/contract/automation";
import { workspaceWriteBasis } from "@/data/connection";
import { api } from "@/data/resources";
import { useHistoryVersion, useProjects, useWorkspaceInfo } from "@/data/queries";
import { useFrameSelector, useWorkspaceSelector } from "@/data/workspace-store";
import type { Task } from "@/data/types";
import { useClockValue } from "@/state/clock";
import { useViewStore } from "@/state/view-store";
import { formatNoticeTime } from "@/domain/time";
import { inProject } from "@/domain/automations";
import { automationAttention } from "./attention";
import { automationRuntimeModule } from "./runtime-lazy";
import type { Automation, AutomationList, ListedAutomation, Run } from "./shape";

type AutomationRuntime = Awaited<ReturnType<typeof automationRuntimeModule.load>>;

/** One path for automation reads that decode and map their answers through the deferred runtime chunk. */
async function fetchAutomation<Raw, Out>(
  path: string,
  schemaOf: (runtime: AutomationRuntime) => z.ZodType<Raw>,
  map: (answer: Raw, runtime: AutomationRuntime) => Out,
  signal: AbortSignal,
): Promise<Out> {
  const runtime = automationRuntimeModule.load();
  const answer = await api.request(path, runtime.then(schemaOf), signal);
  return map(answer, await runtime);
}

/**
 * Where the words of a task stand on their way through the automations: said under the record each belongs to. `from`:
 * the start of the History that is held, null where it is held to its beginning, and undefined while it is not known.
 */
export function useTaskPasses(task: string, from: string | null | undefined) {
  const root = useWorkspaceInfo(info => info.root), any = useWorkspaceInfo(info => info.automationPasses);
  const version = useHistoryVersion(task);
  return useQuery<AutomationPassMark[]>({ queryKey: ["automation-passes", root, task, from, version], enabled: !!root && any && from !== undefined, staleTime: Infinity,
    placeholderData: (previous, query) => query?.queryKey[2] === task ? previous : undefined,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/pass/list")}?${new URLSearchParams({ task, ...(from && { from }) })}`, automationPassListResultSchema, signal)
      .then(answer => answer.passes) }).data;
}

/** One value as it was written and as it arrived. Read on a press: neither changes once it has arrived. */
export function usePassView(pass: string) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ["automation-pass", root, pass], enabled: !!root, staleTime: Infinity,
    queryFn: ({ signal }) => fetchAutomation(`${commandRoute("automation/pass/get")}?pass=${pass}`, mod => mod.automationPassViewSchema, view => view, signal) });
}

/** Stops waiting for the automations: the words go on as they were written. */
export function usePassAsWritten() {
  return useMutation({ mutationFn: (pass: string) =>
    api.request(commandRoute("automation/pass/as-written"), automationPassAsWrittenResultSchema, undefined, { pass }, crypto.randomUUID(), workspaceWriteBasis()) });
}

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

const automationListKey = (root: string, version: string) => ["automations", root, version] as const;

/** Subscribes to the already-loaded automation list without triggering a fetch from isolated components like Reader. */
export function useCachedAutomationList() {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  return useQuery<AutomationList>({
    queryKey: automationListKey(root, version),
    enabled: false,
    staleTime: Infinity,
    queryFn: ({ signal }) => fetchAutomation(
      commandRoute("automation/list"),
      mod => mod.automationProgramListResultSchema,
      (answer, mod) => mod.toList(answer),
      signal,
    ),
  });
}

/**
 * One directory serves the table, the home's waiting rows and the face's dot.
 */
export function useAutomationList() {
  const root = useFrameSelector(data => data?.info.root ?? ""), version = useFrameSelector(data => data?.info.automationsVersion ?? "");
  const client = useQueryClient();
  return useQuery<AutomationList>({ queryKey: ["automations", root, version], enabled: !!root, staleTime: Infinity,
    placeholderData: (previous, query) => query?.queryKey[1] === root ? previous : undefined,
    queryFn: async ({ signal }) => {
      const snapshotKey = ["automations-snapshot", root];
      const snapshot = client.getQueryData<{ version: string; list: AutomationList }>(snapshotKey);
      const cursor = snapshot?.version !== version ? snapshot?.list.cursor : undefined;
      const params = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const list = await fetchAutomation(
        commandRoute("automation/list") + params,
        mod => mod.automationProgramListResultSchema,
        (answer, mod) => mod.toList(answer, cursor ? snapshot?.list : undefined),
        signal,
      );
      if (!signal.aborted) client.setQueryData(snapshotKey, { version, list });
      return list;
    } });
}

/** The automations of the project in view (every project's when none is chosen). */
export function useAutomationsInView(): { automations: ListedAutomation[] | undefined; list: AutomationList | undefined; failed: unknown; retry: () => unknown } {
  const list = useAutomationList();
  const project = useViewStore(state => state.project);
  const projects = useProjects();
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

/** The workspace's daily AI limit while it holds up the automations in view: it is over by itself once its day turns. */
export function useAiLimit(): NonNullable<AutomationList["aiLimit"]> | null {
  const { automations, list } = useAutomationsInView();
  const limit = automations?.length ? list?.aiLimit ?? null : null;
  const holds = useClockValue(now => limit !== null && now < Date.parse(limit.until));
  return holds ? limit : null;
}

/** When the limit is over, shortly, as the clock beside the screen says it. */
export function useLimitUntil(limit: ReturnType<typeof useAiLimit>): string {
  const { i18n } = useTranslation();
  return useClockValue(now => limit ? formatNoticeTime(limit.until, i18n.language, new Date(now)) : "");
}

/** One automation by its ID, deleted ones too (a task made by one names it after it is gone). */
export function useAutomation(id: string | null) {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  const made = useMadeTasks(id);
  return useQuery<Automation>({ queryKey: ["automation", root, id, version, made], enabled: !!root && id !== null, staleTime: Infinity,
    placeholderData: (previous, query) => query?.queryKey[2] === id ? previous : undefined, retry: false,
    queryFn: ({ signal }) => fetchAutomation(
      `${commandRoute("automation/get")}?automation=${encodeURIComponent(id!)}`,
      mod => mod.automationProgramViewResultSchema,
      (answer, mod) => mod.toAutomation(answer.automation),
      signal,
    ) });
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

export function useRunInput(task: string | null, request?: string | null) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ["automation-input", root, task, request ?? null], enabled: !!root && !!task, staleTime: Infinity,
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({ task: task! });
      if (request) query.set("request", request);
      return api.request(`${commandRoute("automation/input")}?${query.toString()}`, automationInputResultSchema, signal)
        .then(answer => answer.data);
    } });
}
