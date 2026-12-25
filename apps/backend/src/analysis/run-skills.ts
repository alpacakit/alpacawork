import type { DatabaseSync } from 'node:sqlite';
import { RUN_STATE, runFolder, runNumber } from '@alpacawork/contract/run';
import { faultReason } from '@alpacawork/core';
import { controlRoot } from '@alpacawork/db';
import { TALLY_VERSION } from '../agents/adapters/tally.js';
import { readRunTallyObservation, type RunTallyObservation } from './tally-file.js';
import { tallyEligible, tallyStartedAtMs, tallyUnfinished } from './tally-scope.js';

/** A derived index of the exact same completed tallies that analysis receives. */
export function saveRunSkills(db: DatabaseSync, batch: readonly RunTallyObservation[], since: number): void {
  const save = db.prepare(`INSERT INTO analysis_run_skills(run_id,parser_version,state,names,observed_at)
    SELECT id,?,?,?,? FROM runs WHERE id=? AND ${tallyEligible}
    ON CONFLICT(run_id) DO UPDATE SET parser_version=excluded.parser_version,state=excluded.state,names=excluded.names,
      observed_at=excluded.observed_at
    WHERE (analysis_run_skills.parser_version,analysis_run_skills.state,analysis_run_skills.names)
      IS NOT (excluded.parser_version,excluded.state,excluded.names)`);
  for (const { id, tally, observedAt } of batch)
    save.run(tally.v, tally.state, JSON.stringify(Object.keys(tally.skills).sort()), observedAt, runNumber(id), since);
}

/** Reads the skills a Run read from the saved index, which is whole right after a start; null when its record does not tell. */
export function savedSkills(db: DatabaseSync): (run: string) => readonly string[] | null {
  const saved = db.prepare("SELECT names FROM analysis_run_skills WHERE run_id=? AND parser_version=? AND state<>'unsupported'");
  return run => {
    const row = saved.get(runNumber(run), TALLY_VERSION);
    return row ? JSON.parse(String(row.names)) as string[] : null;
  };
}

export type SkillMatch = 'match' | 'miss' | 'pending' | 'unavailable';

function readSkillEvidence(db: DatabaseSync, tasks: readonly string[], latest: number, since: number | null) {
  return db.prepare(`SELECT r.id,r.task_id,r.started,r.unfinished,r.collectible,s.state AS tally_state,s.names,s.observed_at FROM (
      SELECT id,task_id,${tallyStartedAtMs} AS started,(${tallyUnfinished}) AS unfinished,
        ((${tallyUnfinished} AND ${tallyStartedAtMs}>=?) OR (${tallyEligible})) AS collectible
      FROM runs WHERE task_id IN (SELECT value FROM json_each(?)) AND ${tallyStartedAtMs}<=? AND state<>?
        AND NOT (json_extract(record,'$.pids.agent') IS NULL AND (
          (state=? AND json_extract(record,'$.reason') IS 'launch') OR
          (state=? AND json_extract(record,'$.reason') IS 'stopped')
        ))
    ) r LEFT JOIN analysis_run_skills s ON s.run_id=r.id AND s.parser_version=?`)
    .all(since, since, JSON.stringify(tasks), latest, RUN_STATE.joined, RUN_STATE.failed, RUN_STATE.cancelled, TALLY_VERSION);
}
type SkillRow = ReturnType<typeof readSkillEvidence>[number];

/** A Run begun before this event contributes once it finishes. Process evidence can arrive after a report. */
function matchSkillEvidence(db: DatabaseSync, rows: readonly SkillRow[], at: number, names: ReadonlySet<string>, deadline: number): SkillMatch {
  const root = controlRoot(db);
  let pending = false, incomplete = false;
  for (const row of rows) {
    if (Number(row.started) > at) continue;
    let state = row.tally_state, observedAt = row.observed_at;
    let used = row.names === null ? [] : JSON.parse(String(row.names)) as string[];
    // The tally file is published before the parent receives the worker's batch. Read it during that gap,
    // including on restart, so expiry cannot race an index write that has not happened yet.
    if (state === null && row.collectible === 1 && row.unfinished === 0 && root !== undefined) {
      try {
        const evidence = readRunTallyObservation(runFolder(root, `R${row.id}`));
        if (evidence) {
          ({ observedAt } = evidence);
          state = evidence.tally.state;
          used = Object.keys(evidence.tally.skills);
        }
      } catch (error) {
        if (faultReason(error).kind !== 'system_error') throw error;
        // Leave this Run undecided until the deadline. The tally worker reports its read fault.
      }
    }
    if (observedAt !== null && Number(observedAt) > deadline) {
      incomplete = true;
      continue;
    }
    if (used.some(name => names.has(name))) return 'match';
    if (state === null && row.collectible === 1) pending = true;
    else if (state !== 'complete') incomplete = true;
  }
  return pending ? 'pending' : incomplete ? 'unavailable' : 'miss';
}

export function matchTaskSkills(db: DatabaseSync, task: string, at: string, since: number | null,
  wanted: readonly string[], deadline: number): SkillMatch {
  const time = Date.parse(at);
  return matchSkillEvidence(db, readSkillEvidence(db, [task], time, since), time, new Set(wanted), deadline);
}

export function tasksWithSkillsAt<T extends { task: { id: string }; at: string }>(db: DatabaseSync, events: readonly T[], since: number | null,
  wanted: readonly string[], delayMs: number): T[] {
  if (!events.length) return [];
  const names = new Set(wanted), times = events.map(event => Date.parse(event.at));
  const ids = [...new Set(events.map(event => event.task.id))];
  const evidence = new Map<string, SkillRow[]>();
  for (const row of readSkillEvidence(db, ids, Math.max(...times), since)) {
    const id = String(row.task_id), rows = evidence.get(id) ?? [];
    rows.push(row);
    evidence.set(id, rows);
  }
  return events.filter((event, index) => {
    const at = times[index]!;
    return matchSkillEvidence(db, evidence.get(event.task.id) ?? [], at, names, at + delayMs) === 'match';
  });
}
