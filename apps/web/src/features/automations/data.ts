import { automationAttention } from "./attention";
import { commandRoute } from "@alpacawork/contract/command-path";
import { automationHookResultSchema, automationInputResultSchema } from "@alpacawork/contract/automation";
import { automationCalendarSchema, automationEventKindSchema, automationEvents, automationMessages, automationEventSchema, automationVersionsResultSchema, automationWrittenEvent, type ProgramAutomationEvent, automationProgramListResultSchema, automationProgramPreviewResultSchema, automationProgramRunReceiptSchema, automationProgramRunViewSchema,
  automationProgramRunsViewSchema, automationProgramViewResultSchema } from "@alpacawork/contract/automation-program";
import { z } from "zod";
import { useEffect, useMemo } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNow } from "@/state/clock";
import { api } from "@/data/resources";
import { ApiError } from "@/data/client";
import { workspaceWriteBasis } from "@/data/connection";
import { useWorkspaceInfo } from "@/data/queries";
import { useWorkspaceSelector } from "@/data/workspace-store";
import type { Task, TaskState } from "@/data/types";
import { useViewStore } from "@/state/view-store";
import { inProject, triggerCategory } from "@/domain/automations";
import { toAutomation, toList, toPreviewResult, toRun, toRunDetail } from "./adapt";
import type { Automation, AutomationList, Preview, PreviewResult, Run } from "./shape";

/**
 * The automations as the server keeps them. Every read is keyed by the index's automations version, which moves with
 * any write of an automation or a run (whoever made it: this screen, the coordinator, the server running one), so a
 * moved version is a new read and the screen shows the latest without asking for it; the last answer stays on screen
 * while the next is read. A run names its tasks' states too, which move with the tasks, not the run: the reads that hold
 * runs are keyed by the made tasks' states as well (`useMadeTasks`).
 */
const RUNS_SHOWN = 50;

/**
 * The tasks automations made (of one automation, or of all), as the workspace's index has them now: each with its state,
 * in one string. It moves when one of them changes state, appears, or leaves the index as it finishes, so a read keyed
 * by it is read again then, as the list of tasks itself is.
 */
export const madeTasksKey = (tasks: readonly Pick<Task, "id" | "state" | "madeBy">[], automation: string | null): string =>
  tasks.flatMap(task => task.madeBy && (automation === null || task.madeBy.automationId === automation) ? [`${task.id}:${task.state}`] : []).join(" ");
function useMadeTasks(automation: string | null): string {
  return useWorkspaceSelector(data => madeTasksKey(data.tasks, automation));
}

/** The state of a task a run made, as the workspace's index has it now, or the run's record when the index no longer lists it. */
export function useMadeTaskState(task: Run["tasks"][number]): TaskState | null {
  const listed = useWorkspaceSelector(data => data.tasks.find(each => each.id === task.id)?.state);
  return listed ?? (task.state as TaskState | null);
}

/** Live tasks in the workspace index that were created by a given automation, newest first. */
export function useMadeTasksByAutomation(automationId: string): Task[] {
  const tasks = useWorkspaceSelector(data => data.tasks);
  return useMemo(() => tasks.filter(task => task.madeBy?.automationId === automationId), [tasks, automationId]);
}

/** Subscribes to the already-loaded automation list without triggering a fetch from isolated components like Reader. */
export function useCachedAutomationList() {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  const made = useMadeTasks(null);
  return useQuery<AutomationList>({
    queryKey: ["automations", root, version, made],
    enabled: false,
    staleTime: Infinity,
    queryFn: ({ signal }) => api.request(commandRoute("automation/list"), automationProgramListResultSchema, signal).then(toList),
  });
}

/** Live automation runs that were triggered by events on `taskId`, newest first (skipped unless task-event automations exist). */
export function useTaskAutomationRuns(taskId: string | null) {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  const automations = useCachedAutomationList().data?.automations;
  const hasTaskAutomations = !!automations?.some(item => triggerCategory((item.live ?? item.latest).facts.when.event) === "task");
  return useQuery<Run[]>({
    queryKey: ["automation-task-runs", root, taskId, version],
    enabled: !!root && !!taskId && hasTaskAutomations,
    staleTime: Infinity,
    placeholderData: (previous, query) => query?.queryKey[2] === taskId ? previous : undefined,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/run/list")}?task=${encodeURIComponent(taskId!)}&limit=10`,
      automationProgramRunsViewSchema, signal).then(answer => answer.runs.map(run => toRun(run.automationId, run))),
  });
}

