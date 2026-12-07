import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { analysisRulesViewSchema } from '@alpacawork/contract/analysis';
import { controlDatabasePath } from '@alpacawork/db';
import type { ResultDecision } from '@alpacawork/raw';
import { ruleHistoryLine } from '@alpacawork/backend/test-dist/analysis/rule-history.js';
import { insertDecision } from '@alpacawork/backend/test-dist/control/result-decisions.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { copyWorkspace, createOriginal, profiles, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';
import { cliRun } from './helpers/http-cli.ts';

const rule = '実装', model = 'example-small', effort = 'high';
const human = { kind: 'human' };
const parent = { kind: 'placement', placementId: 'fixture-placement-2' };
const when = (day: number, second = 0) => new Date(Date.now() + day * 86_400_000 + second * 1000).toISOString();
type Taken = Pick<ResultDecision['taken'], 'code' | 'cause'>;

function seed(db: DatabaseSync) {
  const template = JSON.parse(String(db.prepare('SELECT record FROM runs WHERE id=2').get()!.record));
  const task = (number: number) => 'T' + number;
  const log = db.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry)
    SELECT ?,t.id,coalesce(max(l.ordinal),-1)+1,? FROM tasks t LEFT JOIN task_log l ON l.task_id=t.id
    WHERE t.external_id=? GROUP BY t.id`);
  const add = (task: string, id: string, at: string, event: Readonly<Record<string, unknown>>) => {
    log.run(id, JSON.stringify({ id, at, actor: parent, title: null, description: null, fromState: null, toState: null, ...event }), task);
    return id;
  };
  const linked = db.prepare(`INSERT INTO task_log(id,task_id,ordinal,request_id)
    SELECT ?,t.id,coalesce(max(l.ordinal),-1)+1,? FROM tasks t LEFT JOIN task_log l ON l.task_id=t.id
    WHERE t.external_id=? GROUP BY t.id`);
  const placement = db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at)
    VALUES(?,?,?,'fixture',0,1,?) ON CONFLICT(id) DO NOTHING`);
  const agent = db.prepare('INSERT INTO agents(id,created_at) VALUES(?,?) ON CONFLICT(id) DO NOTHING');
  const request = db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,
    delivery_state,wait_cycle_id,reason,ai_explicit) VALUES(?,?,?,1,?,'new','Work','instruction',?,?,'queued',?,?,?)`);
  const run = db.prepare("INSERT INTO runs(id,record,prompt,result,result_state) VALUES(?,?,'Work','Done','present')");
  const returned = db.prepare(`INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,created_at)
    VALUES(?,?,'T2','succeeded',?,?)`);
  let seq = 100;
  const work = (number: number, day: number, taken: Taken | null, options: {
    seat?: string; unnamed?: boolean; owner?: boolean; direct?: boolean; fromPlacement?: boolean;
  } = {}) => {
    const target = task(number), id = ++seq, runId = 'R' + id, requestId = 'rule-request-' + id;
    const seat = options.seat ?? (options.owner ? 'fixture-placement-' + number : 'member-' + id);
    const at = when(day), reportAt = when(day, 2), verdictAt = when(day, 4);
    if (!options.owner) {
      agent.run(seat, at);
      placement.run(seat, target, seat, at);
    }
    const placed = { placed: options.unnamed ? { code: 'default' } : { code: 'policy', rule } };
    if (options.fromPlacement) add(target, 'rule-placement-' + id, at, {
      kind: 'placement_changed', placementId: seat, placementEffect: 'member', placementRevision: 1, reason: placed,
    });
    request.run(requestId, target, seat, 'b'.repeat(64), JSON.stringify(options.direct ? human : parent), at,
      options.direct ? null : 'fixture-cycle', options.fromPlacement ? null : JSON.stringify(placed),
      options.unnamed || options.fromPlacement ? 0 : 1);
    run.run(id, JSON.stringify({ ...template, id: runId, task: target, requestId, placementId: seat,
      role: options.owner ? 'owner' : 'worker', caller: options.direct ? null : { run: 'R1' },
      launch: { ...template.launch, values: { model, effort } },
      created_at: at, started_at: at, ended_at: reportAt }));
    linked.run(requestId, requestId, target);
    if (options.direct)
      add(target, 'rule-first-submission-' + id, when(day, 1), { kind: 'reported', runId, fromState: 'doing', toState: 'waiting' });
    const report = options.owner ? add(target, 'rule-report-' + id, reportAt, {
      kind: 'reported', runId, fromState: 'doing', toState: options.direct ? 'waiting' : 'done',
    }) : null;
    if (!options.owner) returned.run('rule-return-' + id, requestId, runId, reportAt);
    if (options.direct)
      add(target, 'rule-accepted-' + id, verdictAt, { kind: 'review_approved', actor: human, fromState: 'waiting', toState: 'done' });
    if (taken) {
      const origin = options.direct ? 'review' : options.owner && taken.code === 'adopted' ? 'own_done' : 'standalone';
      const source = options.direct ? 'rule-accepted-' + id : 'rule-decision-' + id;
      if (!report) add(target, source, verdictAt, { kind: 'placement_changed', placementId: seat, placementRevision: 2, placementEffect: 'released' });
      insertDecision(db, { id: 'D' + id, task: target, source, at: verdictAt, origin, actor: options.direct ? 'user' : 'agent',
        actorTask: options.direct ? null : 'T2', actorPlacement: options.direct ? null : parent.placementId,
        actorRun: options.direct ? null : 'R1', actorContext: null, subjectRequest: requestId,
        subjectRun: runId, subjectLog: report, question: null, taken: { ...taken, aspects: [], ...(taken.cause === 'other' ? { note: 'Synthetic result' } : {}) } });
    }
    return seat;
  };
  const ok: Taken = { code: 'adopted', cause: null }, fix: Taken = { code: 'fix', cause: 'shortfall' };
  work(2, -10, fix);
  const seat = work(3, -9, ok);
  work(3, -8, fix, { seat });
  work(3, -7, fix);
  work(4, -6, fix);
  work(5, -5, { code: 'redo', cause: 'misread' }, { owner: true });
  work(6, -4, ok, { owner: true });
  work(7, -3, ok, { fromPlacement: true });
  work(8, -2, { code: 'dropped', cause: 'other' });
  work(8, -1, ok);
  work(9, -1, { code: 'fix', cause: 'external' });
  const unjudged = work(10, -5, null);
  work(10, -2, ok, { seat: unjudged });
  work(11, -1, ok, { unnamed: true });
  work(12, -70, fix);
  work(12, -1, fix); // A recent duplicate cannot displace an earlier verdict outside the window.
  work(2, -1, ok, { owner: true, direct: true });
}

test('policy rule history counts the first result of each placement and each task once per value', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'rule-history-')), root = join(temp, 'workspace');
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const original = createOriginal({ ...profiles.small, seed: 'rule-history' }, join(temp, 'cache')).root;
  try { copyWorkspace(original, root); } finally { removeWorkspace(original); }
  const db = new DatabaseSync(controlDatabasePath(root), { enableForeignKeyConstraints: true });
  try {
    seed(db);
    const launch = { rule, modelId: model, effort, agent: 'fixture' };
    const line = ruleHistoryLine(db, 'T2', launch, false);
    assert.ok(line);
    assert.match(line, /recent OK 3, NG 2 .*threshold reached.*Restore.*or ask/);
    assert.match(ruleHistoryLine(db, 'T2', launch, true) ?? '', /owner rework 1\/1 accepted/);
    t.diagnostic(line);
  } finally { db.close(); }
  const server = await startServer(root, 0);
  try {
    const help = await cliRun(server.url, ['analysis', 'rules', '-h']);
    assert.equal(help.code, 0, help.stderr);
    assert.match(help.stdout, /Direct owner rework.*sent back after submission/);
    assert.match(help.stdout, /Access/);
    const args = ['analysis', 'rules', '--project', 'P1', '--time-zone', 'UTC'];
    const listed = await cliRun(server.url, args);
    assert.equal(listed.code, 0, listed.stderr);
    const result = analysisRulesViewSchema.parse(JSON.parse(listed.stdout));
    assert.equal(result.head.project, 'P1');
    assert.equal(result.head.timeZone, 'UTC');
    assert.equal(result.head.period.to, result.head.today);
    const group = { rule, agent: null, model, effort };
    const named = { ...group, period: { ok: 4, ng: 3, other: 1 }, recent: { ok: 3, ng: 2 }, thresholdReached: true };
    assert.deepEqual(result.results, [named, { ...group, rule: null, period: { ok: 1, ng: 0, other: 0 },
      recent: { ok: 1, ng: 0 }, thresholdReached: false }]);
    assert.deepEqual(result.ownerRework, [{ ...group, accepted: 1, reworked: 1, share: 1 }]);
    const filtered = await cliRun(server.url, [...args, '--rule', rule, '--period', 'today']);
    assert.equal(filtered.code, 0, filtered.stderr);
    const current = analysisRulesViewSchema.parse(JSON.parse(filtered.stdout));
    assert.deepEqual(current.results, [{ ...named, period: { ok: 0, ng: 0, other: 0 } }]);
    t.diagnostic(listed.stdout.trim());
  } finally {
    await server.close();
    removeWorkspace(root);
  }
});
