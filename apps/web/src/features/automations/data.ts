import { commandRoute } from "@alpacawork/contract/command-path";
import { automationHookResultSchema } from "@alpacawork/contract/automation";
import { automationApprovalSetResultSchema, automationFolderPath, automationCalendarSchema, automationEventKindSchema, automationTriggerExample, automationEventSchema, automationVersionsResultSchema, automationWrittenEvent, type AutomationApprovalSettingInput, type AutomationResultChoice, type ProgramAutomationEvent, automationTrialCandidateDisplaySchema, automationTrialCandidatesResultSchema, automationTrialExpiredDetailSchema, automationTrialPreviewResultSchema, automationTrialReceiptSchema, automationProgramRunViewSchema,
  automationLatestResultsViewSchema, automationProgramViewResultSchema, automationRunResultsViewSchema, automationRunWorkSchema, automationDeleteResultSchema } from "@alpacawork/contract/automation-program";
import { taskStateSchema } from "@alpacawork/contract/fields";
import { z } from "zod";
import { useEffect, useMemo, useRef } from "react";
import { keepPreviousData, type InfiniteData, useInfiniteQuery, useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { taskLook, type LookTask, type Tone } from "@/components/ui/tone";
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
import { taskIndex, useFolderFiles, useProjects, useTask, useWorkspaceInfo, useWriteDisabled } from "@/data/queries";
import { useWorkspaceSelector } from "@/data/workspace-store";
import { isAgentView } from "@/lib/agent-view";
import { useViewStore } from "@/state/view-store";
import { listRowFromAutomation, toAutomation, toPreview, toResult, toRunDetail } from "./adapt";
import { cameBeside, type LatestResult, type Result, type ResultDay, type ResultFilter } from "./results";
import { screenZone } from "./words";
import { missingDestination, type Automation, type AutomationList, type Run } from "./shape";
import {
  madeTasksKey,
  useAutomation,
  useAutomationList,
  useAutomationsAttention,
  useAutomationsInView,
  useCachedAutomationList,
  useMadeTasks,
  useRunInput,
} from "./home-data";

export {
  madeTasksKey,
  useAutomation,
  useAutomationList,
  useAutomationsAttention,
  useAutomationsInView,
  useCachedAutomationList,
  useRunInput,
};

/**
 * A task a run made, as its look reads it now: the live workspace task when indexed (so question turns, paused
 * awaits, and error overrides match the task list), or the run's recorded bare state when no longer indexed.
 */
export function useMadeTaskLook(task: Run["tasks"][number]): LookTask | null {
  return lookOf(useTask(task.id), task);
}
const lookOf = (live: LookTask | null | undefined, task: Run["tasks"][number]): LookTask | null => {
  if (live) return live;
  const parsed = taskStateSchema.safeParse(task.state);
  return parsed.success ? { state: parsed.data, ball: null, rowFacts: null } : null;
};

/** What asks most of the person first: their turn, then a failure, then work going on; an end that is no plain one before a plain one. */
const FIRST: readonly Tone[] = ["turn", "error", "working"];
const rankOf = (task: LookTask) => {
  const { tone, icon } = taskLook(task), at = FIRST.indexOf(tone);
  return at >= 0 ? at : FIRST.length + Number(icon === "done");
};
const NONE: Run["tasks"][number] = { id: "", title: "", state: null };
/** The one of the tasks a run handed work to that says how the run stands: it is over only once all of them are. */
const leadingOf = (byId: ReadonlyMap<string, LookTask>, tasks: Run["tasks"]) => {
  const ranks = tasks.map(task => { const look = lookOf(byId.get(task.id), task); return look ? rankOf(look) : Infinity; });
  return tasks[ranks.indexOf(Math.min(...ranks))] ?? NONE;
};
/** The tasks whose standing is this run's: a task a later run asked again says how that run stands. */
const followedTasks = ({ run, followed }: Pick<Result, "followed"> & { run: Pick<Run, "tasks"> }) => run.tasks.filter(task => followed.includes(task.id));
export function useLeadingTask(result: Parameters<typeof followedTasks>[0]): LookTask | null {
  const tasks = followedTasks(result);
  const leading = useWorkspaceSelector(data => leadingOf(taskIndex(data.tasks).byId, tasks).id);
  return useMadeTaskLook(tasks.find(task => task.id === leading) ?? NONE);
}
/** How the work stands that the last result of each automation started, by the automation's ID. */
function useStanding(results: readonly Result[]): ReadonlyMap<string, Tone> {
  const tones = useWorkspaceSelector(data => {
    const { byId } = taskIndex(data.tasks);
    return JSON.stringify(results.flatMap(result => {
      const leading = leadingOf(byId, followedTasks(result)), look = lookOf(byId.get(leading.id), leading);
      return look ? [[result.automationId, taskLook(look).tone]] : [];
    }));
  });
  return useMemo(() => new Map(JSON.parse(tones) as [string, Tone][]), [tones]);
}

/** The automation shown in its window, read whole (the list holds only what the table draws). */
export function useShownAutomation(id: string | null) {
  const read = useAutomation(id);
  return { automation: read.data, read };
}

/** What is ahead (with `off`, also for the automations that are off) and what the runs came to between two times, of all automations in view; the last stretch read stays until the next one is here. */
export function useAutomationCalendar(start: string, end: string, off: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  const version = useWorkspaceInfo(info => info.automationsVersion);
  const made = useMadeTasks(null);
  const project = useViewStore(state => state.project);
  return useQuery({
    queryKey: ["automation-calendar", root, project, start, end, off, version, made],
    enabled: !!root,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ start, end, timezone: screenZone() });
      if (project) params.set("under", project);
      if (off) params.set("disabled", "true");
      return api.request(`${commandRoute("automation/calendar")}?${params}`, automationCalendarSchema, signal);
    },
  });
}

