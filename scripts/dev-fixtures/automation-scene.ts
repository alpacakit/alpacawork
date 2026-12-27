/**
 * Development-only: automations of every kind of trigger with what their runs left — a daily and a weekly one that make
 * a Task, one that runs every ten minutes for 60 days (about 8600 runs), signals received in batches with some waiting,
 * one started by Tasks, one run by hand and tested, one that failed and recovered, one that still fails, one turned off
 * and one never turned on. Times are relative to now and every text is fictional. The runs are ended rows; the served
 * backend goes on running the schedules, whose program only returns a line.
 *
 *   node scripts/dev-fixtures/automation-scene.ts --dest /absolute/new/root   then serve that root.
 */
import { parseArgs } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { ProgramAutomationEvent } from '@alpacawork/contract/automation-program';
import { appendBundleSignal, enqueueBundleRun, settleBundleRun, type BundleSettlement } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { bundleNowWrite } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { bundleLifecycle, createBundleAutomation, prepareAutomationVersion, readBundleAutomation, type BundleAutomation } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { copyWorkspace, createOriginal, profiles, stopAutomaticRequests } from './fixture.ts';

const { values } = parseArgs({ options: { dest: { type: 'string' } } });
if (!values.dest) throw Error('--dest is required');
const root = values.dest;
copyWorkspace(createOriginal({ ...profiles.small, seed: 'synthetic-v1' }).root, root);
stopAutomaticRequests(root);

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE, NOW = Date.now();
const human = { kind: 'human' } as const, USER = { kind: 'user' } as const;
const midnight = new Date(NOW + 9 * 60 * MINUTE).setUTCHours(0, 0, 0, 0) - 9 * 60 * MINUTE;
/** A time of day in Tokyo, some days ago. */
const at = (days: number, hour: number, minute = 0) => midnight - days * DAY + (hour * 60 + minute) * MINUTE;
const source = (on: string, does: string, limits: string, says: string) => [{ path: 'main.ts', source: `
export const config = { on: ${on}, timezone: 'Asia/Tokyo', limits: ${limits} };
/** ${does} */
export function run() { return { summary: '${says}' }; }
` }];
const db = <T>(work: (db: DatabaseSync) => T) => bundleNowWrite(root, work);
const project = await db(db => `P${db.prepare(`SELECT number FROM tasks WHERE kind='project' ORDER BY number LIMIT 1`).get()!.number}`);

async function automation(name: string, on: string, does: string, { enabled = true, limits = '{ perDay: 200 }', says = '変わりはありません' } = {}): Promise<BundleAutomation> {
  const prepared = prepareAutomationVersion(root, source(on, does, limits, says));
  return db(db => {
    const made = createBundleAutomation(db, project, name, prepared, human, new Date(NOW - 80 * DAY).toISOString(), 'First version').automation;
    return enabled ? bundleLifecycle(db, root, made, { kind: 'enabled' }, 'Start using it', human, new Date(NOW - 79 * DAY)) : made;
  });
}
const schedule = (time: number, manual = false): ProgramAutomationEvent => {
  const iso = new Date(time).toISOString();
  return { kind: 'schedule', ref: `${iso}${manual ? '-hand' : ''}`, at: iso, manual, scheduledAt: iso };
};
function run(db: DatabaseSync, a: BundleAutomation, time: number, outcome: BundleSettlement, seconds = 4,
  { mode = 'live' as 'live' | 'trial', event = schedule(time, mode === 'trial') } = {}): number {
  const current = readBundleAutomation(db, a.id);
  const { number } = enqueueBundleRun(db, root, current, current.latest, event, mode, new Date(time), null, null, event.manual ? USER : null);
  const started = new Date(time + 1000).toISOString();
  db.prepare('UPDATE automation_runs SET started_at=?,run_started_at=?,count=? WHERE automation_id=? AND number=?')
    .run(started, started, 'count' in event ? Number(event.count) : 1, a.uuid, number);
  settleBundleRun(db, root, current, number, new Date(time + seconds * 1000), outcome);
  return number;
}
function task(a: BundleAutomation, runNumber: number, title: string, time: number, state: string) {
  const made = withControlWrite(root, tx => ControlTaskCommands.createAutomationTask(tx, { project, title, awaitReview: true,
    origin: { automationId: a.id, revision: 1, runNumber, digest: a.latest, name: a.name } }));
  const id = (made as { id?: string; task?: { id: string } }).id ?? (made as { task: { id: string } }).task.id;
  return db(db => db.prepare('UPDATE tasks SET base_state=?,created_at=?,updated_at=? WHERE id=? OR number=?')
    .run(state, new Date(time).toISOString(), new Date(time + 25 * MINUTE).toISOString(), id, Number(String(id).replace(/^T/, '')) || -1));
}
const failure = { state: 'failed', kind: 'program_failed', reason: '価格表から返事がありませんでした', failedPhase: 'run',
  error: { code: null, message: '価格表から30秒以内に返事がありませんでした', file: 'main.ts', line: 5 } } as BundleSettlement;

