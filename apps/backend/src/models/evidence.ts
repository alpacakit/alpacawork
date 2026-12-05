import type { DatabaseSync } from 'node:sqlite';
import { modelSelectionSchema, type ModelSelection, type RequestStage } from '@alpacawork/contract';
import { runFolder, runRecordSchema, type RunRecord } from '@alpacawork/contract/run';
import type { TaskLog } from '@alpacawork/raw';
import { canJudgeAnswer } from '@alpacawork/raw/questions';
import { isResultReport } from '../control/result-decisions.js';
import { readRunTally } from '../analysis/tally-file.js';
import { observedModel, pricedTokens, type ModelRung } from './ladder.js';
import { MODEL_SELECTION, type StageEvidence, type Verdict } from './selection.js';
import type { CatalogVersion } from './catalog.js';

export const AREAS = ['ui', 'logic', 'data', 'docs', 'ops', 'other'] as const;
type Area = typeof AREAS[number];

export function modelWorkArea(paths: readonly string[]): Area {
  const counts: Record<Area, number> = { ui: 0, logic: 0, data: 0, docs: 0, ops: 0, other: 0 };
  for (const path of new Set(paths)) {
    const pieces = path.toLowerCase().split(/[\\/]/);
    const file = pieces.pop() ?? '';
    const area = /\.(tsx|css)$/.test(file) || pieces.includes('web') || pieces.includes('ui') ? 'ui' :
      file.endsWith('.sql') || pieces.includes('migrations') ? 'data' :
      file.endsWith('.md') || pieces.includes('docs') ? 'docs' :
      /^dockerfile(\.|$)/.test(file) || /\.ya?ml$/.test(file) || pieces.includes('.github') || pieces.includes('scripts') ? 'ops' :
      /\.(ts|jsx?|mjs|cjs|py|rb|rs|go|java|kt|swift|c|h|cpp|cs|php|lua|sh)$/.test(file) ? 'logic' : 'other';
    counts[area]++;
  }
  return AREAS.reduce<Area>((first, area) => counts[area] > counts[first] ? area : first, 'other');
}

export function resultVerdict(code: string, cause: string | null, actor: string): Verdict | null {
  if (code === 'adopted') return { score: 1, weight: 1 };
  if (cause !== 'shortfall' && cause !== 'misread' && cause !== 'other') return null;
  if (code === 'fix') return { score: 0.5, weight: 1 };
  if (code === 'redo' || code === 'dropped') return { score: 0, weight: code === 'redo' && actor === 'user' ? 2 : 1 };
  return null;
}

type Job = {
  id: string; task: string; at: string; placement: string; row: number; next: number | null;
  choice: ModelSelection; stage: RequestStage;
};
type JobResult = { run: RunRecord; log: string | null; question: string | null; explicit: boolean };
type Observation = { verdict: Verdict | null; pending: boolean };

const choiceModel = "json_extract(q.model_selection,'$.model')";
const choiceEffort = "json_extract(q.model_selection,'$.effort')";
const choiceReason = "json_extract(q.model_selection,'$.reason')";
const userDecision = "actor_kind='user' OR (actor_kind='coordinator' AND json_type(actor_context,'$.quote')='text')";
const nextOnPlacement = `SELECT n.rowid FROM requests n WHERE n.placement_id=q.placement_id
  AND n.rowid>q.rowid AND n.model_selection IS NOT NULL
  AND json_extract(n.model_selection,'$.model') IS NOT NULL AND n.delivery_state<>'aborted'`;

/** Jobs derive from the admitted Request, its placement interval and the first result in that interval. */
export class ModelEvidence {
  constructor(private readonly root: string, private readonly db: DatabaseSync, private readonly project: string | null = null) {}

