import { useQueries, useQuery } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { modelRuleId, modelRulesReadResultSchema, taskChecklistViewSchema, userTurn } from "@alpacawork/contract";
import { usePolicies } from "@/data/policies";
import { useWorkspaceInfo } from "@/data/queries";
import { api } from "@/data/resources";
import type { Task } from "@/data/types";
import { useAutomationList } from "@/features/automations/home-data";
import { useConversation } from "@/features/coordinator/coordinator";
import { useSubmittedTurns } from "@/features/reader/submitted-turns";

/** The kinds of things a walkthrough's request makes or changes, or comes back with. */
export type RecordKind = "policy" | "order" | "task" | "check" | "automation" | "reply" | "question";
/**
 * One thing of a kind, as the screen holds it now: a `key` that is new once a request has made or changed it, the `id`
 * it is pointed at by, its project where that is needed to open it, and whether it is switched on where it has a switch.
 */
export type GuideRecord = { key: string; id: string; project?: string; enabled?: boolean };

/** What a kind is read by: when the walkthrough began, and the Tasks. */
type RecordAt = { since: number; tasks: ReadonlyMap<string, Task> };
/** How often what nothing tells the screen about (the model settings, a Task's checks) is read again. */
const RECORD_READ_MS = 2000;
const madeSince = ({ since, tasks }: RecordAt) => [...tasks.values()].filter(each => !!each.createdAt && Date.parse(each.createdAt) >= since);

/** Every thing of each kind there is now; undefined until read. Each is a hook. */
export const RECORDS: Record<RecordKind, (at: RecordAt) => readonly GuideRecord[] | undefined> = {
  // A project's own policy, as saved at a revision.
  policy: function usePolicyRecords() {
    return usePolicies(null).query.data?.policies.flatMap(each => each.project && each.text?.trim()
      ? [{ key: `${each.project}@${each.revision}`, id: each.project }] : []);
  },
  // A model order, at a version.
  order: function useOrderRecords() {
    const root = useWorkspaceInfo(info => info.root);
    const rows = useQuery({
      queryKey: ["guide-model-rules", root], enabled: !!root, staleTime: 0, refetchInterval: RECORD_READ_MS,
      queryFn: ({ signal }) => api.request(commandRoute("model/rules/list"), modelRulesReadResultSchema, signal),
    }).data?.rows;
    return rows?.flatMap(row => row.key.kind === "order" ? [{ key: `${modelRuleId(row.key)}@${row.activeVersion}`, id: modelRuleId(row.key) }] : []);
  },
  // A Task made since the walkthrough began, once its result has come.
  task: function useTaskRecords(at) {
    return madeSince(at).filter(each => each.state === "waiting" || each.state === "done").map(({ id }) => ({ key: id, id }));
  },
  // A Task made since the walkthrough began that asks the person, until they have answered it from here.
  question: function useQuestionRecords(at) {
    const { submitted } = useSubmittedTurns();
    return madeSince(at).filter(each => userTurn(each.ball)?.reason === "question" && !submitted(each)).map(({ id }) => ({ key: id, id }));
  },
  // A check to reuse registered on a Task made since the walkthrough began.
  check: function useCheckRecords(at) {
    const root = useWorkspaceInfo(info => info.root);
    const tasks = madeSince(at);
    const reads = useQueries({ queries: tasks.map(task => ({
      queryKey: ["guide-task-checks", root, task.id], enabled: !!root, staleTime: 0, refetchInterval: RECORD_READ_MS,
      queryFn: ({ signal }: { signal: AbortSignal }) => api.request(`task/checklist?task=${encodeURIComponent(task.id)}`, taskChecklistViewSchema, signal),
    })) });
    if (reads.some(read => !read.data)) return undefined;
    return reads.flatMap((read, index) => read.data!.groups.flatMap(group => group.items).flatMap(({ source }) =>
      source?.kind === "catalog" ? [{ key: source.check, id: source.check, project: tasks[index]!.projectId }] : []));
  },
  // One of the person's own automations (the standard ones are there already).
  automation: function useAutomationRecords() {
    return useAutomationList().data?.automations.filter(each => !each.builtin).map(({ id, enabled }) => ({ key: id, id, enabled }));
  },
  // A reply of the coordinator to what was sent since the walkthrough began.
  reply: function useReplyRecords({ since }) {
    return useConversation(state => state.conversation?.turns)?.filter(each => each.status === "succeeded" && Date.parse(each.at) >= since)
      .map(({ id }) => ({ key: id, id }));
  },
};
