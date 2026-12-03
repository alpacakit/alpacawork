/** Fictional checks and AI work for Analysis. All commands and model calls are saved evidence from inert, ended Runs. */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parse, stringify } from 'yaml';
import { catalogCheckSchema, checklistEventSchema, type CatalogCheck, type ChecklistDefinition } from '@alpacawork/contract';
import { RUN_FILES, TOKEN_COUNTER_KEYS, runFolder, runRecordSchema, stepJournalEntrySchema, type TokenCounters } from '@alpacawork/contract/run';
import { runUsageEvidenceSchema } from '@alpacawork/contract/usage-observations';
import { openControlDatabase, taskHash } from '@alpacawork/db';
import { META_DIRECTORY } from '@alpacawork/raw';
import { storedTaskLogSchema, type TaskLog } from '@alpacawork/raw/task-log-schema';
import { fixtureAgentSetting, inertFixtureLaunch } from '../../tests/helpers/agent-stub.ts';
import { record } from '../../tests/runs-fixtures.ts';
import { copyWorkspace, createOriginal, removeWorkspace } from './fixture.ts';

const MINUTE = 60_000, DAY = 1440;
const human = { kind: 'human' } as const;
const actor = (placementId: string) => ({ kind: 'placement' as const, placementId });
const json = JSON.stringify;
const reviewAgent = 'checks-scene-reviewer';
const receiptTestArgv: [string, string] = ['pnpm', 'test:receipt'];
const receiptTest = receiptTestArgv.join(' ');

type Project = { id: string; key: string };
type Task = { id: string; key: string; owner: string; start: number; ordinal: number; through: number };
type Run = { id: string; request: string };
type Step = { id: string; command: string; from: number; to: number; output: string; exitCode?: number };
type Call = Pick<TokenCounters, 'input' | 'output'> & Partial<Pick<TokenCounters, 'cacheRead' | 'cacheWrite'>> &
  { at: number | null; step?: string };
type RunOptions = {
  steps?: Step[];
  calls?: Call[];
  unobserved?: Partial<TokenCounters>;
  review?: { caller: Run; item: number; generation: number };
  sentBack?: Run;
};
type CatalogEntry = Pick<CatalogCheck, 'path' | 'text' | 'pass' | 'when' | 'how' | 'command' | 'from'>;
type CatalogKind = 'folder' | 'added' | 'changed' | 'deleted' | 'promoted' | 'followed' | 'overridden';
type Event = ReturnType<typeof checklistEventSchema.parse>;
type ResultOptions = {
  generation?: number;
  because?: string;
  note?: string;
  trial?: { from: number; outputChars: number };
};

function writeSteps(root: string, run: string, steps: Step[], clock: (minute: number) => string) {
  const folder = runFolder(root, run);
  mkdirSync(folder, { recursive: true });
  const stdout: unknown[] = [], journal: unknown[] = [];
  for (const step of steps) {
    const line = stdout.length, item = { id: step.id, type: 'command_execution', command: step.command };
    const exitCode = step.exitCode ?? 0;
    stdout.push(
      { type: 'item.started', item: { ...item, status: 'in_progress' } },
      { type: 'item.completed', item: { ...item, status: exitCode ? 'failed' : 'completed', exit_code: exitCode, aggregated_output: step.output } },
    );
    journal.push(
      stepJournalEntrySchema.parse({ event: 'start', line, id: step.id, at: clock(step.from), source: 'observed',
        fingerprint: { line: step.command, bodyDigest: null }, parentId: null }),
      stepJournalEntrySchema.parse({ event: 'end', line, id: step.id, at: clock(step.to), source: 'observed', state: exitCode ? 'failed' : 'done',
        output: { chars: step.output.length, digest: createHash('sha256').update(step.output).digest('hex').slice(0, 16), whole: true } }),
    );
  }
  const lines = (entries: unknown[]) => entries.map(entry => json(entry) + '\n').join('');
  writeFileSync(join(folder, RUN_FILES.stdout), lines(stdout));
  writeFileSync(join(folder, RUN_FILES.steps), lines(journal));
}