  private jobs(stage: RequestStage, options: { rung?: ModelRung; trial?: true; limit?: number } = {}): Iterable<Job> {
    const { rung, trial, limit } = options;
    const projectFilter = this.project === null ? '' :
      'AND t.project_task_id=(SELECT id FROM tasks WHERE external_id=?)';
    const rows = this.db.prepare(`SELECT q.rowid AS row,q.id,q.stage,q.placement_id,q.task_id,q.submitted_at,q.model_selection,
      (${nextOnPlacement} ORDER BY n.rowid LIMIT 1) AS next
      FROM requests q JOIN tasks t ON t.external_id=q.task_id
      WHERE q.stage=? AND q.model_selection IS NOT NULL AND q.delivery_state<>'aborted' ${projectFilter}
      ${rung ? `AND ${choiceModel}=? AND ${choiceEffort}=? AND EXISTS (
        SELECT 1 FROM result_decisions d JOIN runs r ON r.id=CAST(substr(d.subject_run_id,2) AS INTEGER)
        WHERE d.task_id=q.task_id AND d.at>=q.submitted_at AND r.placement_id=q.placement_id
          AND d.code NOT IN ('continue','later'))` : ''}
      ${trial ? `AND ${choiceReason}='trial' AND NOT EXISTS (${nextOnPlacement})
        AND EXISTS (SELECT 1 FROM placements p WHERE p.id=q.placement_id AND p.ended_at IS NULL)` : ''}
      ORDER BY q.submitted_at DESC,q.rowid DESC ${limit === undefined ? '' : 'LIMIT ?'}`).iterate(stage,
      ...(this.project === null ? [] : [this.project]), ...(rung ? [rung.model, rung.effort] : []), ...(limit === undefined ? [] : [limit]));
    return (function* () {
      for (const row of rows) yield {
        id: String(row.id), task: String(row.task_id), at: String(row.submitted_at), placement: String(row.placement_id),
        row: Number(row.row), next: row.next === null ? null : Number(row.next), stage,
        choice: modelSelectionSchema.parse(JSON.parse(String(row.model_selection))),
      };
    })();
  }

  private firstResult(job: Job): JobResult | null {
    const until = job.next ?? Number.MAX_SAFE_INTEGER;
    const candidates = this.db.prepare(`SELECT r.record,result.log,result.entry,q.ai_explicit FROM (
        SELECT v.boundary_run_id AS run,NULL AS log,v.created_at AS at,NULL AS ordinal,NULL AS entry
          FROM returns v WHERE v.request_id=? AND v.outcome IN ('succeeded','needs_review')
        UNION ALL
        SELECT 'R' || r.id,l.id,l.at,l.ordinal,l.entry FROM runs r
          JOIN requests q ON q.id=r.request_id
          JOIN task_log l ON json_extract(l.entry,'$.runId')='R' || r.id
          WHERE r.placement_id=? AND q.rowid>=? AND q.rowid<? AND q.delivery_state<>'aborted'
            AND (l.kind='asked' OR (l.kind='reported' AND json_extract(l.entry,'$.toState') IN ('waiting','done')))
      ) result JOIN runs r ON r.id=CAST(substr(result.run,2) AS INTEGER) JOIN requests q ON q.id=r.request_id
      WHERE r.placement_id=? AND q.rowid>=? AND q.rowid<? ORDER BY result.at,result.ordinal IS NULL,result.ordinal`)
      .iterate(job.id, job.placement, job.row, until, job.placement, job.row, until);
    for (const row of candidates) {
      const entry = typeof row.entry === 'string' ? JSON.parse(row.entry) as TaskLog : null;
      const question = entry?.kind === 'asked' && canJudgeAnswer(entry.runId, entry.decide ?? []) ? entry.id : null;
      if (entry && question === null && !isResultReport(entry)) continue;
      return { run: runRecordSchema.parse(JSON.parse(String(row.record))), log: question === null ? row.log as string | null : null, question,
        explicit: row.ai_explicit === 1 };
    }
    return null;
  }

  private decisions(result: JobResult) {
    return this.db.prepare(`SELECT code,cause,${userDecision} AS user_decision
      FROM result_decisions WHERE subject_request_id=? AND subject_run_id=? AND subject_log_id IS ? AND question_id IS ?
        AND code NOT IN ('continue','later')
      ORDER BY user_decision DESC,at,id LIMIT 1`).get(result.run.requestId, result.run.id, result.log, result.question);
  }

