import type { DatabaseSync } from 'node:sqlite';
import { CONFIGURED_MODEL_EVIDENCE_DAYS, MODEL_SELECTION, modelSelectionSchema, type ModelSelection, type RequestStage } from '@alpacawork/contract';
import { runFolder, runRecordSchema, type RunRecord } from '@alpacawork/contract/run';
import type { TaskLog } from '@alpacawork/raw';
import { canJudgeAnswer } from '@alpacawork/raw/questions';
import { isResultReport } from '../control/result-decisions.js';
import { returnIdOf } from '../control/return-rules.js';
import { readRunTally } from '../analysis/tally-file.js';
import { pricedTokens, runModel, type ModelRung } from './ladder.js';
import { modelProjectIds } from './project.js';
import type { StageEvidence, Verdict } from './selection.js';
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
  choice: ModelSelection; active: boolean;
};
type JobResult = { run: RunRecord; log: string | null; question: string | null; explicit: boolean };
type Setting = Pick<ModelSelection, 'model' | 'effort'>;
type EvidenceRung = Pick<ModelRung, 'model' | 'values'> & { effort: string | null; configuredOnly?: boolean };
type Judged = { job: Job; verdict: Verdict };
type Observation = { setting: Setting; verdict: Verdict | null; pending: boolean };

const choiceModel = "json_extract(q.model_selection,'$.model')";
const choiceEffort = "json_extract(q.model_selection,'$.effort')";
const choiceReason = "json_extract(q.model_selection,'$.reason')";
const userDecision = "actor_kind='user' OR (actor_kind='coordinator' AND json_type(actor_context,'$.quote')='text')";
const settled = "d.code NOT IN ('continue','later')";
const nextOnPlacement = `SELECT n.rowid FROM requests n WHERE n.placement_id=q.placement_id
  AND n.rowid>q.rowid AND n.model_selection IS NOT NULL AND n.delivery_state<>'aborted'`;
const openTask = "t.lifecycle='active' AND t.base_state NOT IN ('done','stopped') AND p.ended_at IS NULL";
const terminalLog = `SELECT 1 FROM task_log l WHERE l.task_id=t.id AND l.at>=q.submitted_at
  AND json_extract(l.entry,'$.toState') IN ('done','stopped')`;
const settledWork = `SELECT 1 FROM result_decisions d JOIN runs r ON r.id=CAST(substr(d.subject_run_id,2) AS INTEGER)
  JOIN requests work ON work.id=r.request_id
  WHERE d.task_id=q.task_id AND d.at>=q.submitted_at AND ${settled} AND r.placement_id=q.placement_id
    AND work.rowid>=q.rowid AND work.delivery_state<>'aborted'`;

/** Jobs derive from the admitted Request, its placement interval and the first result in that interval. */
export class ModelEvidence {
  private readonly projects: string;
  private readonly configuredSince = new Date(Date.now() - CONFIGURED_MODEL_EVIDENCE_DAYS * 86_400_000).toISOString();
  constructor(private readonly root: string, private readonly db: DatabaseSync, project: string) {
    this.projects = modelProjectIds(db, project);
  }

