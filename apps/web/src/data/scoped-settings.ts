import { queryOptions, type Mutation, type QueryClient, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { scopedSetting, scopedSettingDefaults, scopedSettingsResultSchema, type ScopedSettingChanges, type ScopedSettingKey,
  type ScopedSettingsResult, type ScopedSettingValue } from "@alpacawork/contract";
import { i18n } from "@alpacawork/i18n";
import { ApiError } from "./client";
import { workspaceWriteBasis } from "./connection";
import { useWorkspaceInfo } from "./queries";
import { captureReadBoundary, sameReadSession } from "./read-model";
import { api } from "./resources";
import type { WorkspaceInfo } from "./types";
import { useWorkspaceStore } from "./workspace-store";
import { useReloadHolds } from "@/features/update/reload-holds";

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
type WorkspaceSave = Mutation<ScopedSettingsResult, Error, AskedChange>;
/** What a value was chosen over: the one saved then, or the one an earlier save (`after`) was still to save. */
export type ChosenOver = { saved: ScopedSettingValue; after?: WorkspaceSave };
type AskedChange = WorkspaceChange & { over: Partial<Record<ScopedSettingKey, ChosenOver>>; session: ReturnType<typeof captureReadBoundary> };
const workspaceSaves = (root: string) => ({ mutationKey: ["workspace-settings", root], status: "pending" as const });
const waitingSaves = (client: QueryClient, root: string) => client.getMutationCache().findAll(workspaceSaves(root)) as unknown as WorkspaceSave[];

/** The one value a change chosen over this may replace: what the earlier save saves, or, once that failed, what that one was chosen over. */
export function replacedValue(key: ScopedSettingKey, { saved, after }: ChosenOver): ScopedSettingValue {
  if (!after) return saved;
  const { status, variables } = after.state;
  return status === "error" ? replacedValue(key, variables!.over[key]!) : variables!.values[key]!;
}
const refusedAsChanged = (save: WorkspaceSave | undefined) => save?.state.error instanceof ApiError && save.state.error.code === "conflict";

/**
 * The workspace's own value of each setting as the controls show it: the last one asked for whose save has not ended,
 * wherever it was asked, else the saved one.
 */
export function useWorkspaceValue(saved: ScopedSettingsResult | undefined) {
  const root = useWorkspaceInfo(info => info.root);
  const asked = useMutationState({ filters: workspaceSaves(root), select: ({ state }) => (state.variables as AskedChange).values });
  return <Key extends ScopedSettingKey>(key: Key) => (asked.filter(values => key in values).at(-1)?.[key]
    ?? saved?.settings[key]?.effective ?? scopedSettingDefaults[key]) as (typeof scopedSettingDefaults)[Key];
}
/** What a value chosen now is chosen over. */
export function useChosenOver(saved: ScopedSettingsResult | undefined) {
  const client = useQueryClient(), root = useWorkspaceInfo(info => info.root);
  return (key: ScopedSettingKey): ChosenOver => ({ saved: saved?.settings[key]?.effective ?? scopedSettingDefaults[key],
    after: waitingSaves(client, root).filter(({ state }) => key in state.variables!.values).at(-1) });
}

/**
 * Saves the workspace's own values, one save at a time in the order asked, wherever each was asked for. The saves not
 * ended are the one record of what is on its way (useWorkspaceValue). One asked for while the connection is being opened
 * is sent once that is there. It replaces the value it was chosen over and no other: made in another read session, or once
 * the value was changed elsewhere, it is refused, as is any chosen over it, and what is saved now is read.
 */
export function useSaveWorkspaceSettings(saved: ScopedSettingsResult | undefined) {
  const client = useQueryClient(), store = useWorkspaceStore(), send = useSaveScopedSettings();
  const root = useWorkspaceInfo(info => info.root), hold = useReloadHolds(state => state.hold);
  const chosenOver = useChosenOver(saved);
  const save = useMutation({
    mutationKey: workspaceSaves(root).mutationKey,
    scope: { id: "workspace-settings" },
    meta: { waitsToSend: true },
    mutationFn: async ({ values, reason, over, session }: AskedChange) => {
      const { info } = store.getState();
      const now = await client.fetchQuery(scopedRead(info.root, null, scopedMark(info, null)));
      const kept = (Object.keys(values) as ScopedSettingKey[]).every(key =>
        !refusedAsChanged(over[key]!.after) && replacedValue(key, over[key]!) === now.settings[key]!.effective);
      if (!kept || session && !sameReadSession(client, session)) throw new ApiError(() => i18n.t("panels:settings.personal.issue.conflict"), "conflict", "reread");
      return send({ project: null, expectedRevision: now.revision, values, reason }, crypto.randomUUID());
    },
    // Refused for a change made elsewhere: what is shown is read again.
    onError: () => void client.invalidateQueries({ queryKey: scopedKey(root, null) }),
    // This one still counts as it ends.
    onSettled: () => { if (client.isMutating(workspaceSaves(root)) <= 1) hold("workspace-settings", false); },
  });
  const mutate = (change: WorkspaceChange, options?: { onSuccess?: () => void; onError?: () => void }) => {
    const over = Object.fromEntries((Object.keys(change.values) as ScopedSettingKey[]).map(key => [key, chosenOver(key)]));
    // A reload would drop what still waits.
    hold("workspace-settings", true);
    save.mutate({ ...change, over, session: captureReadBoundary(client) }, options);
  };
  return { ...save, mutate };
}

/** A limit as typed, or null when the text is not a value the setting takes. */
export function readScopedLimit(key: ScopedLimitKey, text: string): number | null {
  if (text.trim() === "") return null;
  const parsed = scopedSetting(key).value.safeParse(Number(text));
  return parsed.success ? parsed.data : null;
}