/**
 * Every automation of every project (deleted ones left out), in the order they were made, with today's calls to an AI
 * and sends out of this PC: one read serves the table, the home's waiting rows and the face's dot.
 */
export function useAutomationList() {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  // Each one's last run names its tasks' states.
  const made = useMadeTasks(null);
  return useQuery<AutomationList>({ queryKey: ["automations", root, version, made], enabled: !!root, staleTime: Infinity, placeholderData: previous => previous,
    queryFn: ({ signal }) => api.request(commandRoute("automation/list"), automationProgramListResultSchema, signal).then(toList) });
}

/** The automations of the project in view (every project's when none is chosen). */
export function useAutomationsInView(): { automations: Automation[] | undefined; list: AutomationList | undefined; failed: unknown; retry: () => unknown } {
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
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/get")}?automation=${encodeURIComponent(id!)}`, automationProgramViewResultSchema, signal)
      .then(answer => toAutomation(answer.automation)) });
}

/** The automation shown in its window, read whole (the list holds only what the table draws). */
export function useShownAutomation(id: string | null) {
  const read = useAutomation(id);
  return { automation: read.data, read };
}

export function useAutomationCalendar(start: string | undefined, end: string | undefined) {
  const root = useWorkspaceInfo(info => info.root);
  const version = useWorkspaceInfo(info => info.automationsVersion);
  const project = useViewStore(state => state.project);
  return useQuery({
    queryKey: ["automation-calendar", root, project, version, start, end],
    enabled: !!root && !!start && !!end,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ start: start!, end: end! });
      if (project) params.set("under", project);
      return api.request(`${commandRoute("automation/calendar")}?${params}`, automationCalendarSchema, signal);
    },
  });
}

/** The latest runs of one automation, newest first. */
export function useAutomationRuns(id: string) {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  const made = useMadeTasks(id);
  return useQuery<Run[]>({ queryKey: ["automation-runs", root, id, version, made], enabled: !!root, staleTime: Infinity,
    placeholderData: (previous, query) => query?.queryKey[2] === id ? previous : undefined,
    queryFn: ({ signal }) => readRuns(id, RUNS_SHOWN, signal) });
}
const readRuns = (id: string, limit: number, signal: AbortSignal) =>
  api.request(`${commandRoute("automation/run/list")}?automation=${encodeURIComponent(id)}&limit=${limit}`, automationProgramRunsViewSchema, signal)
    .then(answer => answer.runs.map(run => toRun(id, run)));

/**
 * The latest runs of the automations in view, newest first. Across every project it is one read; with a project
 * chosen (the server reads no project apart), each automation's own latest runs are read and put together, so another
 * project's runs never crowd them out.
 */
export function useAllRuns(ids: readonly string[] | null) {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  const made = useMadeTasks(null);
  const all = useQuery<Run[]>({ queryKey: ["automation-runs", root, "all", version, made], enabled: !!root && ids === null, staleTime: Infinity, placeholderData: previous => previous,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/run/list")}?limit=${RUNS_SHOWN}`, automationProgramRunsViewSchema, signal)
      .then(answer => answer.runs.map(run => toRun(run.automationId, run))) });
  const each = useQueries({ queries: (ids ?? []).map(id => ({ queryKey: ["automation-runs", root, id, "recent", version, made], enabled: !!root, staleTime: Infinity,
    queryFn: ({ signal }: { signal: AbortSignal }) => api.request(`${commandRoute("automation/run/list")}?automation=${encodeURIComponent(id)}&limit=${RECENT_EACH}`,
      automationProgramRunsViewSchema, signal).then(answer => answer.runs.map(run => toRun(id, run))) })),
    combine: results => ({ error: results.find(result => result.error)?.error ?? null, refetch: () => results.forEach(result => void result.refetch()),
      data: results.every(result => result.data) ? results.flatMap(result => result.data!).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, RUNS_SHOWN) : undefined }) });
  return ids === null ? { data: all.data, error: all.error, refetch: all.refetch } : each;
}
const RECENT_EACH = RUNS_SHOWN;

/** One run in full (what arrived, its operations, its report, the end of its output), read when a person opens it. */
export function useRunDetail(automation: string, run: (Pick<Run, "number"> & Partial<Pick<Run, "version">>) | null, open: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  const version = useWorkspaceInfo(info => info.automationsVersion);
  // Keyed by the run's version, which moves with every write to it.
  return useQuery({ queryKey: ["automation-run", root, automation, run?.number, run?.version ?? version], enabled: !!root && !!run && open, staleTime: Infinity,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/run/get")}?automation=${encodeURIComponent(automation)}&number=${run!.number}`,
      automationProgramRunViewSchema, signal).then(answer => toRunDetail(automation, answer.run, answer.event)) });
}

