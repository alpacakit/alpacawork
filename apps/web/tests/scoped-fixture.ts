import { problemResponse } from "./problem";
import { SCOPED_SETTING_KEYS, scopedSettingDefaults, type ScopedSettingChanges, type ScopedSettingsResult } from "@alpacawork/contract";

/** `scoped-settings/get` for one scope whose own values are `own`; every other value is the product default. */
export function scopedAnswer(project: string | null, own: ScopedSettingChanges = {}, revision = 0): ScopedSettingsResult {
  const settings = Object.fromEntries(SCOPED_SETTING_KEYS.map((key) => {
    const setting = own[key] ?? null, fallback = scopedSettingDefaults[key];
    return [key, {
      setting, effective: setting ?? fallback,
      source: project && setting !== null ? { kind: "project", project } : { kind: "global" },
      inherited: project ? { value: fallback, source: { kind: "global" } } : null,
    }];
  }));
  return { project, revision, settings } as ScopedSettingsResult;
}

/**
 * The server's side of the settings a project can decide: answers `scoped-settings/get` and takes
 * `scoped-settings/set`, keeping each scope's own values and refusing a revision it no longer has. `reply` is undefined for any other URL.
 */
export function scopedServer() {
  const scopes = new Map<string, { own: ScopedSettingChanges; revision: number }>();
  const sets: { project?: string; expectedRevision: number; values: ScopedSettingChanges; reason?: string }[] = [];
  const scope = (project: string | null) => scopes.get(project ?? "") ?? { own: {}, revision: 0 };
  const respond = (project: string | null) => Response.json(scopedAnswer(project, scope(project).own, scope(project).revision));
  return {
    sets,
    reply(url: unknown, init?: RequestInit): Response | undefined {
      const at = new URL(String(url), "http://screen");
      if (at.pathname.endsWith("/api/commands/scoped-settings/get")) return respond(at.searchParams.get("project"));
      if (!at.pathname.endsWith("/api/commands/scoped-settings/set")) return undefined;
      const sent = JSON.parse(String(init?.body)) as (typeof sets)[number];
      const project = sent.project ?? null, was = scope(project);
      if (sent.expectedRevision !== was.revision) return problemResponse("conflict");
      sets.push(sent);
      scopes.set(project ?? "", { own: { ...was.own, ...sent.values }, revision: was.revision + 1 });
      return respond(project);
    },
  };
}
