import type { ScopedSettingChanges } from '@alpacawork/contract';
import { resolveScopedSettings, writeScopedSettings } from '@alpacawork/backend/test-dist/control/scoped-settings.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { commandFetch } from './command-fetch.ts';

/**
 * Saves settings a project can decide for itself, as the workspace (no project) or as one project (its P ID),
 * through the same owner the screen and the CLI use. The control database must already exist.
 */
export function setScopedSettings(root: string, changes: ScopedSettingChanges, project: string | null = null): void {
  withControlWrite(root, (_tx, db) => {
    const uuid = project === null ? null
      : String(db.prepare("SELECT id FROM tasks WHERE external_id=? AND kind='project'").get(project)!.id);
    writeScopedSettings(db, { project, expectedRevision: resolveScopedSettings(db, uuid, []).revision, changes,
      reason: null, actor: { kind: 'system' }, at: new Date().toISOString() });
  });
}

/**
 * A save through the entry the screen uses, against the revision that scope has now. Answers the response: a caller
 * that may not save is refused there.
 */
export async function postScopedSettings(server: string, values: ScopedSettingChanges,
  options: { project?: string; reason?: string; headers?: Record<string, string> } = {}): Promise<Response> {
  const at = new URL('/api/commands/scoped-settings/get', server);
  if (options.project) at.searchParams.set('project', options.project);
  const { revision } = await (await commandFetch(at)).json() as { revision: number };
  return commandFetch(new URL('/api/commands/scoped-settings/set', server), {
    method: 'POST', headers: { 'content-type': 'application/json', ...options.headers },
    body: JSON.stringify({ ...(options.project ? { project: options.project } : {}), expectedRevision: revision, values,
      ...(options.reason === undefined ? {} : { reason: options.reason }) }),
  });
}