const daily = await automation('朝の問い合わせまとめ', `{ event: 'schedule', where: { cron: '0 7 * * *' } }`, '前日の問い合わせを読み、答えが要るものをタスクにまとめる');
const weekly = await automation('依存ライブラリの更新確認', `{ event: 'schedule', where: { cron: '0 9 * * 1' } }`, '更新できるライブラリを調べ、影響を書いたタスクを作る');
for (let days = 13; days >= 0; days--) {
  const time = Math.min(at(days, 7), NOW - 18 * MINUTE);
  if (days % 5 === 3) { await db(db => run(db, daily, time, { state: 'done', summary: '答えの要る問い合わせはありませんでした' })); continue; }
  const number = await db(db => run(db, daily, time, { state: 'done', summary: `問い合わせ${days + 3}件をまとめました` }));
  await task(daily, number, `問い合わせのまとめ（${days + 3}件）`, time, days === 0 ? 'doing' : days === 1 ? 'waiting' : 'done');
}
for (const days of [21, 14, 7]) {
  const number = await db(db => run(db, weekly, at(days, 9), { state: 'done', summary: '更新できるライブラリが見つかりました' }));
  await task(weekly, number, 'ライブラリ4件の更新と影響', at(days, 9), 'done');
}
const often = await automation('在庫と価格の見張り', `{ event: 'schedule', where: { cron: '*/10 * * * *' } }`, '在庫と価格を見て、変わったときだけ知らせる');
for (let day = 59; day >= 0; day--) await db(db => {
  for (let n = 0; n < 144; n++) {
    const time = at(day, 0, n * 10);
    if (time > NOW - 5 * MINUTE) break;
    if (day === 2 && n >= 60 && n < 62) run(db, often, time, failure, 31);
    else if (n % 6) run(db, often, time, { state: 'done', summary: '変わりはありません' });
    else run(db, often, time, { state: 'skipped', kind: 'condition_rejected', reason: '前回と同じ内容です' });
  }
});
await db(db => run(db, often, NOW - 3 * MINUTE, { state: 'done', summary: '3品の価格が変わりました', report: '## 変わった価格\n\n| 品 | 前 | 今 |\n|---|---|---|\n| A | 1,200円 | 980円 |\n| B | 640円 | 700円 |', notify: true }));

const hook = await automation('注文の受け取り', `{ event: 'signal' }`, '届いた注文を確かめ、足りない項目があれば知らせる',
  { limits: '{ perDay: 200, cooldownMinutes: 1440 }' });
for (const [days, hour, count] of [[4, 11, 3], [2, 10, 42], [1, 9, 1280], [1, 15, 7], [0, 1, 96]] as const) {
  const time = at(days, hour), iso = new Date(time).toISOString();
  if (time > NOW) continue;
  await db(db => run(db, hook, time, { state: 'done', summary: `注文${count}件を確かめました` }, 12, { event: { kind: 'signal', ref: `orders-${time}`, at: iso, manual: false, count, firstAt: iso, lastAt: iso, items: [] } }));
}
await db(db => {
  for (let n = 0; n < 37; n++) {
    const time = new Date(NOW - (40 - n) * 1000);
    appendBundleSignal(db, root, readBundleAutomation(db, hook.id), 'signal', `waiting-${n}`,
      { at: time.toISOString(), by: { kind: 'user' }, key: null, data: { order: n } }, time);
  }
});
const lifecycle = await automation('完了した仕事の記録', `{ event: 'task', where: { action: 'done' } }`, '終わったタスクの結論を記録へ足す');
await db(db => {
  const done = db.prepare(`SELECT id,number,title FROM tasks WHERE kind='task' AND base_state='done' LIMIT 6`).all();
  done.forEach((row, n) => {
    const time = at(n >> 1, 3, n * 9), iso = new Date(time).toISOString();
    if (time < NOW) run(db, lifecycle, time, { state: 'done', summary: `「${row.title}」を記録に足しました` }, 3,
      { event: { kind: 'task', ref: `done-${n}`, at: iso, manual: false, action: 'done', by: { kind: 'user' }, title: `「${row.title}」が終わりました`, description: '', descriptionTruncated: false,
        change: { from: 'doing', to: 'done' }, task: { id: `T${row.number}`, title: String(row.title), projectId: project, parentId: project, origin: null, userRequested: true, state: 'done' } } });
  });
});
const hand = await automation('請求書の下書き', `{ event: 'schedule', where: { cron: '0 10 1 * *' } }`, '先月の作業から請求書の下書きを作る');
await db(db => {
  run(db, hand, at(3, 14), { state: 'done', summary: '下書きを試しに作りました' }, 9, { mode: 'trial' });
  run(db, hand, at(3, 14, 5), { state: 'done', summary: '請求書の下書きができました', report: '下書きは3件、合計 184,000円です。', notify: true }, 9, { event: schedule(at(3, 14, 5), true) });
});
const broken = await automation('売上表の取り込み', `{ event: 'schedule', where: { cron: '30 6 * * *' } }`, '前日の売上表を取り込み、集計を更新する');
await db(db => {
  for (let days = 9; days >= 0; days--) if (at(days, 6, 30) < NOW) run(db, broken, at(days, 6, 30), days < 2 ? failure : { state: 'done', summary: '売上表を取り込みました' }, 31);
});
const off = await automation('週末の片付け', `{ event: 'schedule', where: { cron: '0 20 * * 5' } }`, '使い終わった一時ファイルを片付ける');
await db(db => { run(db, off, at(16, 20), { state: 'done', summary: '一時ファイル12件を片付けました' });
  bundleLifecycle(db, root, readBundleAutomation(db, off.id), { kind: 'disabled' }, 'Not needed now', human, new Date(at(15, 9))); });
await automation('会議メモの要約', `{ event: 'signal' }`, '届いた会議メモを要約する', { enabled: false });
console.log(JSON.stringify({ root, automations: { daily: daily.id, weekly: weekly.id, often: often.id, hook: hook.id, lifecycle: lifecycle.id, hand: hand.id, broken: broken.id, off: off.id } }));
