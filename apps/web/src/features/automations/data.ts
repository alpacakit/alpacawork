import { commandRoute } from "@alpacawork/contract/command-path";
import { automationHookResultSchema } from "@alpacawork/contract/automation";
import { automationApprovalSetResultSchema, automationCalendarSchema, automationEventKindSchema, automationEvents, automationEventSchema, automationVersionsResultSchema, automationWrittenEvent, type AutomationApprovalSettingInput, type AutomationResultChoice, type ProgramAutomationEvent, automationTrialCandidateDisplaySchema, automationTrialCandidatesResultSchema, automationTrialExpiredDetailSchema, automationTrialPreviewResultSchema, automationTrialReceiptSchema, automationProgramRunViewSchema,
  automationProgramRunsViewSchema, automationProgramViewResultSchema } from "@alpacawork/contract/automation-program";
import { taskStateSchema } from "@alpacawork/contract/fields";
import { z } from "zod";
import { useEffect, useMemo, useRef } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LookTask } from "@/components/ui/tone";
import { useNow } from "@/state/clock";
import { api } from "@/data/resources";
import { ApiError } from "@/data/client";
import { workspaceWriteBasis } from "@/data/connection";
import { INPUT_EVENTS } from "@/data/presence";
import { checkDirectIntent, sendDirectIntent } from "@/data/direct-write";
import { intentKey, useCheckShownHere, useWriteIntentStore } from "@/data/write-intent";
import { inProject, startsOnTasksOf } from "@/domain/automations";
import type { BesideScope } from "@/features/inbox/beside-scope";
import { useBesideScope } from "@/features/inbox/use-beside-scope";
import { useProjects, useTask, useWorkspaceInfo, useWriteDisabled } from "@/data/queries";
import { isAgentView } from "@/lib/agent-view";
import { useWorkspaceSelector } from "@/data/workspace-store";
import type { Task } from "@/data/types";
import { useChangeHistorySummary, type ChangeHistoryScope } from "@/features/change-history/data";
import { useViewStore } from "@/state/view-store";
import { isFailing } from "./attention";
import { listRowFromAutomation, toAutomation, toPreview, toRunDetail, toRunSummary } from "./adapt";
import { missingDestination, type Automation, type AutomationList, type ListedAutomation, type Run } from "./shape";
import {
  madeTasksKey,
  useAutomation,
  useAutomationList,
  useAutomationsAttention,
  useAutomationsInView,
  useCachedAutomationList,
  useMadeTasks,
  useRunInput,
  useTaskAutomationRuns,
} from "./home-data";

export {
  madeTasksKey,
  useAutomation,
  useAutomationList,
  useAutomationsAttention,
  useAutomationsInView,
  useCachedAutomationList,
  useRunInput,
  useTaskAutomationRuns,
};

const RUNS_SHOWN = 50;

/**
 * A task a run made, as its look reads it now: the live workspace task when indexed (so question turns, paused
 * awaits, and error overrides match the task list), or the run's recorded bare state when no longer indexed.
 */
export function useMadeTaskLook(task: Run["tasks"][number]): LookTask | null {
  const live = useTask(task.id);
  if (live) return live;
  const parsed = taskStateSchema.safeParse(task.state);
  return parsed.success ? { state: parsed.data, ball: null, rowFacts: null } : null;
}

/** Live tasks in the workspace index that were created by a given automation, newest first. */
export function useMadeTasksByAutomation(automationId: string): Task[] {
  const tasks = useWorkspaceSelector(data => data.tasks);
  return useMemo(() => tasks.filter(task => task.madeBy?.automationId === automationId), [tasks, automationId]);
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
    staleTime: Infinity,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ start: start!, end: end! });
      if (project) params.set("under", project);
      return api.request(`${commandRoute("automation/calendar")}?${params}`, automationCalendarSchema, signal);
    },
  });
}

/** Moves when what an automation or the tasks it created changed may hold something new. */
export function useAutomationChangeVersion(id: string) {
  const version = useWorkspaceInfo(info => info.automationsVersion);
  return `${version} ${useMadeTasks(id)}`;
}

