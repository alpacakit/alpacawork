import type { DatabaseSync } from 'node:sqlite';

export type AutomationStatsDelta = { calls?: number; durationMs?: number; tokens?: number };

/**
 * Advance an automation's canonical cumulative counters inside the caller's write transaction.
 * Accepting either internal UUID or external ID (`A1`) keeps every write site on one authoritative update.
 */
export function addAutomationStats(
  db: DatabaseSync,
  target: { uuid: string } | { externalId: string },
  delta: AutomationStatsDelta,
): void {
  const calls = Math.max(0, Math.trunc(delta.calls ?? 0));
  const durationMs = Math.max(0, Math.trunc(delta.durationMs ?? 0));
  const tokens = Math.max(0, Math.trunc(delta.tokens ?? 0));
  if (calls === 0 && durationMs === 0 && tokens === 0) return;
  const column = 'uuid' in target ? 'id' : 'external_id';
  const value = 'uuid' in target ? target.uuid : target.externalId;
  db.prepare(
    `UPDATE automations
     SET total_calls = total_calls + ?,
         total_duration_ms = total_duration_ms + ?,
         total_tokens = total_tokens + ?
     WHERE ${column} = ?`,
  ).run(calls, durationMs, tokens, value);
}
