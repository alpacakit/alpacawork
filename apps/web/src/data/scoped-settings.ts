import { useQuery, type QueryClient } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { scopedSetting, scopedSettingsResultSchema, type ScopedSettingChanges, type ScopedSettingKey,
  type ScopedSettingsResult } from "@alpacawork/contract";
import { workspaceWriteBasis } from "./connection";
import { useWorkspaceInfo } from "./queries";
import { api } from "./resources";

/** The keys of the settings a project can decide, by the kind of control each takes. */
export const SCOPED_PUSH_KEYS = ["push.review", "push.question", "push.followup", "push.done", "push.stopped"] as const satisfies readonly ScopedSettingKey[];
export const SCOPED_LIMIT_KEYS = ["limits.run_minutes", "limits.automatic_per_placement"] as const satisfies readonly ScopedSettingKey[];
export type ScopedLimitKey = typeof SCOPED_LIMIT_KEYS[number];

const scopedKey = (root: string, project: string | null) => ["scoped-settings", root, project] as const;

/**
 * The settings a project can decide, as one scope resolves them: workspace-wide (`null`) or one project's. Read again
 * whenever any scope's settings change, since a project's values follow the scopes above it.
 */
export function useScopedSettings(project: string | null, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const version = useWorkspaceInfo(info => info.automationsVersion);
  return useQuery<ScopedSettingsResult>({
    queryKey: [...scopedKey(root, project), version],
    enabled: enabled && !!root,
    staleTime: Infinity,
    placeholderData: (previous, query) => query?.queryKey[2] === project ? previous : undefined,
    queryFn: ({ signal }) => api.request(
      `${commandRoute("scoped-settings/get")}${project ? `?project=${encodeURIComponent(project)}` : ""}`, scopedSettingsResultSchema, signal),
  });
}

/** One save of a scope's settings against the revision they were read with; answers the scope as saved. */
export async function saveScopedSettings(client: QueryClient, root: string,
  input: { project: string | null; expectedRevision: number; values: ScopedSettingChanges; reason?: string }, opId: string) {
  const { project, reason, ...rest } = input;
  const answer = await api.request(commandRoute("scoped-settings/set"), scopedSettingsResultSchema, undefined,
    { ...rest, ...(project ? { project } : {}), ...(reason?.trim() ? { reason: reason.trim() } : {}) }, opId, workspaceWriteBasis());
  client.setQueriesData({ queryKey: scopedKey(root, project) }, () => answer);
  // The scopes under this one follow it, and an automation shows the approval it inherits.
  void client.invalidateQueries({ queryKey: ["scoped-settings", root] });
  void client.invalidateQueries({ queryKey: ["automation", root] });
  return answer;
}

/** A limit as typed, or null when the text is not a value the setting takes. */
export function readScopedLimit(key: ScopedLimitKey, text: string): number | null {
  if (text.trim() === "") return null;
  const parsed = scopedSetting(key).value.safeParse(Number(text));
  return parsed.success ? parsed.data : null;
}
