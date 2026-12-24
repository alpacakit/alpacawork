import { useQuery, useQueryClient } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { policyKey, policyListSchema, policySchema, type Policy, type PolicyList } from "@alpacawork/contract";
import { retryOf } from "./client";
import { workspaceWriteBasis } from "./connection";
import { useWorkspaceInfo } from "./queries";
import { api } from "./resources";
import type { WorkspaceInfo } from "./types";
import { useWorkspaceStore } from "./workspace-store";

const policiesKey = (root: string) => ["policies", root] as const;
/** Every policy's revision as the index has it: a policy saved anywhere makes a new read. */
const markOf = (info: Pick<WorkspaceInfo, "policyRevisions">) => JSON.stringify(info.policyRevisions);
const readPolicies = (signal?: AbortSignal) => api.request(`${commandRoute("policy/list")}?texts=true`, policyListSchema, signal);
const rowOf = (list: PolicyList | undefined, project: string | null): Policy | undefined => {
  const row = list?.policies.find(each => each.project === project);
  return row && { project, revision: row.revision, text: row.text ?? "", savedAt: row.savedAt };
};

/** The global policy and each project's own, whole. `policyOf` answers one of them once they are read. */
export function usePolicies(enabled = true) {
  const root = useWorkspaceInfo(info => info.root), mark = useWorkspaceInfo(markOf);
  const query = useQuery<PolicyList>({
    queryKey: [...policiesKey(root), mark], enabled: enabled && !!root, staleTime: Infinity,
    placeholderData: previous => previous,
    queryFn: ({ signal }) => readPolicies(signal),
  });
  return { query, policyOf: (project: string | null) => rowOf(query.data, project) };
}

/** Whether two texts are different policies: the server keeps none of the space around one. */
export const policyChanged = (was: string, now: string) => was.trim() !== now.trim();

/**
 * One save of a policy against the revision it was read with; answers it as saved and shows it at once in every read
 * held. When the answer was lost, the policy is read again: holding the words sent, the save was made.
 */
export function useSavePolicy() {
  const client = useQueryClient(), store = useWorkspaceStore();
  return async ({ project, text, expectedRevision, reason }: { project: string | null; text: string; expectedRevision: number; reason: string }): Promise<Policy> => {
    const { root } = store.getState().info;
    const saved = await api.request(commandRoute("policy/set"), policySchema, undefined,
      { ...(project && { project }), text, expectedRevision, ...(reason.trim() && { reason: reason.trim() }) }, crypto.randomUUID(), workspaceWriteBasis())
      .catch(async (error: unknown) => {
        const now = retryOf(error) === "check" ? rowOf(await readPolicies().catch(() => undefined), project) : undefined;
        if (!now || now.revision <= expectedRevision || policyChanged(now.text, text)) throw error;
        return now;
      });
    const { info } = store.getState();
    const { [policyKey(project)]: listed = 0 } = info.policyRevisions;
    // The index names the saved revision next: the same rows answer that read too, unless it has gone past it.
    const marks = [markOf(info), ...(listed < saved.revision ? [markOf({ policyRevisions: { ...info.policyRevisions, [policyKey(project)]: saved.revision } })] : [])];
    const held = client.getQueryData<PolicyList>([...policiesKey(root), marks[0]!]);
    if (held) for (const mark of marks) client.setQueryData<PolicyList>([...policiesKey(root), mark], (list = held) => ({
      policies: list.policies.map(each => each.project === project && each.revision <= saved.revision
        ? { ...each, ...saved, characters: [...saved.text].length } : each) }));
    return saved;
  };
}
