import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { scopedSetting, scopedSettingsResultSchema, type ScopedSettingChanges, type ScopedSettingKey,
  type ScopedSettingsResult } from "@alpacawork/contract";
import { i18n } from "@alpacawork/i18n";
import { ApiError } from "./client";
import { workspaceWriteBasis } from "./connection";
import { useWorkspaceInfo } from "./queries";
import { captureReadBoundary, sameReadSession } from "./read-model";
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

const scopedRead = (root: string, project: string | null, mark: string) => queryOptions<ScopedSettingsResult>({
  queryKey: [...scopedKey(root, project), mark],
  staleTime: Infinity,
  queryFn: ({ signal }) => api.request(
    `${commandRoute("scoped-settings/get")}${project ? `?project=${encodeURIComponent(project)}` : ""}`, scopedSettingsResultSchema, signal),
});

/**
 * The settings a project can decide, as one scope resolves them: workspace-wide (`null`) or one project's. Read again
 * when that scope or one above it is saved elsewhere, or the project moves; a save made here answers what it saved.
 */
export function useScopedSettings(project: string | null, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const mark = useWorkspaceInfo(info => scopedMark(info, project));
  return useQuery({
    ...scopedRead(root, project, mark),
    enabled: enabled && !!root,
    placeholderData: (previous, query) => query?.queryKey[2] === project ? previous : undefined,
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

type WorkspaceChange = { values: ScopedSettingChanges; reason?: string };
/**
 * Saves the workspace's own values, one save at a time wherever each was asked for. A change asked for while the
 * connection is being opened is sent once that is there. It replaces the value it was made over and no other: made in
 * another read session, or once that value was changed elsewhere, it is refused and what is saved now is read.
 */
export function useSaveWorkspaceSettings(shown: ScopedSettingsResult | undefined) {
  const client = useQueryClient(), store = useWorkspaceStore(), send = useSaveScopedSettings();
  type Asked = WorkspaceChange & { over: ScopedSettingsResult["settings"]; session: ReturnType<typeof captureReadBoundary> };
  const save = useMutation({
    scope: { id: "workspace-settings" },
    meta: { waitsToSend: true },
    mutationFn: async ({ values, reason, over, session }: Asked) => {
      const { info } = store.getState();
      const now = await client.fetchQuery(scopedRead(info.root, null, scopedMark(info, null)));
      const kept = (Object.keys(values) as ScopedSettingKey[]).every(key => now.settings[key]?.effective === over[key]?.effective);
      if (!kept || session && !sameReadSession(client, session)) throw new ApiError(() => i18n.t("panels:settings.personal.issue.conflict"), "conflict", "reread");
      return send({ project: null, expectedRevision: now.revision, values, reason }, crypto.randomUUID());
    },
    // Refused for a change made elsewhere: what is shown is read again.
    onError: () => void client.invalidateQueries({ queryKey: scopedKey(store.getState().info.root, null) }),
  });
  const mutate = (change: WorkspaceChange, options?: { onSuccess?: () => void }) =>
    save.mutate({ ...change, over: shown!.settings, session: captureReadBoundary(client) }, options);
  return { ...save, mutate };
}

/** A limit as typed, or null when the text is not a value the setting takes. */
export function readScopedLimit(key: ScopedLimitKey, text: string): number | null {
  if (text.trim() === "") return null;
  const parsed = scopedSetting(key).value.safeParse(Number(text));
  return parsed.success ? parsed.data : null;
}