/** The latest runs of one automation, newest first; `more`: older ones are kept than were read. */
export function useAutomationRuns(id: string | null) {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  const made = useMadeTasks(id);
  return useQuery<{ runs: Run[]; more: boolean }>({ queryKey: ["automation-runs", root, id, version, made], enabled: !!root && !!id, staleTime: Infinity,
    placeholderData: (previous, query) => query?.queryKey[2] === id ? previous : undefined,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/run/list")}?automation=${encodeURIComponent(id!)}&limit=${RUNS_SHOWN}`, automationProgramRunsViewSchema, signal)
      .then(({ runs, nextCursor }) => ({ runs: runs.map(run => toRunSummary(id!, run)), more: nextCursor !== null })) });
}
/**
 * The changes of a scope that belongs to one automation: read again when the automation or a task it created moves.
 */
export function useAutomationChangeSummary(id: string, scope: ChangeHistoryScope) {
  return useChangeHistorySummary(scope, useAutomationChangeVersion(id));
}

/** What the server answers for several automations: their runs, newest first, and with `latest` the automations by when they last ran. */
export type RunsAnswer = { runs: Run[]; ranLast?: string[]; asked: Record<string, string> };

/** Runs by what the server is asked for; what was read for the same ask, or with `kept` for the last one, stays shown until the answer is here. */
function useRuns(ask: Record<string, string>, enabled: boolean, kept = false) {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  const made = useMadeTasks(null);
  const params = new URLSearchParams(ask).toString();
  return useQuery({
    queryKey: ["automation-runs", root, "all", params, version, made], enabled: !!root && enabled, staleTime: Infinity,
    placeholderData: (previous: RunsAnswer | undefined, query) => kept || query?.queryKey[3] === params ? previous : undefined,
    queryFn: ({ signal }): Promise<RunsAnswer> => api.request(`${commandRoute("automation/run/list")}?${params}`, automationProgramRunsViewSchema, signal)
      .then(({ runs, ranLast }) => ({ runs: runs.map(run => toRunSummary(run.automationId, run)), ranLast, asked: ask })),
  });
}

/** The latest runs of the automations named, or of every one of the project. The server merges them into one ordered page. */
export function useAllRuns(project: string | null, ids: readonly string[] | null, ready: boolean) {
  const none = ids?.length === 0;
  const { data, error, refetch } = useRuns({ limit: String(RUNS_SHOWN), ...project && { under: project }, ...ids?.length && { ids: ids.join(",") } }, ready && !none);
  return { data: none ? [] : data?.runs, error, refetch };
}

/** Which runs a scope beside a task takes in. */
const runsOfScope = ({ taskTree, project }: ReturnType<typeof useBesideScope>): Record<string, string> =>
  taskTree ? { taskTree } : project ? { under: project } : {};

/** The runs of the scope beside a task. The last scope's stay until they are read (`waiting`); `scope` and `project` say whose those shown are. */
function useBesideRuns(task: string, ask: Record<string, string>) {
  const beside = useBesideScope(task, "automations");
  const runs = useRuns({ ...ask, ...runsOfScope(beside) }, true, true), asked = runs.data?.asked;
  const scope: BesideScope = !asked ? beside.scope : asked.taskTree ? "task" : asked.under ? "project" : "all";
  return { ...runs, scope, project: asked?.under ?? null, waiting: !!asked && (asked.taskTree !== beside.taskTree || asked.under !== beside.project) };
}

/** The names of the automations by ID, for saying whose run stands in a list of several automations' runs. */
export function useAutomationNames(): ReadonlyMap<string, string> {
  const automations = useCachedAutomationList().data?.automations;
  return useMemo(() => new Map(automations?.map(({ id, name }) => [id, name])), [automations]);
}

/** The latest runs beside a task, newest first. */
export function useRunsBeside(task: string) {
  return useBesideRuns(task, { limit: String(RUNS_SHOWN) });
}

/**
 * The automations beside a task and the last things they did: every project's, those of the task's project, or those
 * that what happens on the task's project starts or that ran on it or a task below it. Those that failed come first,
 * then the one that ran last; of a task's own, those that are off stand after those that are on.
 * The server says the order they last ran in, as a page of their runs can end before one that ran long ago.
 */
