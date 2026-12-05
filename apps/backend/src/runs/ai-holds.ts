/**
 * Which AIs every Run, the coordinator's and every Task's, leaves out for now: the one place a limit observed on any Run
 * is shared. A failed Run with a recognized cause holds its AI until the reported reset, or for an hour after it ended
 * when none was reported; a success of the same AI that started after that Run ended lifts it earlier. Launch failures hold nothing.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { AiRow } from '@alpacawork/contract';
import { runAvailabilitySchema, type RunAvailability } from '@alpacawork/contract/run-failure';

const DEFAULT_HOLD_MS = 3_600_000;

/** `model` is null when the cause holds every model of the agent (its account's limits). */
export type AiHold = { agent: string; model: string | null; until: number; availability: RunAvailability };
type Ai = { agent: string; model: string | null };

/** A model's own limit or capacity holds that model; any other cause holds the whole agent. */
const holdsModel = (cause: RunAvailability['cause']) => cause === 'model_limit' || cause === 'model_capacity';
const modelOf = (values: AiRow['values']) => typeof values.model === 'string' && values.model ? values.model : null;
const covers = (hold: Pick<AiHold, 'agent' | 'model'>, ai: Ai) =>
  hold.agent === ai.agent && (hold.model === null || hold.model === ai.model);

/** What a failure with this cause on this AI holds, until `until`. */
export const holdFor = (row: AiRow, availability: RunAvailability, until: number): AiHold =>
  ({ agent: row.agent, model: holdsModel(availability.cause) ? modelOf(row.values) : null, until, availability });

export function aiHolds(db: DatabaseSync, now: number): AiHold[] {
  const failures = db.prepare(`SELECT id, json_extract(record,'$.agent') AS agent, json_extract(record,'$.launch.values.model') AS model,
      json_extract(record,'$.availability') AS availability, unixepoch(json_extract(record,'$.ended_at'),'subsec') AS ended,
      coalesce(unixepoch(json_extract(record,'$.availability.resetsAt'),'subsec'),
        unixepoch(json_extract(record,'$.ended_at'),'subsec')+?) AS until
    FROM runs WHERE state='failed' AND json_extract(record,'$.availability') IS NOT NULL
      AND json_extract(record,'$.started_at') IS NOT NULL AND json_extract(record,'$.ended_at') IS NOT NULL
      AND json_extract(record,'$.reason')<>'launch' AND until>?`)
    .all(DEFAULT_HOLD_MS / 1000, now / 1000).map(row => {
      const availability = runAvailabilitySchema.parse(JSON.parse(String(row.availability)));
      return { id: Number(row.id), ended: Number(row.ended),
        hold: holdFor({ agent: String(row.agent), values: { model: row.model as string | null } }, availability, Number(row.until) * 1000) };
    });
  if (!failures.length) return [];
  // Only Runs admitted since the earliest failure are read: one admitted before it that started later does not lift it,
  // and that hold lasts until its time.
  const successes = db.prepare(`SELECT json_extract(record,'$.agent') AS agent, json_extract(record,'$.launch.values.model') AS model,
      unixepoch(json_extract(record,'$.started_at'),'subsec') AS started
    FROM runs WHERE id>=? AND state='succeeded'`).all(Math.min(...failures.map(failure => failure.id))).map(row => ({
    started: Number(row.started), ai: { agent: String(row.agent), model: modelOf({ model: row.model as string | null }) } }));
  // A success lifts a hold only when it started after the limit was seen: one already running then says nothing of it.
  return failures.filter(({ ended, hold }) => !successes.some(success => success.started >= ended && covers(hold, success.ai)))
    .map(({ hold }) => hold);
}

/** The hold that keeps this AI out now, if any; the longest when several do. */
export function heldAi(holds: readonly AiHold[], row: AiRow): AiHold | undefined {
  const ai = { agent: row.agent, model: modelOf(row.values) };
  return holds.filter(hold => covers(hold, ai)).sort((a, b) => b.until - a.until)[0];
}

/** The rows to try in order: those not held, or all of them when every one is held (a hold is only an estimate). */
export function rowsToTry<Row extends AiRow>(rows: readonly Row[], holds: readonly AiHold[]): Row[] {
  const free = rows.filter(row => !heldAi(holds, row));
  return free.length ? free : [...rows];
}

/** The rows after the given position in a Request's order, with their positions, as `rowsToTry` leaves them. */
export function laterRows(rows: readonly AiRow[], after: number, holds: readonly AiHold[]): { attempt: number; row: AiRow }[] {
  const later = rows.map((row, attempt) => ({ attempt, row, agent: row.agent, values: row.values })).slice(after + 1);
  return rowsToTry(later, holds).map(({ attempt, row }) => ({ attempt, row }));
}