/** Moves when what an automation or the tasks it created changed may hold something new. */
export function useAutomationChangeVersion(id: string) {
  const version = useWorkspaceInfo(info => info.automationsVersion);
  return `${version} ${useMadeTasks(id)}`;
}

type ResultsAsk = Record<string, string>;
/**
 * What the runs came to, by day, newest first, and further back a page at a time. The pages read stay when a run or a
 * task moves: all of them are read again under what is shown. Another ask shows what was read for it, or with `kept` the
 * last ask's until its own is here (`waiting`).
 */
function useResults(ask: ResultsAsk, automation: string | null, enabled: boolean, kept = false) {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  const moved = `${version} ${useMadeTasks(automation)}`;
  const params = new URLSearchParams({ ...ask, timezone: screenZone() }).toString();
  const read = useInfiniteQuery({ queryKey: ["automation-runs", root, "results", params], enabled: !!root && enabled, staleTime: Infinity,
    placeholderData: kept ? keepPreviousData : undefined,
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) => api.request(`${commandRoute("automation/run/results")}?${params}${pageParam === null ? "" : `&cursor=${encodeURIComponent(pageParam)}`}`,
      automationRunResultsViewSchema, signal).then(({ days, ...page }) => ({ ...page, moved, asked: ask,
      days: days.map(({ rows, ...day }) => ({ ...day, rows: rows.map(toResult) })) })),
    getNextPageParam: page => page.nextCursor ?? undefined });
  const { refetch, isFetching, isError } = read, behind = !!read.data && read.data.pages[0]?.moved !== moved;
  useEffect(() => { if (behind && enabled && !isFetching && !isError) void refetch(); }, [behind, enabled, isFetching, isError, refetch]);
  const days = useMemo(() => read.data?.pages.flatMap(page => page.days), [read.data]);
  const first = read.data?.pages[0];
  return { days, counts: first?.counts ?? null, asked: first?.asked, more: read.hasNextPage, readMore: () => void read.fetchNextPage(), readingMore: read.isFetchingNextPage,
    error: read.data ? null : read.error, refetch };
}
export type ResultsRead = Pick<ReturnType<typeof useResults>, "days" | "more" | "readMore" | "readingMore" | "error" | "refetch">;

/** What the runs of one automation came to; none are read without one. */
export const useAutomationRunResults = (id: string | null, show: ResultFilter = "all") =>
  useResults({ automation: id ?? "", ...show !== "all" && { show } }, id, id !== null);