export function useAutomationsBeside(task: string) {
  const taskProject = useTask(task)?.projectId ?? null, projects = useProjects();
  const list = useAutomationList();
  const runs = useBesideRuns(task, { latest: String(RUNS_SHOWN) }), { scope, project } = runs, ofTask = scope === "task";
  const reads = [list, runs];
  const automations = useMemo(() => {
    if (!runs.data || !list.data) return undefined;
    const order = new Map(runs.data.ranLast?.map((id, index) => [id, index]));
    const shown = list.data.automations.filter(item => ofTask ? order.has(item.id) || startsOnTasksOf(item, taskProject) : inProject(item.project, project, projects));
    const last = (item: ListedAutomation) => order.get(item.id) ?? order.size, on = (a: ListedAutomation, b: ListedAutomation) => Number(b.enabled) - Number(a.enabled);
    return shown.sort((a, b) => Number(isFailing(b)) - Number(isFailing(a)) || (ofTask ? on(a, b) : 0) || last(a) - last(b) || on(a, b));
  }, [list.data, runs.data, ofTask, project, projects, taskProject]);
  return { automations, latestRuns: runs.data?.runs, scope, waiting: runs.waiting, error: reads.find(read => read.error)?.error ?? null,
    retry: () => Promise.all(reads.filter(read => read.error).map(read => read.refetch())) };
}

/** One run in full (what arrived, its operations, its report, the end of its output), read when a person opens it. */
export function useRunDetail(automation: string, run: { number: number; version: number | string } | null) {
  const root = useWorkspaceInfo(info => info.root);
  const number = run?.number ?? 0, version = run?.version ?? 0;
  // Keyed by the run's version, which moves with every write to it.
  return useQuery({ queryKey: ["automation-run", root, automation, number, version], enabled: !!root && !!run, staleTime: Infinity,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/run/get")}?automation=${encodeURIComponent(automation)}&number=${run!.number}`,
      automationProgramRunViewSchema, signal).then(answer => toRunDetail(automation, answer.run, answer.event)) });
}

const pulledSchema = z.object({ files: z.array(z.object({ path: z.string(), source: z.string() })) });