  private *jobs(stage: RequestStage, options: { rung?: EvidenceRung; trial?: 'latest' | 'open'; judged?: true; after?: Job } = {}): Iterable<Job> {
    const { rung, trial, judged, after } = options;
    const select = `SELECT q.rowid AS row,q.id,q.placement_id,q.task_id,q.submitted_at,q.model_selection,
      (${openTask}) AS active,
      (${nextOnPlacement} ORDER BY n.rowid LIMIT 1) AS next
      FROM requests q JOIN tasks t ON t.external_id=q.task_id JOIN placements p ON p.id=q.placement_id
      WHERE q.stage=? AND q.model_selection IS NOT NULL AND q.delivery_state<>'aborted'
        AND t.project_task_id IN (SELECT value FROM json_each(?))
      ${judged ? `AND EXISTS (
        SELECT 1 FROM result_decisions d JOIN runs r ON r.id=CAST(substr(d.subject_run_id,2) AS INTEGER)
        WHERE d.task_id=q.task_id AND d.at>=q.submitted_at AND r.placement_id=q.placement_id
          AND ${settled} AND d.origin<>'own_done')` : ''}
      ${trial ? `AND ${choiceReason}='trial'` : ''}
      ${trial === 'open' ? `AND ${openTask} AND NOT EXISTS (${nextOnPlacement})
        AND NOT EXISTS (${terminalLog}) AND NOT EXISTS (${settledWork})` : ''}
      ${after ? 'AND (q.submitted_at,q.rowid)>(?,?)' : ''}`;
    // The two arms allow SQLite to seek the stage/model/effort index for chosen rows and the null-model range
    // for ordinary launches. A configured row already has launch values in its first Run.
    const byRung = rung ? ` AND ${choiceModel}=? AND ${choiceEffort} IS ?
      UNION ALL ${select} AND ${choiceModel} IS NULL AND ${choiceEffort} IS NULL AND q.submitted_at>=? AND EXISTS (
        SELECT 1 FROM runs r WHERE r.request_id=q.id AND r.attempt=0
          AND json_extract(r.record,'$.launch.values.effort') IS ?
          AND json_extract(r.record,'$.launch.values.model') IN (?,?,?))` : '';
    const bound = [stage, this.projects, ...(after ? [after.at, after.row] : [])];
    const rows = this.db.prepare(`${select}${byRung}
      ORDER BY submitted_at DESC,row DESC ${trial === 'latest' ? 'LIMIT 1' : ''}`).iterate(...bound,
      ...(rung ? [rung.model, rung.effort, ...bound, this.configuredSince, rung.effort,
        rung.values.model ?? null, rung.model, rung.model.split('/').at(-1)!] : []));
    for (const row of rows) yield {
      id: String(row.id), task: String(row.task_id), at: String(row.submitted_at), placement: String(row.placement_id),
      row: Number(row.row), next: row.next === null ? null : Number(row.next), active: row.active === 1,
      choice: modelSelectionSchema.parse(JSON.parse(String(row.model_selection))),
    };
  }

  private firstResult(job: Job): JobResult | null {
    const until = job.next ?? Number.MAX_SAFE_INTEGER;
    const candidates = this.db.prepare(`SELECT r.record,result.log,result.entry,q.ai_explicit FROM (
        SELECT v.boundary_run_id AS run,NULL AS log,v.created_at AS at,NULL AS ordinal,NULL AS entry
          FROM returns v WHERE v.id=? AND v.outcome IN ('succeeded','needs_review')
        UNION ALL
        SELECT 'R' || r.id,l.id,l.at,l.ordinal,l.entry FROM runs r
          JOIN requests q ON q.id=r.request_id
          JOIN task_log l ON json_extract(l.entry,'$.runId')='R' || r.id
          WHERE r.placement_id=? AND q.rowid>=? AND q.rowid<? AND q.delivery_state<>'aborted'
            AND (l.kind='asked' OR (l.kind='reported' AND json_extract(l.entry,'$.toState') IN ('waiting','done')))
      ) result JOIN runs r ON r.id=CAST(substr(result.run,2) AS INTEGER) JOIN requests q ON q.id=r.request_id
      WHERE r.placement_id=? AND q.rowid>=? AND q.rowid<? ORDER BY result.at,result.ordinal IS NULL,result.ordinal`)
      .iterate(returnIdOf({ requestId: job.id }), job.placement, job.row, until, job.placement, job.row, until);
    for (const row of candidates) {
      const entry = typeof row.entry === 'string' ? JSON.parse(row.entry) as TaskLog : null;
      const question = entry?.kind === 'asked' && canJudgeAnswer(entry.runId, entry.decide ?? []) ? entry.id : null;
      if (entry && question === null && !isResultReport(entry)) continue;
      return { run: runRecordSchema.parse(JSON.parse(String(row.record))), log: question === null ? row.log as string | null : null, question,
        explicit: row.ai_explicit === 1 };
    }
    return null;
  }

  private decision(result: JobResult) {
    return this.db.prepare(`SELECT code,cause,${userDecision} AS user_decision
      FROM result_decisions d WHERE subject_request_id=? AND subject_run_id=? AND subject_log_id IS ? AND question_id IS ?
        AND ${settled} AND origin<>'own_done'
      ORDER BY user_decision DESC,at,id LIMIT 1`).get(result.run.requestId, result.run.id, result.log, result.question);
  }

  private pending(job: Job, result: JobResult | null): boolean {
    if (!job.active || job.next !== null) return false;
    if (!this.db.prepare(`SELECT 1 FROM requests q JOIN tasks t ON t.external_id=q.task_id
      WHERE q.id=? AND NOT EXISTS (${terminalLog}) AND NOT EXISTS (${settledWork})`).get(job.id)) return false;
    if (result) return true;
    return !!this.db.prepare(`SELECT 1 FROM runs r JOIN requests q ON q.id=r.request_id
      WHERE r.placement_id=? AND q.rowid>=? AND q.delivery_state<>'aborted'
        AND (r.state IN ('queued','running','needs_review') OR r.state='succeeded' AND r.result_state IN ('present','pending'))
      LIMIT 1`).get(job.placement, job.row);
  }