/** What the tasks of a run say and what they made to be read; read again as they move. */
export function useRunWork(automation: string, number: number, on: boolean) {
  const root = useWorkspaceInfo(info => info.root), version = useAutomationChangeVersion(automation);
  return useQuery({ queryKey: ["automation-run-work", root, automation, number, version], enabled: on && !!root, staleTime: Infinity,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/run/work")}?automation=${encodeURIComponent(automation)}&number=${number}`, automationRunWorkSchema, signal),
    placeholderData: (previous, held) => held?.queryKey[2] === automation && held.queryKey[3] === number ? previous : undefined });
}
export type RunWork = z.infer<typeof automationRunWorkSchema>["tasks"][number];

/** The row that holds one run, however far back: until the server says it, the one a list has read already. */
export function useRunRow(automation: string, number: number) {
  const root = useWorkspaceInfo(info => info.root), version = useAutomationChangeVersion(automation), client = useQueryClient();
  return useQuery({ queryKey: ["automation-runs", root, "row", automation, number, version], enabled: !!root, staleTime: Infinity,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/run/results")}?${new URLSearchParams({ automation, run: String(number), timezone: screenZone() })}`,
      automationRunResultsViewSchema, signal).then(({ days }) => days[0]?.rows[0] ? toResult(days[0].rows[0]) : null),
    placeholderData: (previous, held) => held?.queryKey[3] === automation && held.queryKey[4] === number ? previous
      : client.getQueriesData<InfiniteData<{ days: ResultDay[] }>>({ queryKey: ["automation-runs", root, "results"] })
        .flatMap(([, read]) => read?.pages.flatMap(page => page.days.flatMap(day => day.rows)) ?? [])
        .find(row => row.automationId === automation && row.runs.some(([own]) => own === number)) });
}

/** What each automation last came to, the latest first; those of the last ask stay shown until the answer is here. */
function useLatestResults(ask: Record<string, string>) {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  const made = useMadeTasks(null);
  const params = new URLSearchParams(ask).toString();
  return useQuery({
    queryKey: ["automation-runs", root, "latest", params, version, made], enabled: !!root, staleTime: Infinity,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }): Promise<LatestResults> => api.request(`${commandRoute("automation/run/latest")}?${params}`, automationLatestResultsViewSchema, signal)
      .then(({ results }) => ({ results: results.map(({ running, ...row }) => ({ ...toResult(row), running })), asked: ask })),
  });
}
const NO_RESULTS: readonly LatestResult[] = [];
export type LatestResults = { results: LatestResult[]; asked: Record<string, string> };

/** What the runs of the automations named came to, or of every one of the project. */
export function useAllResults(project: string | null, ids: readonly string[] | null, show: ResultFilter, ready: boolean): ResultsRead {
  const none = ids?.length === 0;
  const read = useResults({ ...project && { under: project }, ...ids?.length && { ids: ids.join(",") }, ...show !== "all" && { show } }, null, ready && !none, true);
  return none ? { ...read, days: [], more: false } : read;
}

/** Which runs a scope beside a task takes in. */
const runsOfScope = ({ taskTree, project }: ReturnType<typeof useBesideScope>): Record<string, string> =>
  taskTree ? { taskTree } : project ? { under: project } : {};

/** The last scope's runs stay until those of the scope chosen are read (`waiting`); `scope` and `project` say whose those shown are. */
function shownScope(asked: Record<string, string> | undefined, beside: ReturnType<typeof useBesideScope>) {
  const scope: BesideScope = !asked ? beside.scope : asked.taskTree ? "task" : asked.under ? "project" : "all";
  return { scope, project: asked?.under ?? null, waiting: !!asked && (asked.taskTree !== beside.taskTree || asked.under !== beside.project) };
}

/** The names of the automations by ID, for saying whose run stands in a list of several automations' runs. */
export function useAutomationNames(): ReadonlyMap<string, string> {
  const automations = useCachedAutomationList().data?.automations;
  return useMemo(() => new Map(automations?.map(({ id, name }) => [id, name])), [automations]);
}