const pulledSchema = z.object({ files: z.array(z.object({ path: z.string(), source: z.string() })) });

/** The saved versions in the server's newest-first order, read on the code tab. */
export function useAutomationVersions({ id, hash }: Automation) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ["automation-versions", root, id, hash], enabled: !!root, staleTime: Infinity,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/versions")}?automation=${encodeURIComponent(id)}`, automationVersionsResultSchema, signal)
      .then(({ versions }) => versions.map(({ digest, savedAt, savedBy, facts }, index) => ({
        digest, savedAt, builtin: (savedBy as { kind?: unknown } | null)?.kind === "system", number: versions.length - index, timeoutMinutes: facts.limits.timeoutMinutes,
      }))) });
}

/** A version's files with their text, read when a person opens the files. */
export function useVersionFiles(automation: string, digest: string, open: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ["automation-files", root, automation, digest], enabled: !!root && open, staleTime: Infinity,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/pull")}?automation=${encodeURIComponent(automation)}&version=${encodeURIComponent(digest)}`,
      pulledSchema, signal).then(answer => answer.files.map(file => ({ path: file.path, text: file.source }))) });
}

/** Reads the automations again now (the list and every one open), whatever version the index says. */
function rereadAutomations(client: ReturnType<typeof useQueryClient>, root: string) {
  for (const key of ["automations", "automation", "automation-runs"]) void client.invalidateQueries({ queryKey: [key, root] });
}

/**
 * What a person does to an automation from this screen. Turning on takes the latest version (and, when its AI's look
 * found something, says the person read it: `acknowledge`); dropping a new version puts back the one running.
 * Making its receiving URL and making it anew answer the automation, never the URL.
 */
export type AutomationAct = "enable" | "disable" | "delete" | "discard" | "hook-create" | "hook-rotate";
const ACT_COMMAND: Record<AutomationAct, string> = { enable: "enable", disable: "disable", delete: "delete", discard: "restore", "hook-create": "hook/new", "hook-rotate": "hook/rotate" };

/**
 * Sends one act. The answer is shown at once (the list and the one open take it), and the version's move reads
 * everything again. A refusal (it changed since it was read…) is said by the toast every failed write shows.
 */
export function useAutomationAct({ errorToast }: { errorToast?: false } = {}) {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  return useMutation({ meta: errorToast === false ? { errorToast } : undefined, onError: error => {
    // Refused because it changed since it was read: what it is now is read at once, to act on again.
    if (error instanceof ApiError && error.retry === "reread") rereadAutomations(client, root);
  }, mutationFn: async ({ act, automation, acknowledge }: { act: AutomationAct; automation: Pick<Automation, "id" | "hash" | "live">; acknowledge?: boolean }) => {
    const body = act === "disable" ? { automation: automation.id }
      : { automation: automation.id, expectedHash: automation.hash, ...act === "discard" ? { version: automation.live?.digest } : {}, ...acknowledge ? { acknowledgeReview: true } : {} };
    const answer = await api.request(commandRoute(`automation/${ACT_COMMAND[act]}`), automationProgramViewResultSchema, undefined, body, crypto.randomUUID(), workspaceWriteBasis());
    // Deleted, it leaves the list.
    if (act === "delete") {
      client.setQueriesData<AutomationList>({ queryKey: ["automations", root] }, list => list && { ...list, automations: list.automations.filter(item => item.id !== automation.id) });
      return null;
    }
    const saved = toAutomation(answer.automation);
    client.setQueriesData<AutomationList>({ queryKey: ["automations", root] }, list => list && { ...list,
      automations: list.automations.map(item => item.id === saved.id ? { ...saved, listed: true } : item) });
    client.setQueriesData<Automation>({ queryKey: ["automation", root, saved.id] }, () => saved);
    return saved;
  } });
}

/**
 * The next time it runs by the clock (on), or would (off): the first still ahead of the screen's clock. When the clock
 * has passed every one of them while the time is shown, they are read again.
 */
export function useUpcoming(automation: Pick<Automation, "next">, shown = true): string | null {
  const now = useNow(), client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  const upcoming = automation.next.find(at => Date.parse(at) > now) ?? null;
  const spent = shown && upcoming === null && automation.next.length > 0;
  useEffect(() => {
    if (!spent) return;
    rereadAutomations(client, root);
  }, [spent, client, root]);
  return upcoming;
}