function seedRecords(db: ReturnType<typeof openControlDatabase>, root: string, now: Date) {
  // Use the same UTC times and offsets each day so the fixtures stay inside a rolling 28-day window.
  const anchor = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 9);
  const at = (minute: number) => new Date(anchor + minute * MINUTE).toISOString();
  const catalogStart = -26 * DAY - 60;
  // The server can tally historical stdout starting from the first day of the scene.
  writeFileSync(join(root, META_DIRECTORY, 'analysis-tally-since'), at(catalogStart));
  const project = db.prepare("SELECT id,external_id FROM tasks WHERE kind='project'").get()!;
  const billing = { key: String(project.id), id: String(project.external_id) };
  const refunds = { key: 'checks-scene-refunds', id: 'P3' };
  const refundsTitle = '返金ヘルプ';
  db.prepare("UPDATE tasks SET title=? WHERE id=?").run('請求と領収書', billing.key);
  db.prepare(`INSERT INTO tasks(id,kind,number,title,lifecycle,base_state,hold,revision,settings,created_at,updated_at)
    VALUES(?,'project',3,?,'active','todo',0,1,?,?,?)`)
    .run(refunds.key, refundsTitle, json({ color: '#657b43' }), at(catalogStart), at(catalogStart));
  const insertTask = db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,revision,created_at,updated_at)
    VALUES(?,'task',?,?,?,?,'active','done',0,1,1,?,?)`);
  const insertPlacement = db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at)
    VALUES(?,?,?,'codex',?,1,?)`);
  const insertRequest = db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,
    submitted_at,delivery_state,wait_cycle_id,head_run_id,about_run_id) VALUES(?,?,?,1,?,'new',?,?,?,?,'queued',?,?,?)`);
  const insertRun = db.prepare("INSERT INTO runs(id,record,prompt,result,result_state) VALUES(?,?,?,?,'present')");
  const insertLog = db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry,request_id) VALUES(?,?,?,?,?)');
  const insertEvidence = db.prepare('INSERT INTO run_usage_observations(run_no,evidence) VALUES(?,?)');
  const insertChecklist = db.prepare('INSERT INTO checklist_events(seq,task_id,item,kind,at,run_id,because,detail) VALUES(?,?,?,?,?,?,?,?)');
  const insertCatalog = db.prepare('INSERT INTO check_catalog_events(seq,project_task_id,entry,kind,definition,at,actor) VALUES(?,?,?,?,?,?,?)');
  const revisionAt = db.prepare('SELECT max(seq) AS seq FROM check_catalog_events WHERE project_task_id IS (SELECT id FROM tasks WHERE external_id=?) AND at<=?');
  const insertReview = db.prepare('INSERT INTO checklist_reviews(request_id,item,version,generation) VALUES(?,?,1,?)');
  const insertCycle = db.prepare('INSERT INTO wait_cycles(id,task_id,opened_at) VALUES(?,?,?)');
  const closeCycle = db.prepare('UPDATE wait_cycles SET closed_at=? WHERE id=?');
  const insertReturn = db.prepare("INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,created_at) VALUES(?,?,?,'succeeded',?,?)");
  const insertSubmission = db.prepare('INSERT INTO checklist_submissions(log_id,task_id,through) VALUES(?,?,?)');

  db.prepare('INSERT INTO agents(id,created_at) VALUES(?,?)').run(reviewAgent, at(catalogStart));
  let nextRun = 1000, catalogRevision = 0, checklistSequence = 0;
  const log = (task: Pick<Task, 'key' | 'start' | 'ordinal'>, minute: number, kind: TaskLog['kind'], fields: Partial<TaskLog> = {}) => {
    const id = `${task.key}-log-${task.ordinal}`;
    const event = storedTaskLogSchema.parse({
      id, at: at(task.start + minute), kind, actor: human, title: null, description: null, fromState: null, toState: null, ...fields,
    });
    insertLog.run(id, task.key, task.ordinal++, json(event), null);
    return id;
  };
  log({ key: refunds.key, start: catalogStart, ordinal: 0 }, 0, 'created', { title: refundsTitle, toState: 'todo', userRequested: false });
  const taskAt = (number: number, daysAgo: number, title: string, finished: number, scope = billing): Task => {
    const key = `checks-scene-task-${number}`, id = `T${number}`, owner = key + '-owner', start = -daysAgo * DAY;
    const task = { key, id, owner, start, ordinal: 0, through: 0 };
    insertTask.run(key, number, scope.key, scope.key, title, at(start), at(start + finished));
    insertPlacement.run(owner, id, 'fixture-agent', 1, at(start));
    log(task, 0, 'created', { title, toState: 'todo', userRequested: true });
    return task;
  };
  const run = (task: Task, words: string, from: number, to: number, options: RunOptions = {}): Run => {
    const { steps, calls, unobserved, review, sentBack } = options;
    const number = nextRun++, id = `R${number}`, request = `${task.key}-request-${number}`;
    const clock = (minute: number) => at(task.start + minute);
    const submitted = clock(from - 1);
    const placement = review ? task.key + '-reviewer' : task.owner;
    const cycle = review ? request + '-wait' : null;
    if (review) {
      if (db.prepare('SELECT 1 FROM placements WHERE id=?').get(placement) === undefined)
        insertPlacement.run(placement, task.id, reviewAgent, 0, submitted);
      insertCycle.run(cycle, task.id, submitted);
    }
    insertRequest.run(request, task.id, placement, taskHash(task.key, 1), words, sentBack ? 'review_send_back' : 'instruction',
      json(review ? actor(task.owner) : human), submitted, cycle, sentBack?.id ?? null, sentBack?.id ?? null);
    const usage: TokenCounters = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...unobserved };
    const evidence = calls && runUsageEvidenceSchema.parse({
      observations: calls.map((call, index) => {
        const counters = { input: call.input, output: call.output, cacheRead: call.cacheRead ?? 0, cacheWrite: call.cacheWrite ?? 0 };
        for (const key of TOKEN_COUNTER_KEYS) usage[key] += counters[key];
        return { unit: 'call', id: `model-${index + 1}`, parentId: null, scope: 'run', final: true, counters,
          time: call.at === null ? null : { at: clock(call.at), source: 'provider', since: null },
          reason: call.at === null ? 'missing_time' : null, stepIds: call.step ? [call.step] : [] };
      }),
      issues: [],
    });
    const saved = runRecordSchema.parse(record(id, {
      task: task.id, placementId: placement, requestId: request, agent: 'codex', role: review ? 'worker' : 'owner',
      caller: review ? { run: review.caller.id } : null, cwd: root, state: 'succeeded',
      created_at: submitted, started_at: clock(from), ended_at: clock(to), exit: { code: 0, signal: null },
      // Fictional process IDs record that these Runs had launched.
      pids: { manager: 2_000_000_000 + number * 2, agent: 2_000_000_001 + number * 2 },
      launch: inertFixtureLaunch('codex', { model: 'gpt-6.2-sol', effort: 'medium' }),
      usage: evidence || unobserved ? { includesEarlier: false, conversation: null, run: usage } : null,
    }));
    insertRun.run(number, json(saved), words, review ? '確認結果をチェックリストに記録しました。' : '変更を確認できるようにしました。');
    insertLog.run(request, task.key, task.ordinal++, null, request);
    if (evidence) insertEvidence.run(number, json(evidence));
    if (review) {
      insertReview.run(request, review.item, review.generation);
      insertReturn.run(request + '-return', request, task.id, id, clock(to));
      closeCycle.run(clock(to), cycle);
    }
    if (steps) writeSteps(root, id, steps, clock);
    return { id, request };
  };
  const start = (task: Task, minute: number, work: Run, fromState: 'todo' | 'waiting' = 'todo') =>
    log(task, minute, 'linked', { fromState, toState: 'doing', runId: work.id, originCauseId: work.request });
  const submit = (task: Task, minute: number, work: Run) => {
    const id = log(task, minute, 'reported', { actor: actor(task.owner), title: '確認をお願いします', fromState: 'doing', toState: 'waiting', runId: work.id });
    insertSubmission.run(id, task.key, task.through);
    return id;
  };
  const accept = (task: Task, minute: number, work: Run) =>
    log(task, minute, 'review_approved', { title: '結果を採用', fromState: 'waiting', toState: 'done', runId: work.id });

  const catalogEvent = (scope: Project | null, minute: number, kind: CatalogKind, detail: unknown, entry?: string) => {
    const revision = ++catalogRevision, id = entry ?? `K${revision}`;
    insertCatalog.run(revision, scope?.key ?? null, id, kind, detail === null ? null : json(detail), at(minute), json(human));
    return { id, revision };
  };
  const define = (value: CatalogEntry, scope = billing, minute = catalogStart) => {
    const { id, revision } = catalogEvent(scope, minute, 'added', value);
    return catalogCheckSchema.parse({ ...value, id, project: scope.id, revision, catalogRevision: revision });
  };
  const catalogSource = (check: CatalogCheck, minute: number): ChecklistDefinition => {
    const { id, project, revision, global, text, pass, how, path, command, howText } = check;
    const catalogRevision = Number(revisionAt.get(project, at(minute))!.seq);
    return { text, pass, how, path, ...(command && { command }), ...(howText && { howText }),
      source: { kind: 'catalog', check: id, project, revision, catalogRevision, ...(global && { global }) } };
  };
  const save = (task: Task, minute: number, work: Run, item: number, kind: Event['kind'], detail: Event['detail'], because: string | null) => {
    const event = checklistEventSchema.parse({ seq: ++checklistSequence, item, kind, detail, at: at(task.start + minute), run: work.id, because });
    insertChecklist.run(event.seq, task.key, item, event.kind, event.at, event.run, event.because, json(event.detail));
    task.through = event.seq;
  };
  const add = (task: Task, minute: number, work: Run, item: number, check: CatalogCheck, because: string | null = work.request) =>
    save(task, minute, work, item, 'added', catalogSource(check, task.start + minute), because);
  const result = (task: Task, minute: number, work: Run, item: number, check: Pick<ChecklistDefinition, 'how'>,
    kind: 'ok' | 'ng', { generation = 0, because = work.request, note, trial }: ResultOptions = {}) => {
    const execution = trial && {
      id: `00000000-0000-4000-8000-${String(work.id.slice(1)).padStart(8, '0')}${String(item).padStart(4, '0')}`,
      startedAt: at(task.start + trial.from), endedAt: at(task.start + minute), argv: receiptTestArgv,
      commit: null, dirty: null, outputChars: trial.outputChars,
    };
    save(task, minute, work, item, kind, { version: 1, generation, receivedVersion: 1, receivedGeneration: generation,
      how: check.how, via: trial ? 'test' : kind, ...(note && { note }),
      ...(execution && { exitCode: kind === 'ok' ? 0 : 1, trial: execution }) }, because);
  };

  catalogEvent(billing, catalogStart, 'folder', { path: 'Interface', when: '請求や領収書の画面を変更するとき' }, '/Interface');
  catalogEvent(billing, catalogStart, 'folder', { path: 'Code', when: '請求処理や出力を変更するとき' }, '/Code');
  const keyboard = define({ path: 'Interface', text: '操作後にキーボードフォーカスが戻る', pass: 'ダイアログを閉じると開いたボタンに戻る。',
    how: 'review', when: 'ダイアログを変更するとき', from: ['T2'] });
  const labels = define({ path: 'Interface', text: '金額と通貨の表記がそろっている', pass: '請求画面と領収書に同じ通貨表記が出る。',
    how: 'self', when: '金額を表示するとき', from: ['T2'] });
  const originalNarrow = { path: 'Interface', text: '狭い画面でダウンロードを押せる', pass: '幅390pxでボタンを押せる。',
    how: 'self' as const, when: 'スマートフォンで見える画面を変更するとき', from: ['T2'] };
  const narrow = define(originalNarrow);
  const print = define({ path: 'Interface', text: '印刷用の余白を確認する', pass: 'A4の印刷プレビューに金額と日付が収まる。',
    how: 'self', when: '領収書を変更するとき', from: ['T2'] });
  const receipt = define({ path: 'Code', text: '領収書の計算テストが通る', pass: '合計金額と端数処理のテストがすべて通る。',
    how: 'test', command: receiptTest, when: '領収書の計算を変更するとき', from: ['T2'] });
  const audit = define({ path: 'Code', text: '請求履歴を全通貨で照合する', pass: '請求履歴と明細の全通貨の金額が一致する。',
    how: 'review', when: '請求履歴の集計を変更するとき', from: ['T2'] });
  const wording = define({ path: 'Interface', text: '領収書リンクの名前がそろっている', pass: '同じ操作を指すリンクは同じ名前で表示される。',
    how: 'self', when: '領収書へのリンクを追加するとき', from: ['T2'] });
  catalogEvent(refunds, catalogStart, 'folder', { path: 'Interface', when: '返金の案内画面を変更するとき' }, '/Interface');
  const refundKeyboard = define({
    path: keyboard.path, text: keyboard.text, pass: keyboard.pass, how: keyboard.how,
    when: '返金の案内ダイアログを変更するとき', from: ['T110'],
  }, refunds, -25 * DAY + 1);
  // T103 selected K3 before this operation. Its reviewer returns a result a minute later.
  const promotion = -21 * DAY + 8;
  const confirm = ({ text, when, pass }: Pick<CatalogEntry, 'text' | 'when' | 'pass'>) => ({ text, when, pass });
  const common = {
    text: keyboard.text, when: 'キーボードから開く画面を変更するとき',
    pass: 'ダイアログを閉じた後もキーボードで次の操作に移れる。',
  };
  const sharedDefinition = { ...common, path: 'Interface', how: 'review' as const, from: [] };
  catalogEvent(null, promotion, 'folder', { path: sharedDefinition.path, when: common.when }, '/Interface');
  const promoted = catalogEvent(null, promotion, 'promoted', {
    ...sharedDefinition,
    sources: [keyboard, refundKeyboard].map(({ id, revision }) => ({ check: id, revision })),
  });
  const global = { check: promoted.id, revision: promoted.revision };
  const follow = (scope: Project, local: CatalogCheck, howText: string) => {
    const { how } = local;
    const { revision } = catalogEvent(scope, promotion, 'followed', {
      global: global.check, how, howText, original: confirm(local), promoted: common,
    }, local.id);
    return catalogCheckSchema.parse({ ...local, ...common, revision, catalogRevision: revision, global, howText });
  };
  const sharedKeyboard = follow(billing, keyboard, '閉じるボタンで閉じた後、Tabキーで操作を続けられるか確認する。');
  const sharedRefundKeyboard = follow(refunds, refundKeyboard, '開いたボタンにフォーカスが戻るか確認する。');

  catalogEvent(billing, -17 * DAY - 60, 'deleted', null, print.id);
  const updatedNarrow = { ...originalNarrow, text: '幅320pxでもダウンロードを押せる', pass: '幅320pxで横スクロールせずボタンを押せる。',
    from: ['T2', 'T104', 'T105'] };
  const narrowChange = catalogEvent(billing, -14 * DAY - 60, 'changed', updatedNarrow, narrow.id);
  const changedNarrow = { ...narrow, ...updatedNarrow, revision: narrowChange.revision };
  const overrideAt = -10 * DAY - 60;
  const howText = '閉じるボタンとEscapeキーの両方で、フォーカスが開いたボタンに戻るか確認する。';
  const override = catalogEvent(refunds, overrideAt, 'overridden', { global: global.check, how: refundKeyboard.how, howText }, refundKeyboard.id);
  const overriddenRefundKeyboard = { ...sharedRefundKeyboard, howText, revision: override.revision };

  const showcase = taskAt(100, 1, '領収書ダイアログをキーボードで使えるようにする', 55);
  const initial = run(showcase, 'キーボードで領収書を開き、閉じた後も操作を続けられるようにしてください。', 1, 33, {
    unobserved: { input: 3_500, output: 500 },
    steps: [
      { id: 'read-dialog', command: 'cat billing/receipt-dialog.tsx', from: 2, to: 10, output: 'Receipt dialog uses a shared button.' },
      { id: 'write-dialog', command: 'sed -i s/closeDialog/closeReceiptDialog/ billing/receipt-dialog.tsx', from: 13, to: 16, output: '' },
      { id: 'request-review', command: 'alpacawork task request --review C1', from: 17, to: 18, output: 'Review requested.' },
      { id: 'test-receipt', command: receiptTest, from: 20, to: 24, output: '18 tests passed.' },
    ],
    calls: [
      { at: 10, input: 12_000, cacheRead: 54_000, cacheWrite: 2_400, output: 700, step: 'read-dialog' },
      { at: 16, input: 5_800, output: 8_200, step: 'write-dialog' },
      { at: 18, input: 2_500, output: 500, step: 'request-review' },
      { at: 23, input: 6_800, cacheRead: 18_000, output: 200, step: 'test-receipt' },
      { at: 27, input: 8_400, output: 600 },
      { at: null, input: 7_900, output: 100 },
    ],
  });
  start(showcase, 1, initial);
  add(showcase, 2, initial, 1, sharedKeyboard);
  add(showcase, 2, initial, 2, receipt);
  add(showcase, 2, initial, 3, wording);
  const own = { text: '閉じた領収書の下書きを再表示できる', pass: '同じ請求の下書きが開き直した後も見える。',
    how: 'self', path: null, source: { kind: 'instruction', id: initial.request } } satisfies ChecklistDefinition;
  save(showcase, 2, initial, 4, 'added', own, initial.request);
  const review = run(showcase, '閉じるボタンの後、フォーカスが元の位置に戻るか確認してください。', 18, 22, {
    review: { caller: initial, item: 1, generation: 0 },
    steps: [{ id: 'inspect-dialog', command: 'cat billing/dialog-preview.md', from: 19, to: 21, output: 'Close button returns focus to the opener.' }],
    calls: [{ at: 21, input: 27_000, output: 500, step: 'inspect-dialog' }],
  });
  result(showcase, 22, review, 1, sharedKeyboard, 'ok');
  result(showcase, 24, initial, 2, receipt, 'ok', { trial: { from: 20, outputChars: 16 } });
  result(showcase, 25, initial, 3, wording, 'ok');
  result(showcase, 26, initial, 4, own, 'ok');
  const firstSubmission = submit(showcase, 34, initial);

  const repair = run(showcase, 'Escapeキーで閉じるとフォーカスがページ先頭に移ります。元のボタンに戻してください。', 37, 52, {
    sentBack: initial,
    steps: [
      { id: 'read-focus', command: 'cat billing/focus-return.ts', from: 38, to: 40, output: 'The escape handler uses a different path.' },
      { id: 'fix-focus', command: 'git apply focus-return.patch', from: 43, to: 47, output: '' },
    ],
    calls: [
      { at: 40, input: 9_500, output: 500, step: 'read-focus' },
      { at: 46, input: 11_000, cacheRead: 20_000, output: 9_000, step: 'fix-focus' },
      { at: 48, input: 1_500, output: 500 },
      { at: 51, input: 4_000, output: 1_000 },
    ],
  });
  db.prepare(`INSERT INTO result_decisions(id,task_id,source_id,at,origin,actor_kind,subject_request_id,subject_run_id,subject_log_id,code,cause,aspects)
    VALUES(?,?,?,?,'request','user',?,?,?,'fix','shortfall','["behavior"]')`)
    .run(showcase.key + '-shortfall', showcase.id, repair.request, at(showcase.start + 36), initial.request, initial.id, firstSubmission);
  start(showcase, 37, repair, 'waiting');
  const reproduce = run(showcase, 'Escapeキーで閉じたときのフォーカスを確認してください。', 39, 42, {
    review: { caller: repair, item: 1, generation: 0 },
    steps: [{ id: 'reproduce-focus', command: 'pnpm test:keyboard', from: 39, to: 41, output: 'Focus moved to the page heading.', exitCode: 1 }],
    calls: [{ at: 40, input: 6_000, output: 500, step: 'reproduce-focus' }],
  });
  result(showcase, 42, reproduce, 1, sharedKeyboard, 'ng', { because: repair.request, note: 'Escapeキーで閉じるとページ見出しに移る。' });
  const verify = run(showcase, '修正後に、閉じるボタンとEscapeキーの両方を確認してください。', 47, 49, {
    review: { caller: repair, item: 1, generation: 1 },
    steps: [{ id: 'verify-focus', command: 'pnpm test:keyboard', from: 47, to: 48, output: 'Both ways of closing return focus to the opener.' }],
    calls: [{ at: 48, input: 8_400, output: 600, step: 'verify-focus' }],
  });
  result(showcase, 49, verify, 1, sharedKeyboard, 'ok', { generation: 1 });
  submit(showcase, 53, repair);
  accept(showcase, 55, repair);

  for (const [index, [day, title]] of ([
    [26, '返金額に通貨を表示する'], [24, '請求履歴の通貨表記をそろえる'], [21, '印刷用領収書に通貨を表示する'],
  ] as const).entries()) {
    const task = taskAt(101 + index, day, title, 13);
    const first = run(task, title, 1, 11, { calls: [{ at: 5, input: 2_800, output: 200 }] });
    start(task, 1, first);
    add(task, 2, first, 1, labels);
    add(task, 2, first, 2, print);
    add(task, 2, first, 3, keyboard);
    if (index < 2) {
      save(task, 3, first, 2, 'dropped', { version: 1, generation: 0, reason: '画面の表示だけを変更したため。', trigger: 'found' }, null);
    }
    result(task, 4, first, 1, labels, 'ng');
    if (index === 2) result(task, 5, first, 2, print, 'ok');
    result(task, 6, first, 1, labels, 'ok', { generation: 1 });
    const reviewer = run(task, '通貨の説明を閉じた後のフォーカスを確認してください。', 7, 9, {
      review: { caller: first, item: 3, generation: 0 },
      calls: [{ at: 8, input: 1_500, output: 500 }],
    });
    result(task, 9, reviewer, 3, keyboard, 'ok');
    submit(task, 12, first);
    accept(task, 13, first);
  }

  for (const [index, [day, title]] of ([
    [18, '請求画面に領収書リンクを追加する'], [15, '領収書リンクを明細の近くに移す'], [12, '領収書をスマートフォンでも保存できるようにする'],
  ] as const).entries()) {
    const task = taskAt(104 + index, day, title, 18);
    const first = run(task, title, 1, 7);
    start(task, 1, first);
    add(task, 2, first, 1, wording);
    const sentBack = index === 2;
    if (!sentBack) {
      add(task, 2, first, 2, sharedKeyboard);
      const reviewer = run(task, '領収書の案内を閉じた後もTabキーで操作を続けられるか確認してください。', 4, 6, {
        review: { caller: first, item: 2, generation: 0 },
        calls: [{ at: 5, input: 2_500, output: 200 }],
      });
      result(task, 6, reviewer, 2, sharedKeyboard, 'ok');
    }
    result(task, 6, first, 1, wording, 'ok');
    if (sentBack) submit(task, 8, first);
    const second = run(task, sentBack ? '保存完了の通知に保存先を表示してください。' : 'スマートフォンのダウンロードボタンも確認してください。',
      11, 16, sentBack ? { sentBack: first } : {});
    if (sentBack) start(task, 11, second, 'waiting');
    const item = sentBack ? 2 : 3, check = sentBack ? changedNarrow : narrow;
    add(task, 12, second, item, check, sentBack ? null : second.request);
    result(task, 15, second, item, check, 'ok', { because: sentBack ? first.request : second.request });
    submit(task, 17, second);
    accept(task, 18, second);
  }

  const refundTopics = [
    [25, '返金にかかる日数を案内する'], [23, 'カード返金の注意事項を開けるようにする'], [22, '返金条件をダイアログにまとめる'],
    [18, '返金先の選択肢をダイアログに表示する'], [9, '返金の進み具合の説明を追加する'], [4, '返金の問い合わせ先を表示する'],
  ] as const;
  for (const [index, [day, title]] of refundTopics.entries()) {
    const task = taskAt(110 + index, day, title, 14, refunds);
    const first = run(task, title, 1, 11, { calls: [{ at: 3, input: 2_900, cacheRead: 5_000, output: 300 }] });
    start(task, 1, first);
    const selectedAt = task.start + 2;
    const check = selectedAt < promotion ? refundKeyboard : selectedAt < overrideAt ? sharedRefundKeyboard : overriddenRefundKeyboard;
    add(task, 2, first, 1, check);
    const reviewer = run(task, check.howText ?? 'ダイアログを閉じると開いたボタンに戻るか確認してください。', 5, 9, {
      review: { caller: first, item: 1, generation: 0 },
      calls: [{ at: 8, input: 3_600, output: 500 }],
    });
    result(task, 9, reviewer, 1, check, 'ok');
    submit(task, 12, first);
    accept(task, 14, first);
  }

  const findingsTask = 'T109';
  for (const [index, [day, title]] of ([
    [10, '請求履歴の合計を明細と合わせる'], [8, '返金分を請求履歴の集計に反映する'], [5, '請求履歴の外貨換算を見直す'],
  ] as const).entries()) {
    const task = taskAt(107 + index, day, title, 34);
    const heavy = task.id === findingsTask;
    const first = run(task, title, 1, 32, heavy ? {
      steps: [
        { id: 'read-rates', command: 'rg -n exchangeRate billing docs', from: 3, to: 10, output: 'rates.md: 4 rounding rules for currency conversion.' },
        { id: 'read-ledger', command: 'cat billing/ledger-format.md', from: 11, to: 17, output: 'Amounts are stored in the original currency.' },
        { id: 'write-ledger', command: 'git apply ledger-conversion.patch', from: 18, to: 20, output: '' },
      ],
      calls: [
        { at: 10, input: 15_000, cacheRead: 480_000, output: 1_000, step: 'read-rates' },
        { at: 17, input: 16_000, cacheRead: 490_000, output: 1_200, step: 'read-ledger' },
        { at: 20, input: 8_000, output: 3_000, step: 'write-ledger' },
        ...Array.from({ length: 40 }, (_, call) => ({
          at: 20 + (call + 1) / 4, input: 5_000 + call * 250, cacheRead: 485_000, output: 600,
        })),
      ],
    } : { calls: [{ at: 8, input: 3_500, output: 500 }] });
    start(task, 1, first);
    add(task, 2, first, 1, audit);
    if (!heavy) {
      add(task, 2, first, 2, receipt);
      result(task, 9, first, 2, receipt, 'ok', { trial: { from: 7, outputChars: 16 } });
    }
    const reviewer = run(task, '請求履歴を元の明細と全通貨で照合してください。', 12, 27 + index, {
      review: { caller: first, item: 1, generation: 0 },
      calls: [{ at: 24, input: 21_000 + index * 4_000, output: 1_000 }],
    });
    if (index === 0) {
      result(task, 27, reviewer, 1, audit, 'ng', { note: '返金分を合計すると端数が一致しない。' });
      const recheck = run(task, '端数処理の修正後に、同じ通貨で再確認してください。', 29, 31, {
        review: { caller: first, item: 1, generation: 1 },
        calls: [{ at: 30, input: 1_900, output: 100 }],
      });
      result(task, 31, recheck, 1, audit, 'ok', { generation: 1 });
    } else result(task, 27 + index, reviewer, 1, audit, 'ok');
    submit(task, 33, first);
    accept(task, 34, first);
  }

  const starter = db.prepare("SELECT id,created_at FROM tasks WHERE external_id='T2'").get()!;
  const legacy = { id: 'T2', key: String(starter.id), owner: 'fixture-placement-2',
    start: (Date.parse(String(starter.created_at)) - anchor) / MINUTE, ordinal: 1, through: 0 };
  const legacyTitle = '領収書の保存先を設定画面に表示する';
  db.prepare("UPDATE tasks SET title=?,base_state='done',updated_at=? WHERE id=?").run(legacyTitle, at(legacy.start + 10), legacy.key);
  db.prepare("UPDATE task_values SET value=? WHERE task_id=? AND field_id='goal'").run(json(legacyTitle), legacy.key);
  const oldWork = run(legacy, legacyTitle, 1, 8);
  start(legacy, 1, oldWork);
  submit(legacy, 9, oldWork);
  accept(legacy, 10, oldWork);

  db.prepare('UPDATE task_sequence SET next_number=(SELECT max(number)+1 FROM tasks)').run();
  db.prepare('UPDATE run_sequence SET next_number=?').run(nextRun);
  return { root, project: billing.id, secondProject: refunds.id, globalCheck: global.check, comparisonCheck: narrow.id,
    promotionBoundaryTask: 'T103', showcaseTask: showcase.id, legacyTask: legacy.id, findingsTask };
}

export function createChecksScene(dest: string, cache?: string) {
  const root = resolve(dest);
  const original = createOriginal({ tasks: 2, logs: 2, runs: 0, seed: 'checks-scene-v1' }, cache);
  copyWorkspace(original.root, root);
  try {
    const configPath = join(root, 'config.yaml');
    const config = parse(readFileSync(configPath, 'utf8'));
    config.agents.codex = { ...fixtureAgentSetting('codex'), enabled: false };
    config.limits = { ...config.limits, automatic_per_placement: 0 };
    writeFileSync(configPath, stringify(config));

    const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
    try {
      db.exec('BEGIN IMMEDIATE');
      const result = seedRecords(db, root, new Date());
      db.exec('COMMIT');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.exec('PRAGMA journal_mode=DELETE');
      return result;
    } finally { db.close(); }
  } catch (error) {
    removeWorkspace(root);
    throw error;
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { dest: { type: 'string' }, cache: { type: 'string' } } });
  if (!values.dest) throw new Error('Usage: node scripts/dev-fixtures/checks-scene.ts --dest NEW_ROOT [--cache CACHE]');
  console.log(json(createChecksScene(values.dest, values.cache)));
}
