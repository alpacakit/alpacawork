/** Synthetic model choices and judged work. Launches are inert, including any Run held for the live card. */
import { closeSync, constants, openSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { stringify } from 'yaml';
import { tryLock, unlock } from '@alpacawork/core';
import { type AiRow, type ModelSelection, type RequestStage } from '@alpacawork/contract';
import { RUN_FILES, runFolder, runRecordSchema } from '@alpacawork/contract/run';
import { openControlDatabase, taskHash } from '@alpacawork/db';
import { storedTaskLogSchema, type TaskActor, type TaskLog } from '@alpacawork/raw/task-log-schema';
import { RunStore } from '@alpacawork/runs';
import { TALLY_VERSION, tallySchema } from '@alpacawork/backend/test-dist/agents/adapters/tally.js';
import { insertDecision } from '@alpacawork/backend/test-dist/control/result-decisions.js';
import { ModelCatalog, latestCatalog } from '@alpacawork/backend/test-dist/models/catalog.js';
import { fixtureAgentSetting, inertFixtureLaunch } from '../../tests/helpers/agent-stub.ts';
import { record } from '../../tests/runs-fixtures.ts';
import { copyWorkspace, createOriginal, profiles, removeWorkspace } from './fixture.ts';

const MINUTE = 60_000, DAY = 1_440 * MINUTE;
const iso = (time: number) => new Date(time).toISOString();
const human = { kind: 'human' } as const;
const coordinator = { kind: 'main', provider: 'codex', conversationId: 'model-ladder-scene' } as const;
const actor = (placementId: string) => ({ kind: 'placement' as const, placementId });
const opus = { agent: 'claude', model: 'claude-opus-5-5', name: 'opus', effort: 'high' } as const;
const medium = { ...opus, effort: 'medium' } as const;
const sonnet = { ...opus, model: 'claude-sonnet-5-5', name: 'sonnet' } as const;
const haiku = { ...opus, model: 'claude-haiku-5-5', name: 'haiku' } as const;
const sol = { agent: 'codex', model: 'gpt-6.2-sol', name: 'gpt-6.2-sol', effort: 'high' } as const;
const terra = { ...sol, model: 'gpt-6.1-terra', name: 'gpt-6.1-terra' } as const;
const luna = { ...sol, model: 'gpt-6-luna', name: 'gpt-6-luna' } as const;
type Model = typeof opus | typeof medium | typeof sonnet | typeof sol | typeof terra | typeof haiku | typeof luna;
const provider = (agent: Model['agent']) => agent === 'claude' ? 'anthropic' : 'openai';
const modelId = (model: Model) => `${provider(model.agent)}/${model.model}`;
const ai = (model: Model): AiRow => ({ agent: model.agent, values: { model: model.name, effort: model.effort } });
const files = ['apps/web/src/Receipt.tsx', 'apps/backend/src/billing.ts', 'docs/receipt.md'];

type DB = ReturnType<typeof openControlDatabase>;
type Task = { id: string; key: string; owner: string; ordinal: number; lastRun: string | null };
type Verdict = 'adopted' | 'fix' | 'redo' | 'dropped';
type Choice = { stage: RequestStage; reason: ModelSelection['reason']; evidence?: ModelSelection['evidence'] };
type Work = { title: string; model: Model; choice?: Choice; explicitStage?: RequestStage; verdict?: Verdict; continues?: boolean; running?: boolean };

async function seedCatalog(db: DB, now: number) {
  const entry = (model: Model, price: number) => [model.model, {
    id: model.model, cost: { input: price, output: 5 * price, cache_read: price / 10, cache_write: price * 1.25 },
    limit: { context: 200_000, output: 32_000 }, reasoning_options: [{ type: 'effort', values: ['medium', 'high'] }],
  }] as const;
  const catalog = (basePrice: number) => ({
    anthropic: { id: 'anthropic', models: Object.fromEntries([entry(opus, basePrice), entry(sonnet, 3), entry(haiku, 1)]) },
    openai: { id: 'openai', models: Object.fromEntries([entry(sol, 3), entry(terra, 2), entry(luna, 1)]) },
  });
  let time = now - 30 * DAY;
  const monitor = new ModelCatalog(action => action(db), async () => {
    const first = time < now - 25 * DAY;
    return Response.json(catalog(first ? 6 : 5), { headers: { etag: first ? '"fixture-1"' : '"fixture-2"' } });
  }, () => time);
  const ids = [opus, sonnet, sol, terra, haiku, luna].map(modelId);
  monitor.check(true, null, ids);
  await monitor.settled();
  time = now - 20 * DAY;
  monitor.check(true, latestCatalog(db), ids);
  await monitor.settled();
  const current = latestCatalog(db);
  if (!current || monitor.status().failure) throw new Error('Could not seed the synthetic catalog');
  return current.version;
}

function seedRecords(db: DB, root: string, now: number, catalogVersion: number, hold: boolean) {
  const project = db.prepare("SELECT id, external_id FROM tasks WHERE kind='project' LIMIT 1").get()!;
  const insertTask = db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,revision,created_at,updated_at)
    VALUES(?,'task',?,?,?,?,'active',?,0,1,1,?,?)`);
  const insertPlacement = db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at)
    VALUES(?,?,'fixture-agent','claude',1,1,?)`);
  const insertRequest = db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,
    submitted_at,delivery_state,head_run_id,stage,ai_explicit,ai_stack,ai_prefix,model_selection)
    VALUES(?,?,?,1,?,?,?,'instruction',?,?,'queued',?,?,?,?,?,?)`);
  const insertRun = db.prepare('INSERT INTO runs(id,record,prompt,result,result_state) VALUES(?,?,?,?,?)');
  const insertLog = db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry,request_id) VALUES(?,?,?,?,?)');
  const current = iso(now - MINUTE);
  let taskNumber = 100, runNumber = 1000, clock = now - 6 * DAY;
  const running: string[] = [];
  const log = (task: Task, at: string, kind: TaskLog['kind'], fields: Partial<TaskLog> = {}) => {
    const id = `${task.key}-log-${task.ordinal}`;
    const event = storedTaskLogSchema.parse({ id, at, kind, actor: human, title: null, description: null,
      fromState: null, toState: null, ...fields });
    insertLog.run(id, task.key, task.ordinal++, JSON.stringify(event), null);
    return id;
  };
  const task = (title: string, doing = false): Task => {
    const n = taskNumber++, key = `model-ladder-task-${n}`, owner = `${key}-owner`;
    const created = iso(doing ? now - 2 * DAY : clock - MINUTE);
    const item = { id: `T${n}`, key, owner, ordinal: 0, lastRun: null };
    insertTask.run(key, n, project.id!, project.id!, title, doing ? 'doing' : 'done', created, doing ? current : iso(clock + 10 * MINUTE));
    insertPlacement.run(owner, item.id, created);
    log(item, created, 'created', { title, toState: 'todo', userRequested: true });
    return item;
  };
  const work = (item: Task, { title, model, choice, explicitStage, verdict, continues, running: live }: Work,
    at = (clock += 30 * MINUTE)) => {
    const number = ++runNumber, run = `R${number}`, request = `model-ladder-request-${number}`;
    const submitted = iso(at), started = iso(at + MINUTE), ended = iso(at + 5 * MINUTE), by = actor(item.owner);
    const setting = ai(model), stage = choice?.stage ?? explicitStage ?? null;
    const selection: ModelSelection | null = choice ? { model: modelId(model), effort: model.effort,
      reason: choice.reason, evidence: choice.evidence ?? { count: 0, rate: null }, catalogVersion } : null;
    const author: TaskActor = stage ? coordinator : human;
    const stack = JSON.stringify([setting]);
    insertRequest.run(request, item.id, item.owner, taskHash(item.key, 1), continues ? 'continue' : 'new', title,
      JSON.stringify(author), submitted, item.lastRun, stage, Number(!!explicitStage), stack, explicitStage ? stack : null,
      selection ? JSON.stringify(selection) : null);
    insertLog.run(request, item.key, item.ordinal++, null, request);
    const saved = runRecordSchema.parse(record(run, {
      task: item.id, placementId: item.owner, requestId: request, agent: model.agent, role: 'owner',
      cwd: root, resumes: continues ? item.lastRun : null, session: { provider: model.agent, id: `fixture-session-${continues ? Number(item.lastRun?.slice(1)) : number}` },
      state: live ? 'running' : 'succeeded', created_at: submitted, started_at: started, ended_at: live ? null : ended,
      pids: { manager: live ? process.pid : 2_000_000_000 + number * 2, agent: 2_000_000_001 + number * 2 },
      ...(live ? {} : { exit: { code: 0, signal: null } }),
      launch: inertFixtureLaunch(model.agent, setting.values),
      usage: { includesEarlier: false, conversation: null, run: { input: 1_250, output: 810, cacheRead: 7_000, cacheWrite: 300 } },
    }));
    const result = 'The receipt work is ready to inspect.';
    insertRun.run(number, JSON.stringify(saved), title, live ? null : result, live ? 'pending' : 'present');
    item.lastRun = run;
    if (item.ordinal === 2) log(item, started, 'linked', { actor: by, fromState: 'todo', toState: 'doing', runId: run, originCauseId: request });
    if (live) { running.push(run); return; }
    const folder = runFolder(root, run);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, RUN_FILES.tally), JSON.stringify(tallySchema.parse({
      v: TALLY_VERSION, provider: model.agent, model: model.model, state: 'complete',
      tools: {}, mcp: {}, skills: {}, subagentTools: 0, outputs: { chars: 0, largest: [] },
      produced: { files: [{ step: 1, path: files[number % files.length] }], prs: [], commits: [] }, basis: [],
    })));
    const report = log(item, ended, 'reported', { actor: by, fromState: 'doing', toState: 'waiting', runId: run,
      title: `${title} — ready to check`, description: result });
    if (!verdict) return;
    const atDecision = iso(at + 6 * MINUTE);
    const taken = { code: verdict, cause: verdict === 'adopted' ? null : 'shortfall' as const, aspects: [] };
    insertDecision(db, { id: `${report}-decision`, task: item.id, source: `${report}-decision`, at: atDecision,
      origin: 'standalone', actor: 'user', actorTask: null, actorPlacement: null, actorRun: null, actorContext: null,
      subjectRequest: request, subjectRun: run, subjectLog: report, question: null, taken });
    log(item, atDecision, 'linked', { title: 'Continue receipt work', fromState: 'waiting', toState: item.id === showcase.id ? 'doing' : 'done' });
  };
  const showcase = task('見本 · 領収書の改善', true);
  const many = (stage: RequestStage, model: Model, reason: Choice['reason'], verdicts: readonly Verdict[]) => {
    for (const verdict of verdicts) {
      const title = 'Check the receipt draft';
      work(task(title), { title, model, choice: { stage, reason }, verdict });
    }
  };
  const passes = (count: number): Verdict[] => Array.from({ length: count }, () => 'adopted');
  many('build', opus, 'starting_point', [...passes(7), 'fix', 'fix', 'fix']);
  many('build', medium, 'trial', passes(3));
  many('build', medium, 'current', passes(5));
  many('build', sonnet, 'trial', passes(3));
  many('build', sonnet, 'current', ['adopted', 'dropped', ...passes(4)]);
  many('research', opus, 'starting_point', passes(9));
  many('design', opus, 'starting_point', ['adopted']);
  many('fix', opus, 'starting_point', passes(9));
  many('fix', medium, 'trial', passes(3));
  many('fix', medium, 'current', ['fix', 'redo', 'fix']);
  many('fix', opus, 'starting_point', ['adopted']);
  many('review', opus, 'review', [...passes(15), 'fix']);

  const sample = (minutes: number, options: Work) => work(showcase, options, now - minutes * MINUTE);
  sample(184, { title: '領収書の余白を設計する', model: opus, choice: { stage: 'design', reason: 'starting_point' }, verdict: 'adopted' });
  sample(160, { title: '領収書のボタンを実装する', model: sonnet, choice: { stage: 'build', reason: 'current', evidence: { count: 10, rate: 0.9 } }, verdict: 'adopted' });
  sample(150, { title: '同じ会話でボタンの位置を確かめる', model: sonnet, continues: true });
  sample(138, { title: '領収書の表示を点検する', model: opus, choice: { stage: 'review', reason: 'review' }, verdict: 'adopted' });
  sample(116, { title: '指定のモデルで日付の表示を見直す', model: sol, explicitStage: 'build', verdict: 'adopted' });
  sample(94, { title: '画面から領収書の注記を頼む', model: opus, verdict: 'adopted' });
  sample(84, { title: '画面からの依頼の続き', model: opus, continues: true });
  sample(72, { title: '軽いモデルで領収書の使われ方を調べる', model: medium, choice: { stage: 'research', reason: 'trial' },
    ...(hold ? { running: true } : {}) });

  db.prepare('UPDATE task_sequence SET next_number=?').run(taskNumber);
  db.prepare('UPDATE run_sequence SET next_number=?').run(runNumber + 1);
  return { root, project: String(project.external_id), showcaseTask: showcase.id, running };
}

const { values } = parseArgs({ options: {
  dest: { type: 'string' }, cache: { type: 'string' }, 'hold-seconds': { type: 'string', default: '0' },
} });
if (!values.dest) throw new Error('Usage: node scripts/dev-fixtures/model-ladder-scene.ts --dest NEW_ROOT [--cache CACHE] [--hold-seconds SECONDS]');
const seconds = Number(values['hold-seconds']);
if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) throw new Error('--hold-seconds must be between 0 and 3600');
const root = resolve(values.dest);
copyWorkspace(createOriginal({ ...profiles.small, seed: 'synthetic-v1' }, values.cache).root, root);
try {
  writeFileSync(join(root, 'config.yaml'), stringify({
    agents: {
      claude: { ...fixtureAgentSetting('claude'), command: '/usr/bin/false' },
      codex: { ...fixtureAgentSetting('codex'), command: '/usr/bin/false' },
    },
    aiStack: [ai(opus), ai(sol)], automaticModelSelection: true, limits: { automatic_per_placement: 0 },
  }));
  const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
  let scene: ReturnType<typeof seedRecords>;
  try {
    db.exec('BEGIN IMMEDIATE');
    const now = Date.now(), catalogVersion = await seedCatalog(db, now);
    scene = seedRecords(db, root, now, catalogVersion, seconds > 0);
    db.exec('COMMIT');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.exec('PRAGMA journal_mode=DELETE');
  } finally { db.close(); }
  const held: number[] = [];
  if (scene.running.length) {
    const store = new RunStore(root, { busyTimeoutMs: 1000 });
    try {
      for (const id of scene.running) {
        store.prepareFolder(id);
        const fd = openSync(join(store.folder(id), RUN_FILES.managerLock), constants.O_RDWR | constants.O_CREAT, 0o600);
        if (!tryLock(fd)) { closeSync(fd); throw new Error(`Could not hold ${id}`); }
        held.push(fd);
      }
    } finally { store.close(); }
  }
  console.log(JSON.stringify(scene));
  if (held.length) setTimeout(() => { for (const fd of held) { unlock(fd); closeSync(fd); } }, seconds * 1000);
} catch (error) {
  removeWorkspace(root);
  throw error;
}