type TrialChoice = { event: string } | { syntheticEvent: ProgramAutomationEvent } | "now";

/** Opens with candidates only, except for schedules. A choice runs one preview with writes substituted. */
export function useTrialPreview(automation: Pick<Automation, "id" | "latest">, choice: TrialChoice | null, session: string) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ["automation-trial-preview", root, automation.id, automation.latest.digest, session, choice],
    enabled: !!root, staleTime: Infinity, retry: false, meta: { errorToast: false },
    placeholderData: previous => previous,
    queryFn: () => api.request(commandRoute("automation/preview"), automationProgramPreviewResultSchema, undefined,
      { automation: automation.id, trial: true, run: choice !== null, ...(choice && choice !== "now" ? choice : {}) },
      crypto.randomUUID(), workspaceWriteBasis()).then(answer => ({
        ...toPreviewResult(answer), example: answer.events[0], trial: answer.trial,
      })) });
}

/** Parse and validate the editor before asking the server to run anything. */
export function writtenEvent(kind: string, written: string) {
  return automationEventSchema.parse(automationWrittenEvent(automationEventKindSchema.parse(kind), new Date().toISOString(), JSON.parse(written)));
}

/** Start from the newest matching event, or the configured kind and filter if there is no example yet. */
export function eventTemplate(when: Automation["latest"]["facts"]["when"], event?: ProgramAutomationEvent): string {
  if (event?.kind === "signal") return JSON.stringify(event.items[0]?.data ?? {}, null, 2);
  if (event) {
    const { kind: _kind, at: _at, ref: _ref, manual: _manual, ...fields } = event;
    return JSON.stringify(fields, null, 2);
  }
  const kind = automationEventKindSchema.parse(when.event);
  const example = automationEvents[kind].example(new Date().toISOString());
  const first = (value: unknown) => Array.isArray(value) ? value[0] : value;
  if (kind === "task.message") {
    const by = when.where.by === "ai" ? "ai" : "human";
    return JSON.stringify({ ...example, by, type: first(when.where.type) ?? automationMessages[by][0] }, null, 2);
  }
  if (kind === "task.state_changed")
    return JSON.stringify({ ...example, ...when.where.from ? { from: first(when.where.from) } : {}, to: first(when.where.to) }, null, 2);
  return JSON.stringify(example, null, 2);
}

/** Doing it for real at the event shown (the showing's hash), as a trial: not counted toward its limits. */
export function useTry() {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  return useMutation({ meta: { errorToast: false }, onSettled: () => rereadAutomations(client, root), mutationFn: async ({ automation, preview }: { automation: string; preview: Preview }) =>
    toRun(automation, (await api.request(commandRoute("automation/try"), automationProgramRunReceiptSchema, undefined,
      { automation, previewHash: preview.hash }, crypto.randomUUID(), workspaceWriteBasis())).run) });
}

/** Stops one run where it is; once it has, the run says so. */
export function useRunStop() {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  return useMutation({ onSettled: () => rereadAutomations(client, root), mutationFn: async ({ automation, run }: { automation: string; run: Pick<Run, "number" | "version"> }) =>
    (await api.request(commandRoute("automation/run/stop"), z.unknown(), undefined,
      { automation, number: run.number, expectedRunVersion: run.version }, crypto.randomUUID(), workspaceWriteBasis())) });
}

/**
 * The URL of an automation's receiving point, read only for a person who opened it, and kept only while it is shown:
 * nothing holds it once the part showing it closes (`gcTime: 0`). Read anew for each version of the automation.
 */
export function useHookUrl(automation: Pick<Automation, "id" | "hash" | "hook">) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ["automation-hook", root, automation.id, automation.hash], enabled: !!root && automation.hook.exists,
    staleTime: 0, gcTime: 0, retry: false, meta: { errorToast: false },
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/hook/get")}?automation=${encodeURIComponent(automation.id)}`, automationHookResultSchema, signal).then(answer => answer.url) });
}

/**
 * What a signal handed to a task a run made: read only when the person opens it. It is the
 * sender's material, never part of the instruction (the task's AI reads it by a command the same way).
 */
export function useRunInput(task: string | null) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ["automation-input", root, task], enabled: !!root && !!task, staleTime: Infinity,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/input")}?task=${encodeURIComponent(task!)}`, automationInputResultSchema, signal)
      .then(answer => answer.data) });
}
