import { useQuery, useQueryClient } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { scopedSetting, scopedSettingsResultSchema, type ScopedSettingChanges, type ScopedSettingKey,
  type ScopedSettingsResult } from "@alpacawork/contract";
import { workspaceWriteBasis } from "./connection";
import { useWorkspaceInfo } from "./queries";
import { api } from "./resources";
import type { WorkspaceInfo } from "./types";
import { useWorkspaceStore } from "./workspace-store";

/** The keys of the settings a project can decide, by the kind of control each takes. */
export const SCOPED_LIMIT_KEYS = ["limits.run_minutes", "limits.automatic_per_placement"] as const satisfies readonly ScopedSettingKey[];
export type ScopedLimitKey = typeof SCOPED_LIMIT_KEYS[number];

const scopedKey = (root: string, project: string | null) => ["scoped-settings", root, project] as const;
/** The revisions a scope's answer follows from: its own, those of the projects above it and the workspace's. */
function scopedMark(info: Pick<WorkspaceInfo, "projects" | "scopedSettingsRevisions">, project: string | null, own?: number): string {
  const scopes = [project ?? "global"];
  for (let at = info.projects.find(({ id }) => id === project)?.parentId; at; at = info.projects.find(({ id }) => id === at)?.parentId) scopes.push(at);
  if (project !== null) scopes.push("global");
  return scopes.map((scope, index) => `${scope}:${(index === 0 ? own : undefined) ?? info.scopedSettingsRevisions[scope] ?? 0}`).join(" ");
}

/**
 * The settings a project can decide, as one scope resolves them: workspace-wide (`null`) or one project's. Read again
 * when that scope or one above it is saved elsewhere, or the project moves; a save made here answers what it saved.
 */
export function useScopedSettings(project: string | null, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const mark = useWorkspaceInfo(info => scopedMark(info, project));
  return useQuery<ScopedSettingsResult>({
    queryKey: [...scopedKey(root, project), mark],
    enabled: enabled && !!root,
    staleTime: Infinity,
    placeholderData: (previous, query) => query?.queryKey[2] === project ? previous : undefined,
    queryFn: ({ signal }) => api.request(
      `${commandRoute("scoped-settings/get")}${project ? `?project=${encodeURIComponent(project)}` : ""}`, scopedSettingsResultSchema, signal),
  });
}

/**
 * One save of a scope's settings against the revision they were read with; answers the scope as saved. The answer is
 * shown at once and kept as the read of the revision it saved, which the index names next. It speaks for that revision
 * under the scopes above as they were: once the index has gone past either, or a newer read is held, those stand.
 */
export function useSaveScopedSettings() {
  const client = useQueryClient(), store = useWorkspaceStore();
  return async (input: { project: string | null; expectedRevision: number; values: ScopedSettingChanges; reason?: string }, opId: string) => {
    const { project, reason, ...rest } = input;
    const markOf = (own?: number) => scopedMark(store.getState().info, project, own);
    const { root } = store.getState().info, above = markOf(0);
    const answer = await api.request(commandRoute("scoped-settings/set"), scopedSettingsResultSchema, undefined,
      { ...rest, ...(project ? { project } : {}), ...(reason?.trim() ? { reason: reason.trim() } : {}) }, opId, workspaceWriteBasis());
    const listed = store.getState().info.scopedSettingsRevisions[project ?? "global"] ?? 0;
    if (listed <= answer.revision && markOf(0) === above)
      for (const mark of [markOf(), markOf(answer.revision)])
        client.setQueryData<ScopedSettingsResult>([...scopedKey(root, project), mark], (held) => held && held.revision > answer.revision ? held : answer);
    return answer;
  };
}

/** A limit as typed, or null when the text is not a value the setting takes. */
export function readScopedLimit(key: ScopedLimitKey, text: string): number | null {
  if (text.trim() === "") return null;
  const parsed = scopedSetting(key).value.safeParse(Number(text));
  return parsed.success ? parsed.data : null;
}
