import type { DatabaseSync } from 'node:sqlite';
import { agentSettingShapeSchema, settingAdapter } from '@alpacawork/contract/agent-settings';
import { parseConfig } from '../config.js';

export const PLACEMENT_ADAPTERS_MIGRATION = 'placement-adapters-v1';

/** A historical launch is stronger evidence than the currently configured profile.
 * An unused placement's choices still refer to its configured profile. */
export function migratePlacementAdapters(db: DatabaseSync, config: Buffer | null): void {
  const rows = db.prepare(`SELECT l.id, p.id AS placement, p.profile_key FROM task_log l
    LEFT JOIN placements p ON p.id = json_extract(l.entry, '$.placementId')
    WHERE json_type(l.entry, '$.launchValues') = 'object' AND json_type(l.entry, '$.launchAdapter') IS NULL`).all();
  if (!rows.length) return;
  const agents = config ? parseConfig(new TextDecoder('utf-8', { fatal: true }).decode(config)).values.agents : undefined;
  const settings = agents && typeof agents === 'object' ? agents as Record<string, unknown> : {};
  const launches = db.prepare(`SELECT DISTINCT json_extract(r.record, '$.launch.adapter') AS adapter
    FROM runs r WHERE r.placement_id = ? AND json_extract(r.record, '$.agent') = ?`);
  const update = db.prepare(`UPDATE task_log SET entry = json_set(entry, '$.launchAdapter', ?) WHERE id = ?`);
  for (const { id, placement, profile_key } of rows) {
    let adapter: string | null = null;
    if (typeof placement === 'string' && typeof profile_key === 'string') {
      const recorded = launches.all(placement, profile_key);
      if (recorded.length) {
        if (recorded.length === 1 && typeof recorded[0]?.adapter === 'string') adapter = recorded[0].adapter;
      } else if (Object.hasOwn(settings, profile_key)) {
        const setting = agentSettingShapeSchema.safeParse(settings[profile_key]);
        if (setting.success) adapter = settingAdapter(profile_key, setting.data);
      }
    }
    update.run(adapter, String(id));
  }
}