  private observation(job: Job, result: JobResult | null): Observation {
    if (job.choice.model === null) return { verdict: null, pending: false };
    if (!result) {
      const open = job.next === null && this.db.prepare(`SELECT 1 FROM runs r JOIN requests q ON q.id=r.request_id
        WHERE r.placement_id=? AND q.rowid>=? AND q.delivery_state<>'aborted'
          AND r.state IN ('queued','running','needs_review') LIMIT 1`).get(job.placement, job.row);
      return { verdict: null, pending: !!open };
    }
    const decision = this.decisions(result);
    const { run } = result;
    const start = this.db.prepare('SELECT record FROM runs WHERE request_id=? AND attempt=0').get(job.id);
    if (!start || result.explicit) return { verdict: null, pending: false };
    const launch = runRecordSchema.parse(JSON.parse(String(start.record)));
    const configured = run.launch.values.model ?? null;
    const actual = observedModel(this.root, Number(run.id.slice(1)), configured);
    const expected = job.choice.model;
    const same = run.agent === launch.agent && configured === (launch.launch.values.model ?? null) &&
      run.launch.values.effort === job.choice.effort && run.launch.values.fast === launch.launch.values.fast &&
      (actual === expected || actual === expected.slice(expected.indexOf('/') + 1));
    if (!decision) return { verdict: null, pending: job.next === null };
    return { verdict: same ? resultVerdict(String(decision.code), decision.cause as string | null, decision.user_decision === 1 ? 'user' : 'agent') : null,
      pending: false };
  }

  stage(stage: RequestStage, ladder: readonly ModelRung[]): StageEvidence {
    const known = new Map<string, Observation>();
    const observe = (job: Job) => {
      const observation = known.get(job.id) ?? this.observation(job, this.firstResult(job));
      known.set(job.id, observation);
      return observation;
    };
    const verdicts = ladder.map(rung => {
      const decisions: Verdict[] = [];
      for (const job of this.jobs(stage, { rung })) {
        const verdict = observe(job).verdict;
        if (verdict) decisions.push(verdict);
        if (decisions.length === MODEL_SELECTION.window) break;
      }
      return decisions;
    });
    const recent = [...this.jobs(stage, { limit: MODEL_SELECTION.passesBeforeTrial })].map(job => ({
      rung: rungOf(ladder, job.choice), trial: job.choice.reason === 'trial',
      verdict: observe(job).verdict,
    }));
    let pendingTrial = false;
    for (const job of this.jobs(stage, { trial: true })) {
      if (observe(job).pending) { pendingTrial = true; break; }
    }
    return { verdicts, recent, pendingTrial };
  }

  history(stage: RequestStage, catalogs: readonly CatalogVersion[], includeChanges: boolean, ladder: readonly ModelRung[]) {
    const latestByRung = ladder.map((): Verdict[] => []);
    const recent: StageEvidence['recent'][number][] = [];
    const areas = new Map<Area, Verdict[]>(AREAS.map(area => [area, []]));
    let pendingTrial = false, jobs = 0, pending = 0, fixes = 0, redos = 0, cost = 0, pricedJobs = 0, elapsedMs = 0, acceptedJobs = 0;
    const selections: { request: string; at: string; model: string; effort: string | null; reason: ModelSelection['reason'] }[] = [];
    for (const job of this.jobs(stage)) {
      const result = this.firstResult(job);
      const observation = this.observation(job, result);
      const rung = rungOf(ladder, job.choice);
      const { verdict } = observation;
      if (recent.length < MODEL_SELECTION.passesBeforeTrial) recent.push({ rung, trial: job.choice.reason === 'trial', verdict });
      if (job.choice.model === null) continue;
      jobs++;
      if (observation.pending) {
        pending++;
        pendingTrial ||= job.choice.reason === 'trial';
      }
      if (includeChanges && (job.choice.reason === 'current' || job.choice.reason === 'starting_point' || job.choice.reason === 'review'))
        selections.push({ request: job.id, at: job.at, model: job.choice.model, effort: job.choice.effort, reason: job.choice.reason });
      if (verdict && rung >= 0 && latestByRung[rung]!.length < MODEL_SELECTION.window) latestByRung[rung]!.push(verdict);
      if (!result) continue;
      const { first, accepted, price, files, counts } = this.work(job, catalogs);
      if (verdict) areas.get(modelWorkArea(files))!.push(verdict);
      if (first !== null && accepted !== null) {
        acceptedJobs++;
        elapsedMs += Math.max(0, Date.parse(accepted) - first);
        if (price !== null) { cost += price; pricedJobs++; }
      }
      fixes += Number(counts.fixes);
      redos += Number(counts.redos);
    }
    const changes = selections.reverse().flatMap((selection, index) => {
      const before = selections[index - 1];
      if (!before || before.model === selection.model && before.effort === selection.effort) return [];
      return [{ before: { model: before.model, effort: before.effort }, ...selection }];
    });
    return { evidence: { verdicts: latestByRung, recent, pendingTrial }, areas, changes, jobs, pending, fixes, redos, cost, pricedJobs, elapsedMs, acceptedJobs };
  }