  private observation(job: Job, result: JobResult | null): Observation {
    const start = this.db.prepare('SELECT record FROM runs WHERE request_id=? AND attempt=0').get(job.id);
    const launch = start ? runRecordSchema.parse(JSON.parse(String(start.record))) : null;
    // The actual model of an ordinary launch is learned from its Run. Until the tally supplies an alias's
    // identity, the configured name is still useful in the report and cannot match a catalog rung.
    const model = job.choice.model ?? (launch && ((launch.ended_at && runModel(this.root, launch)) || launch.launch.values.model || null));
    const setting = { model, effort: job.choice.model === null ? launch?.launch.values.effort ?? null : job.choice.effort };
    const decision = result && this.decision(result);
    if (!result || !decision) return { setting, verdict: null, pending: this.pending(job, result) };
    const { run } = result;
    const same = launch && !result.explicit && model !== null && run.agent === launch.agent &&
      run.launch.values.model === launch.launch.values.model && (run.launch.values.effort ?? null) === setting.effort &&
      run.launch.values.fast === launch.launch.values.fast &&
      (runModel(this.root, run) ?? run.launch.values.model) === model;
    const verdict = same ? resultVerdict(String(decision.code), decision.cause as string | null, decision.user_decision === 1 ? 'user' : 'agent') : null;
    return { setting, verdict, pending: false };
  }

  stage(stage: RequestStage, ladder: readonly EvidenceRung[], detail?: (job: Job, result: JobResult | null, observation: Observation) => void) {
    const known = new Map<string, { result: JobResult | null; observation: Observation }>();
    const observe = (job: Job, remember = true) => {
      const prior = known.get(job.id);
      if (prior) return prior;
      const result = this.firstResult(job);
      const value = { result, observation: this.observation(job, result) };
      if (remember && known.size < 256) known.set(job.id, value);
      return value;
    };
    const windows = ladder.map(rung => {
      const decisions: Judged[] = [];
      for (const job of this.jobs(stage, { rung, judged: true })) {
        const { verdict, setting } = observe(job).observation;
        if (verdict && (sameSetting(setting, rung) || rung.configuredOnly &&
          setting.model === rung.values.model && setting.effort === rung.effort)) decisions.push({ job, verdict });
        if (decisions.length === MODEL_SELECTION.window) break;
      }
      return decisions;
    });
    const [lastTrial] = this.jobs(stage, { trial: 'latest' });
    let pendingTrial: Job | undefined;
    for (const job of this.jobs(stage, { trial: 'open' })) {
      if (observe(job).observation.pending) { pendingTrial = job; break; }
    }
    const recent: StageEvidence['recent'][number][] = [];
    for (const job of this.jobs(stage, { judged: true, after: lastTrial })) {
      const { verdict, setting } = observe(job).observation;
      if (verdict) recent.push({ rung: ladder.findIndex(rung => sameSetting(setting, rung)), verdict });
      if (recent.length === MODEL_SELECTION.passesBeforeTrial) break;
    }
    if (detail) for (const job of this.jobs(stage)) {
      const { result, observation } = observe(job, false);
      detail(job, result, observation);
    }
    const pendingModel = pendingTrial?.choice;
    return { verdicts: windows.map(window => window.map(({ verdict }) => verdict)), windows, recent,
      pendingTrial: pendingTrial !== undefined, pendingModel: pendingModel?.model == null ? null :
        { model: pendingModel.model, effort: pendingModel.effort } };
  }

  areas(window: readonly Judged[]) {
    const areas = new Map<Area, Verdict[]>();
    for (const { job, verdict } of window) {
      const paths = this.jobRuns(job).flatMap(run => readRunTally(runFolder(this.root, run.id))?.produced.files.map(file => file.path) ?? []);
      const area = modelWorkArea(paths);
      const results = areas.get(area) ?? [];
      results.push(verdict);
      areas.set(area, results);
    }
    return areas;
  }

  private jobRuns(job: Job) {
    return this.db.prepare(`SELECT r.record FROM runs r JOIN requests q ON q.id=r.request_id
      WHERE r.placement_id=? AND q.rowid>=? AND q.rowid<? AND q.delivery_state<>'aborted' ORDER BY r.id`)
      .all(job.placement, job.row, job.next ?? Number.MAX_SAFE_INTEGER)
      .map(row => runRecordSchema.parse(JSON.parse(String(row.record))));
  }

