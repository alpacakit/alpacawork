import { useQuery, useQueryClient } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { policyKey, policyListSchema, policySchema, type Policy, type PolicyList } from "@alpacawork/contract";
import { retryOf } from "./client";
import { workspaceWriteBasis } from "./connection";
import { useWorkspaceInfo } from "./queries";
import { api } from "./resources";
import type { WorkspaceInfo } from "./types";
import { useWorkspaceStore } from "./workspace-store";

type Info = Pick<WorkspaceInfo, "projects" | "policyRevisions">;
const policiesKey = (root: string) => ["policies", root] as const;
/**
 * The scopes a read answers and the revision the index has of each: a policy saved anywhere among them, or a project
 * added, restored or moved, makes a new read. `project`: only those its agents get (its own and those above it).
 */
function markOf({ projects, policyRevisions }: Info, project: string | null): string {
  const scopes = project === null ? projects.map(({ id }) => id) : [];
  for (let at: string | null | undefined = project; at; at = projects.find(({ id }) => id === at)?.parentId) scopes.push(at);
  return JSON.stringify([null, ...scopes].map(scope => [scope, policyRevisions[policyKey(scope)] ?? 0]));
}
const readPolicies = (project: string | null, signal?: AbortSignal) =>
  api.request(`${commandRoute("policy/list")}?texts=true${project ? `&project=${encodeURIComponent(project)}` : ""}`, policyListSchema, signal);
const rowOf = (list: PolicyList | undefined, project: string | null): Policy | undefined => {
  const row = list?.policies.find(each => each.project === project);
  return row && { project, revision: row.revision, text: row.text ?? "", savedAt: row.savedAt };
};

/** The policies whole: every one of the workspace (`null`), or those one project's agents get. `policyOf` answers one of them once they are read. */
export function usePolicies(project: string | null, enabled = true) {
  const root = useWorkspaceInfo(info => info.root), mark = useWorkspaceInfo(info => markOf(info, project));
  const query = useQuery<PolicyList>({
    queryKey: [...policiesKey(root), project, mark], enabled: enabled && !!root, staleTime: Infinity,
    placeholderData: (previous, held) => held?.queryKey[2] === project ? previous : undefined,
    queryFn: ({ signal }) => readPolicies(project, signal),
  });
  return { query, policyOf: (scope: string | null) => rowOf(query.data, scope) };
}

/** Whether two texts are different policies: the server keeps none of the space around one. */
export const policyChanged = (was: string, now: string) => was.trim() !== now.trim();

/**
 * A save of a policy that did not go through as sent, what was typed being kept: `current` is the policy as somebody
 * else saved it meanwhile; null, whether the save was made is not known. Either way saving again is safe.
 */
export class PolicyNotSaved extends Error {
  readonly current: Policy | null;
  constructor(current: Policy | null) { super("policy not saved"); this.current = current; }
}

/**
 * One save of a policy against the revision it was read with; answers it as saved and shows it at once in every read
 * held. Refused as out of date, or its answer lost, the policy is read again: holding the words sent, it is saved.
 */
export function useSavePolicy() {
  const client = useQueryClient(), store = useWorkspaceStore();
  /** Shows a policy as the server has it in every read held of the policies as the index has them now. */
  const show = (saved: Policy) => {
    const { info } = store.getState(), key = policyKey(saved.project);
    // The index names the saved revision next: the same rows answer that read too, unless it has gone past it.
    const next = { ...info, policyRevisions: { ...info.policyRevisions, [key]: Math.max(info.policyRevisions[key] ?? 0, saved.revision) } };
    for (const [[, , project, mark], held] of client.getQueriesData<PolicyList>({ queryKey: policiesKey(info.root) })) {
      const scope = project as string | null;
      if (held && mark === markOf(info, scope)) for (const at of new Set([mark, markOf(next, scope)]))
        client.setQueryData<PolicyList>([...policiesKey(info.root), scope, at], (list = held) => ({
          policies: list.policies.map(each => each.project === saved.project && each.revision <= saved.revision ? { ...each, ...saved } : each) }));
    }
  };
  return async ({ project, text, expectedRevision, reason }: { project: string | null; text: string; expectedRevision: number; reason: string }): Promise<Policy> => {
    const saved = await api.request(commandRoute("policy/set"), policySchema, undefined,
      { ...(project && { project }), text, expectedRevision, ...(reason.trim() && { reason: reason.trim() }) }, crypto.randomUUID(), workspaceWriteBasis())
      .catch(async (error: unknown) => {
        const next = retryOf(error);
        if (next !== "check" && next !== "reread") throw error;
        const now = rowOf(await readPolicies(project).catch(() => undefined), project);
        if (now && now.revision > expectedRevision) {
          if (!policyChanged(now.text, text)) return now;
          show(now);
          throw new PolicyNotSaved(now);
        }
        throw next === "check" ? new PolicyNotSaved(null) : error;
      });
    show(saved);
    return saved;
  };
}