/** What the runs of the scope beside a task came to. */
export function useResultsBeside(task: string, show: ResultFilter = "all") {
  const beside = useBesideScope(task, "automations");
  const read = useResults({ ...runsOfScope(beside), ...show !== "all" && { show } }, null, true, true);
  return { ...read, ...shownScope(read.asked, beside) };
}

/**
 * What came of the automations beside a task (`came`): every project's, those of the task's project, or those that what
 * happens on the task's project starts or that ran on it or a task below it. `linked`: whether there is any of them.
 */
export function useAutomationsBeside(task: string) {
  const taskProject = useTask(task)?.projectId ?? null, projects = useProjects();
  const list = useAutomationList();
  const beside = useBesideScope(task, "automations");
  const latest = useLatestResults(runsOfScope(beside)), { scope, project, waiting } = shownScope(latest.data?.asked, beside), ofTask = scope === "task";
  const reads = [list, latest], standing = useStanding(latest.data?.results ?? NO_RESULTS);
  const shown = useMemo(() => {
    if (!latest.data || !list.data) return undefined;
    const last = new Map(latest.data.results.map(result => [result.automationId, result]));
    const automations = list.data.automations.filter(item => ofTask ? last.has(item.id) || startsOnTasksOf(item, taskProject) : inProject(item.project, project, projects));
    return { linked: automations.length > 0, came: cameBeside(automations, last, standing) };
  }, [list.data, latest.data, standing, ofTask, project, projects, taskProject]);
  return { came: shown?.came, linked: shown?.linked, scope, waiting, error: reads.find(read => read.error)?.error ?? null,
    retry: () => Promise.all(reads.filter(read => read.error).map(read => read.refetch())) };
}

/** One run in full (what arrived, its operations, its report, the end of its output), read when a person opens it, and again when the automation moves. */
export function useRunDetail(automation: string, number: number) {
  const root = useWorkspaceInfo(info => info.root), version = useAutomationChangeVersion(automation);
  return useQuery({ queryKey: ["automation-run", root, automation, number, version], enabled: !!root, staleTime: Infinity,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/run/get")}?automation=${encodeURIComponent(automation)}&number=${number}`,
      automationProgramRunViewSchema, signal).then(answer => toRunDetail(automation, answer)),
    placeholderData: (previous, held) => held?.queryKey[2] === automation && held.queryKey[3] === number ? previous : undefined });
}

const pulledSchema = z.object({ files: z.array(z.object({ path: z.string(), source: z.string() })) });

/** The saved versions in the server's newest-first order, read on the code tab. */
export function useAutomationVersions({ id, hash }: Automation) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ["automation-versions", root, id, hash], enabled: !!root, staleTime: Infinity,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/versions")}?automation=${encodeURIComponent(id)}`, automationVersionsResultSchema, signal)
      .then(({ versions }) => versions.map(({ digest, savedAt, number, timeoutMinutes }) => ({
        digest, savedAt, number, timeoutMinutes,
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
      automations: list.automations.map(item => item.id === saved.id ? listRowFromAutomation(saved, item) : item) });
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
    const send = <T,>(schema: z.ZodType<T>) =>
      api.request(commandRoute(`automation/${ACT_COMMAND[act]}`), schema, undefined, body, crypto.randomUUID(), workspaceWriteBasis());
    // Deleted, it leaves the list.
    if (act === "delete") {
      await send(automationDeleteResultSchema);
      client.setQueriesData<AutomationList>({ queryKey: ["automations", root] }, list => list && { ...list, automations: list.automations.filter(item => item.id !== automation.id) });
      return null;
    }
    return storeSaved(await send(act === "approval" ? automationApprovalSetResultSchema : automationProgramViewResultSchema));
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
  return JSON.stringify(automationTriggerExample(when.on[0]!, new Date().toISOString()), null, 2);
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
      for (const queryKey of [["automation", root, automation.id], ["automation-runs", root]]) void client.invalidateQueries({ queryKey });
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

/** The files automation `id` keeps in `project`, and the folder they are under. */
export function useAutomationFiles(project: string, id: string) {
  const { files: held, error, refetch } = useFolderFiles(project), folder = `${automationFolderPath(id)}/`;
  const files = useMemo(() => held?.filter(file => file.name.startsWith(folder)), [held, folder]);
  return { files, folder, error, refetch };
}