/** The saved versions in the server's newest-first order, read on the code tab. */
export function useAutomationVersions({ id, hash }: Automation) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ["automation-versions", root, id, hash], enabled: !!root, staleTime: Infinity,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/versions")}?automation=${encodeURIComponent(id)}`, automationVersionsResultSchema, signal)
      .then(({ versions }) => versions.map(({ digest, savedAt, savedBy, number, timeoutMinutes, change }) => ({
        digest, savedAt, builtin: (savedBy as { kind?: unknown } | null)?.kind === "system", number, timeoutMinutes, change,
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
 * What a person does to an automation from this screen. Turning on takes the latest version; dropping a new version puts
 * back the one running. Switching makes a saved version the latest, and turns it on where one runs. Making its receiving URL and making it anew answer the automation, never the URL.
 */
export type AutomationAct = "enable" | "enable-without-review" | "switch" | "disable" | "delete" | "discard" | "hook-create" | "hook-rotate" | "approval";
const ACT_COMMAND: Record<Exclude<AutomationAct, "enable-without-review" | "switch">, string> = { enable: "enable", disable: "disable", delete: "delete", discard: "restore", "hook-create": "hook/new", "hook-rotate": "hook/rotate", approval: "approval/set" };

/** Whether a mutation affecting this automation (approval change, switch, discard, etc.) is currently in flight. */
export function useAutomationBusy(id: string): boolean {
  const root = useWorkspaceInfo(info => info.root);
  return useIsMutating({
    mutationKey: ["automation-act", root],
    predicate: mutation => (mutation.state.variables as { automation?: { id?: string } } | undefined)?.automation?.id === id,
  }) > 0;
}

const changeReason = (reason: string | undefined) => (reason ?? "").trim();

/** Shows a write's answer at once: the list and the one open take it. */
function useStoreSaved() {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  return (answer: { automation: Parameters<typeof toAutomation>[0] | null }) => {
    if (!answer.automation) return null;
    const saved = toAutomation(answer.automation);
    client.setQueriesData<AutomationList>({ queryKey: ["automations", root] }, list => list && { ...list,
      automations: list.automations.map(item => item.id === saved.id ? listRowFromAutomation(saved) : item) });
    client.setQueriesData<Automation>({ queryKey: ["automation", root, saved.id] }, () => saved);
    return saved;
  };
}

/** Chooses how one automation tells its results. */
export function useResultChoice(automation: string) {
  const storeSaved = useStoreSaved();
  return useMutation({ mutationFn: async (choice: AutomationResultChoice) =>
    storeSaved(await api.request(commandRoute("automation/result/set"), automationProgramViewResultSchema, undefined,
      { automation, choice }, crypto.randomUUID(), workspaceWriteBasis())) });
}

/**
 * Opening an automation's history reads its results. One that arrives while the history stays open waits for the person's
 * next touch: a page left open must not silence the notification. An agent looking at the screen reads nothing.
 */
export function useReadResults({ id, results }: Pick<Automation, "id" | "results">) {
  const storeSaved = useStoreSaved();
  const { mutate } = useMutation({ meta: { errorToast: false }, mutationFn: async (number: number) =>
    storeSaved(await api.request(commandRoute("automation/result/read"), automationProgramViewResultSchema, undefined,
      { automation: id, number }, crypto.randomUUID(), workspaceWriteBasis())) });
  const writeDisabled = useWriteDisabled();
  const latest = results.unread > 0 ? results.latest?.run : undefined;
  const opened = useRef<string>(undefined);
  useEffect(() => {
    if (writeDisabled || isAgentView()) return;
    const opening = opened.current !== id;
    opened.current = id;
    if (latest === undefined) return;
    const events = ["visibilitychange", ...INPUT_EVENTS];
    const stop = () => { for (const event of events) document.removeEventListener(event, read); };
    const read = () => {
      if (document.visibilityState !== "visible") return;
      stop();
      mutate(latest);
    };
    for (const event of events) document.addEventListener(event, read, { passive: true });
    if (opening) read();
    return stop;
  }, [id, latest, writeDisabled, mutate]);
}

/**
 * Sends one act. The answer is shown at once (the list and the one open take it), and the version's move reads
 * everything again. A refusal (it changed since it was read…) is said by the toast every failed write shows.
 */
export function useAutomationAct({ errorToast }: { errorToast?: false } = {}) {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  const storeSaved = useStoreSaved();
  return useMutation({ mutationKey: ["automation-act", root], meta: errorToast === false ? { errorToast } : undefined, onError: error => {
    // Refused because it changed since it was read: what it is now is read at once, to act on again.
    if (error instanceof ApiError && error.retry === "reread") rereadAutomations(client, root);
  }, mutationFn: async ({ act, automation, approval, version, reason }: { act: AutomationAct; automation: Pick<Automation, "id" | "hash"> & { live?: { digest?: string } | null }; approval?: AutomationApprovalSettingInput; version?: string; reason?: string }) => {
    const changing = act !== "hook-create" && act !== "hook-rotate";
    const trimmedReason = changeReason(reason);
    const enable = async (expectedHash: string) => storeSaved(await api.request(commandRoute("automation/enable"), automationProgramViewResultSchema,
      undefined, { automation: automation.id, expectedHash, reason: trimmedReason }, crypto.randomUUID(), workspaceWriteBasis()));
    // Save "no review" first, update cached state immediately, then enable with the fresh hash and the same reason.
    if (act === "enable-without-review") {
      const approvalAnswer = await api.request(
        commandRoute("automation/approval/set"),
        automationApprovalSetResultSchema,
        undefined,
        { automation: automation.id, expectedHash: automation.hash, approval: "auto", reason: trimmedReason },
        crypto.randomUUID(),
        workspaceWriteBasis(),
      );
      return enable(storeSaved(approvalAnswer)?.hash ?? automation.hash);
    }
    if (act === "switch") {
      const restored = storeSaved(await api.request(commandRoute("automation/restore"), automationProgramViewResultSchema, undefined,
        { automation: automation.id, expectedHash: automation.hash, version, reason: trimmedReason }, crypto.randomUUID(), workspaceWriteBasis()));
      // One that misses a destination waits in the band where it is entered.
      return restored?.live && !missingDestination(restored.latest) ? enable(restored.hash) : restored;
    }
    const body = act === "disable"
      ? { automation: automation.id, ...changing ? { reason: trimmedReason } : {} }
      : {
        automation: automation.id,
        expectedHash: automation.hash,
        ...(act === "discard" ? { version: automation.live?.digest } : {}),
        ...(act === "approval" ? { approval } : {}),
        ...(changing ? { reason: trimmedReason } : {}),
      };
    const schema = act === "approval" ? automationApprovalSetResultSchema : automationProgramViewResultSchema;
    const answer = await api.request(commandRoute(`automation/${ACT_COMMAND[act]}`), schema, undefined, body, crypto.randomUUID(), workspaceWriteBasis());
    // Deleted, it leaves the list.
    if (act === "delete") {
      client.setQueriesData<AutomationList>({ queryKey: ["automations", root] }, list => list && { ...list, automations: list.automations.filter(item => item.id !== automation.id) });
      return null;
    }
    return storeSaved(answer);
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
const trialRead = { staleTime: Infinity, retry: false, retryOnMount: false, refetchOnMount: false, refetchOnWindowFocus: false,
  refetchOnReconnect: false, meta: { errorToast: false } } as const;

export function useTrialCandidates(automation: Pick<Automation, "id" | "latest">, session: string) {
  const root = useWorkspaceInfo(info => info.root);
  const { id, latest: { digest } } = automation;
  return useQuery({ ...trialRead, queryKey: ["automation-trial-candidates", root, id, digest, session],
    enabled: !!root && automation.latest.facts.when.on[0]?.event !== "schedule",
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/trial-candidates")}?automation=${encodeURIComponent(id)}&version=${encodeURIComponent(digest)}`,
      automationTrialCandidatesResultSchema, signal) });
}

export function useTrialCandidateDetail(automation: Pick<Automation, "id" | "latest">, session: string, event: string, enabled: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  const { id, latest: { digest } } = automation;
  const params = new URLSearchParams({ automation: id, version: digest, event });
  return useQuery({ ...trialRead, queryKey: ["automation-trial-candidate", root, id, digest, session, event],
    enabled: !!root && enabled,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/trial-candidate-detail")}?${params}`, automationTrialCandidateDisplaySchema, signal) });
}

/** Keep the result or in-flight preview with the choice for this opening. */
export function useTrialPreview(automation: Pick<Automation, "id" | "latest">, choice: TrialChoice | null, session: string) {
  const root = useWorkspaceInfo(info => info.root);
  const client = useQueryClient();
  const { id, latest: { digest } } = automation;
  const queryKey = ["automation-trial-preview", root, id, digest, session, choice] as const;
  return useQuery({ ...trialRead, queryKey,
    enabled: !!root && choice !== null && client.getQueryState(queryKey)?.status !== "error",
    queryFn: async () => {
      const answer = await api.request(commandRoute("automation/preview"), automationTrialPreviewResultSchema, undefined,
        { automation: id, version: digest, trial: true, ...(choice && choice !== "now" ? choice : {}) }, crypto.randomUUID(), workspaceWriteBasis());
      return { trial: answer.trial, preview: answer.preview && toPreview(answer.preview) };
    } });
}

/** Parse and validate the editor before asking the server to run anything. */
export function writtenEvent(kind: string, written: string, at = new Date().toISOString()) {
  return automationEventSchema.parse(automationWrittenEvent(automationEventKindSchema.parse(kind), at, JSON.parse(written)));
}

/** Start from the newest matching event, or its first trigger if there is no example yet. */
export function eventTemplate(when: Automation["latest"]["facts"]["when"], sample?: z.infer<typeof automationTrialCandidatesResultSchema>["example"]): string {
  if (sample !== null && sample !== undefined) return JSON.stringify(sample, null, 2);
  const { event, where } = when.on[0]!;
  return JSON.stringify(automationEvents[event].example(new Date().toISOString(), where as never), null, 2);
}

export const trialPreviewExpired = (error: unknown) => error instanceof ApiError && error.code === "conflict"
  && automationTrialExpiredDetailSchema.safeParse(error.detail).success;

/** Doing it for real at the event shown (the showing's hash), as a trial: not counted toward its limits. */
export function useTry(automation: Pick<Automation, "id" | "name">, onExpired: (hash: string) => void) {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  const key = intentKey(root, "automation/try", automation.id);
  const status = useWriteIntentStore(state => state.entries[key]?.status);
  const checking = status === "unconfirmed";
  useCheckShownHere(key, checking);
  const mutation = useMutation({ meta: { errorToast: false },
    onSuccess: () => {
      for (const prefix of ["automation", "automation-runs"])
        void client.invalidateQueries({ queryKey: [prefix, root, automation.id] });
    },
    onError: (error, previewHash) => {
      if (!trialPreviewExpired(error)) return;
      const retained = useWriteIntentStore.getState().entries[key]?.payload;
      const hash = previewHash ?? z.object({ previewHash: z.string() }).safeParse(retained).data?.previewHash;
      if (hash) onExpired(hash);
    },
    mutationFn: async (previewHash: string | null) => previewHash === null
      ? automationTrialReceiptSchema.parse(await checkDirectIntent(client, key))
      : sendDirectIntent(client, key, { path: "automation/try", response: "automationTrial", label: automation.name },
        () => ({ automation: automation.id, previewHash, receipt: "start" }), workspaceWriteBasis()),
  });
  return { ...mutation, checking, pending: status === "pending" || status === "waiting" || mutation.isPending };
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
