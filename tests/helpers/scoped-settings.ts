import type { ScopedSettingChanges } from '@alpacawork/contract';
import { resolveScopedSettings, writeScopedSettings } from '@alpacawork/backend/test-dist/control/scoped-settings.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';

/**
 * Saves settings a project can decide for itself, as the workspace (no project) or as one project (its P ID),
 * through the same owner the screen and the CLI use. The control database must already exist.
 */
export function setScopedSettings(root: string, changes: ScopedSettingChanges, project: string | null = null): void {
  withControlWrite(root, (_tx, db) => {
    const uuid = project === null ? null
      : String(db.prepare("SELECT id FROM tasks WHERE external_id=? AND kind='project'").get(project)!.id);
    writeScopedSettings(db, { project, expectedRevision: resolveScopedSettings(db, uuid).revision, changes,
      reason: null, actor: { kind: 'system' }, at: new Date().toISOString() });
  });
}
