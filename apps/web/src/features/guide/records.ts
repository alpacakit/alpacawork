import { useQueries, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { commandRoute } from "@alpacawork/contract/command-path";
import { modelRuleId, modelRulesReadResultSchema, taskChecklistViewSchema, userTurn } from "@alpacawork/contract";
import { usePolicies } from "@/data/policies";
import { useWorkspaceInfo } from "@/data/queries";
import { useSnippets } from "@/data/snippets";
import { api } from "@/data/resources";
import type { Task } from "@/data/types";
import { useAutomationList } from "@/features/automations/home-data";
import { useConversation } from "@/features/coordinator/coordinator";
import { useSubmittedTurns } from "@/features/reader/submitted-turns";
import type { Made } from "./guide-state";

/** The kinds of things a walkthrough's request makes or changes, or comes back with. */
export type RecordKind = "policy" | "order" | "snippet" | "task" | "check" | "automation" | "delivered" | "reply" | "question" | "failed";
/**
 * One thing of a kind, as the screen holds it now: a `key` that is new once a request has made or changed it, the `id`
 * it is pointed at by, and the project it is in, where it is in one.
 * `pending`: it is there but not yet what was asked for. `working`: it is what was asked for, and an AI is still at it. `gone` (of one already made, as the guide reads it): it is not
 * there any more. `stands`: it already is what a walkthrough's request asks for, so asked again, a request that changes
 * nothing has come to it all the same. `words`: what choosing it puts in the input.
 */
export type GuideRecord = { key: string; id: string; project?: string; pending?: true; working?: true; gone?: true; stands?: true; words?: string };

/**
 * What a kind is read by: when the walkthrough began, the Tasks (those finished since included, once read), what of it is
 * already made, and the project it is gone through in, null where that is not there (every project's, without one).
 */
type RecordAt = { since: number; tasks: ReadonlyMap<string, Task>; made: Made; project?: string | null };
/** How often what nothing tells the screen about (the model settings, a Task's checks) is read again. */
const RECORD_READ_MS = 2000;
const madeSince = ({ since, tasks }: RecordAt) => [...tasks.values()].filter(each => !!each.createdAt && Date.parse(each.createdAt) >= since);

/**
 * What was asked for itself, not the Tasks an agent split it into. `unfinished`: what one counts as until its report is
 * the person's to review (as its row says) or it is finished; finished (Done pressed on it included), it was made and has left the list.
 */
function useTaskRecords(at: RecordAt, own: (task: Task) => boolean, unfinished: "pending" | "working"): readonly GuideRecord[] {
  const { finishing } = useSubmittedTurns();
  return madeSince(at).filter(each => own(each) && !each.parent && each.state !== "held").map(task => ({ key: task.id, id: task.id, project: task.projectId,
    ...task.state === "done" || finishing(task) ? { gone: true as const } : userTurn(task.ball)?.reason !== "review" && { [unfinished]: true as const } }));
}

/** Kinds that are the person's turn, true only while they stand: not kept as made. */
export const PASSING: ReadonlySet<RecordKind> = new Set(["question", "failed"]);
/** Tasks made since the walkthrough began that await the person, until they have answered from here. */
function useAwaiting(at: RecordAt, awaits: (task: Task) => boolean): readonly GuideRecord[] {
  const { submitted } = useSubmittedTurns();
  return madeSince(at).filter(each => awaits(each) && !submitted(each)).map(({ id, projectId }) => ({ key: id, id, project: projectId }));
}

/** Every thing of each kind there is now; undefined until read. Each is a hook. */
export const RECORDS: Record<RecordKind, (at: RecordAt) => readonly GuideRecord[] | undefined> = {
  // A project's own policy, as saved at a revision.
  policy: function usePolicyRecords() {
    return usePolicies(null).query.data?.policies.flatMap(each => each.project && each.text?.trim()
      ? [{ key: `${each.project}@${each.revision}`, id: each.project, project: each.project, stands: true as const }] : []);
  },
  // A model order, at a version.
  order: function useOrderRecords({ project }) {
    const root = useWorkspaceInfo(info => info.root);
    const rows = useQuery({
      queryKey: ["guide-model-rules", root, project], enabled: !!root && project !== null, staleTime: 0, refetchInterval: RECORD_READ_MS,
      queryFn: ({ signal }) => api.request(`${commandRoute("model/rules/list")}?${new URLSearchParams({ editor: "settings", ...project && { project } })}`,
        modelRulesReadResultSchema, signal),
    }).data?.rows;
    return rows?.flatMap(row => row.key.kind === "order" ? [{ key: `${modelRuleId(row.key)}@${row.activeVersion}`, id: modelRuleId(row.key),
      ...row.key.project && { project: row.key.project, stands: true as const } }] : []);
  },
  snippet: function useSnippetRecords() {
    const { t } = useTranslation("tree"), asked = t("guide.snippetText");
    return useSnippets().data?.snippets.map(({ id, text }) => ({ key: id, id, words: text, ...text === asked && { stands: true as const } }));
  },
  // A Task made since the walkthrough began; what was asked for once its result has come. One put on hold counts as not
  // there, like one finished or stopped.
  task: at => useTaskRecords(at, each => !each.madeBy, "pending"),
  // The same, made by an automation as it ran: that it was made is what the run is for, before an AI is through with it.
  delivered: at => useTaskRecords(at, each => !!each.madeBy, "working"),
  // A Task made since the walkthrough began that asks the person, or whose work stopped on a failure.
  question: at => useAwaiting(at, each => userTurn(each.ball)?.reason === "question"),
  failed: at => useAwaiting(at, each => each.state === "error" && !each.parent),
  // A check to reuse registered on a Task made since the walkthrough began.
  check: function useCheckRecords(at) {
    const root = useWorkspaceInfo(info => info.root);
    // The walkthrough's own Task is still asked once it is finished and gone from the list.
    const tasks = new Map(madeSince(at).map(task => [task.id, task.projectId]));
    const { task: own, check: kept } = at.made;
    if (own?.project) tasks.set(own.id, own.project);
    const asked = [...tasks];
    const reads = useQueries({ queries: asked.map(([id]) => ({
      queryKey: ["guide-task-checks", root, id], enabled: !!root, staleTime: 0, refetchInterval: RECORD_READ_MS,
      queryFn: ({ signal }: { signal: AbortSignal }) => api.request(`task/checklist?task=${encodeURIComponent(id)}`, taskChecklistViewSchema, signal),
    })) });
    if (reads.some(read => !read.data && !read.isError)) return undefined;
    const found = reads.flatMap((read, index) => read.data?.groups.flatMap(group => group.items).flatMap(({ source }) =>
      source?.kind === "catalog" ? [{ key: source.check, id: source.check, project: asked[index]![1] }] : []) ?? []);
    // A check once registered stays in settings, whatever becomes of the Task it was registered on.
    return kept && !found.some(each => each.id === kept.id) ? [...found, kept] : found;
  },
  automation: function useAutomationRecords() {
    return useAutomationList().data?.automations.map(({ id }) => ({ key: id, id }));
  },
  // A reply of the coordinator to what was sent since the walkthrough began.
  reply: function useReplyRecords({ since }) {
    return useConversation(state => state.conversation?.turns)?.filter(each => each.status === "succeeded" && Date.parse(each.at) >= since)
      .map(({ id }) => ({ key: id, id }));
  },
};