  /** Count reviews and fixes in the same tasks and period, including reviews placed on a separate Run. */
  reviewChecks() {
    const row = this.db.prepare(`WITH selected AS (
      SELECT t.id,t.external_id,min(q.submitted_at) AS since FROM requests q JOIN tasks t ON t.external_id=q.task_id
      WHERE q.model_selection IS NOT NULL AND ${choiceModel} IS NOT NULL AND q.delivery_state<>'aborted'
        AND (? IS NULL OR t.project_task_id=(SELECT id FROM tasks WHERE external_id=?)) GROUP BY t.id
    ) SELECT min(since) AS since,
      sum((SELECT count(*) FROM checklist_events e WHERE e.task_id=selected.id AND e.kind='ng' AND e.at>=selected.since)) AS ng,
      sum((SELECT count(*) FROM result_decisions d WHERE d.task_id=selected.external_id AND d.code='fix' AND d.at>=selected.since)) AS fixes
    FROM selected`).get(this.project, this.project)!;
    return { since: row.since as string | null, checklistNg: Number(row.ng), fixes: Number(row.fixes) };
  }

  private work(job: Job, catalogs: readonly CatalogVersion[]) {
    const runs = this.db.prepare(`SELECT r.record FROM runs r JOIN requests q ON q.id=r.request_id
      WHERE r.placement_id=? AND q.rowid>=? AND q.rowid<? AND q.delivery_state<>'aborted' ORDER BY r.id`)
      .all(job.placement, job.row, job.next ?? Number.MAX_SAFE_INTEGER)
      .map(row => runRecordSchema.parse(JSON.parse(String(row.record))));
    // Each result uses the same precedence as the learning verdict. Later results can still pass after rework.
    const counts = this.db.prepare(`WITH decisions AS (
      SELECT code,at,row_number() OVER (PARTITION BY subject_run_id,subject_log_id,question_id
        ORDER BY (${userDecision}) DESC,at,id) AS priority
      FROM result_decisions WHERE task_id=? AND subject_run_id IN (SELECT value FROM json_each(?))
        AND code NOT IN ('continue','later')
    ) SELECT min(at) FILTER (WHERE code='adopted' AND priority=1) AS accepted,
      sum(code='fix') AS fixes,sum(code='redo') AS redos FROM decisions`)
      .get(job.task, JSON.stringify(runs.map(run => run.id)))!;
    const accepted = counts.accepted as string | null;
    let first: number | null = null, price: number | null = 0;
    const files: string[] = [];
    const newestFirst = [...catalogs].reverse();
    for (const run of runs) {
      const tally = readRunTally(runFolder(this.root, run.id));
      files.push(...(tally?.produced.files ?? []).map(file => file.path));
      if (!accepted || !run.started_at || run.started_at > accepted) continue;
      const started = Date.parse(run.started_at);
      first = Math.min(first ?? started, started);
      const model = tally?.model ?? run.launch.values.model;
      const tokens = run.usage?.includesEarlier ? null : run.usage?.run;
      const catalog = newestFirst.find(version => version.fetchedAt <= run.started_at!);
      const candidates = catalog?.models.filter(entry => entry.id === model || entry.id.slice(entry.id.indexOf('/') + 1) === model);
      const amount = run.ended_at && run.ended_at <= accepted && tokens && candidates?.length === 1 ? pricedTokens(candidates[0]!.cost,
        { input: tokens.input, output: tokens.output, cache_read: tokens.cacheRead, cache_write: tokens.cacheWrite }) : null;
      if (price !== null) price = amount === null ? null : price + amount;
    }
    return { first, accepted, price, files, counts };
  }
}

const rungOf = (ladder: readonly ModelRung[], choice: ModelSelection) =>
  ladder.findIndex(rung => rung.model === choice.model && rung.effort === choice.effort);