  history(stage: RequestStage, catalogs: readonly CatalogVersion[], includeChanges: boolean, ladder: readonly EvidenceRung[]) {
    const otherSettings = new Map<string, { model: string; effort: string | null; verdicts: Verdict[] }>();
    let jobs = 0, pending = 0, fixes = 0, redos = 0, cost = 0, pricedJobs = 0, elapsedMs = 0, acceptedJobs = 0;
    const selections: { request: string; at: string; model: string; effort: string | null; reason: ModelSelection['reason'] }[] = [];
    const evidence = this.stage(stage, ladder, (job, result, { verdict, pending: open, setting }) => {
      jobs++;
      if (open) pending++;
      const { model, effort } = setting;
      if (model !== null && !ladder.some(rung => sameSetting(setting, rung))) {
        const key = JSON.stringify([model, effort]);
        const bucket = otherSettings.get(key) ?? { model, effort, verdicts: [] };
        if (verdict && bucket.verdicts.length < MODEL_SELECTION.window) bucket.verdicts.push(verdict);
        otherSettings.set(key, bucket);
      }
      if (includeChanges && job.choice.model !== null && ['current', 'starting_point', 'review'].includes(job.choice.reason))
        selections.push({ request: job.id, at: job.at, model: job.choice.model, effort: job.choice.effort, reason: job.choice.reason });
      if (!result) return;
      const { first, accepted, price, counts } = this.work(job, catalogs);
      if (first !== null && accepted !== null) {
        acceptedJobs++;
        elapsedMs += Math.max(0, Date.parse(accepted) - first);
        if (price !== null) { cost += price; pricedJobs++; }
      }
      fixes += Number(counts.fixes);
      redos += Number(counts.redos);
    });
    const changes = selections.reverse().flatMap((selection, index) => {
      const before = selections[index - 1];
      if (!before || before.model === selection.model && before.effort === selection.effort) return [];
      return [{ before: { model: before.model, effort: before.effort }, ...selection }];
    });
    return { evidence, changes, otherSettings: [...otherSettings.values()], jobs, pending, fixes, redos, cost, pricedJobs, elapsedMs, acceptedJobs };
  }

  /** Count reviews and fixes in the same tasks and period, including reviews placed on a separate Run. */
  reviewChecks() {
    const row = this.db.prepare(`WITH selected AS (
      SELECT t.id,t.external_id,min(q.submitted_at) AS since FROM requests q JOIN tasks t ON t.external_id=q.task_id
      WHERE q.model_selection IS NOT NULL AND q.delivery_state<>'aborted'
        AND t.project_task_id IN (SELECT value FROM json_each(?)) GROUP BY t.id
    ) SELECT min(since) AS since,
      sum((SELECT count(*) FROM checklist_events e WHERE e.task_id=selected.id AND e.kind='ng' AND e.at>=selected.since)) AS ng,
      sum((SELECT count(*) FROM result_decisions d WHERE d.task_id=selected.external_id AND d.code='fix' AND d.at>=selected.since)) AS fixes
    FROM selected`).get(this.projects)!;
    return { since: row.since as string | null, checklistNg: Number(row.ng), fixes: Number(row.fixes) };
  }

  private work(job: Job, catalogs: readonly CatalogVersion[]) {
    const runs = this.jobRuns(job);
    // Each result uses the same precedence as the learning verdict. Later results can still pass after rework.
    const counts = this.db.prepare(`WITH decisions AS (
      SELECT code,at,row_number() OVER (PARTITION BY subject_run_id,subject_log_id,question_id
        ORDER BY (${userDecision}) DESC,at,id) AS priority
      FROM result_decisions WHERE task_id=? AND subject_run_id IN (SELECT value FROM json_each(?))
        AND code NOT IN ('continue','later') AND origin<>'own_done'
    ) SELECT min(at) FILTER (WHERE code='adopted' AND priority=1) AS accepted,
      sum(code='fix') AS fixes,sum(code='redo') AS redos FROM decisions`)
      .get(job.task, JSON.stringify(runs.map(run => run.id)))!;
    const accepted = counts.accepted as string | null;
    let first: number | null = null, price: number | null = 0;
    const newestFirst = [...catalogs].reverse();
    for (const run of runs) {
      if (!accepted || !run.started_at || run.started_at > accepted) continue;
      const tally = readRunTally(runFolder(this.root, run.id));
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
    return { first, accepted, price, counts };
  }
}

const sameSetting = (left: Setting, right: Setting) => left.model === right.model && left.effort === right.effort;
