/** Routing reads decision history and complete return causes without loading mutable Task documents. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlStore, keepControlTables } from '@alpacawork/db';
import { RunStore } from '@alpacawork/runs';
import { MAX_INSTRUCTION_BYTES, questionsOf } from '@alpacawork/raw';
import type { TaskLog } from '@alpacawork/raw';
import type { RunId } from '@alpacawork/contract/fields';
import { storedTaskLogSchema } from '@alpacawork/raw/task-log-schema';
import { readRoutingTaskSteps, TaskRepository } from '@alpacawork/backend/test-dist/control/task-store.js';
import { closureOf, returnFacts, taskFactsOf, type RunFacts } from '@alpacawork/backend/test-dist/control/return-rules.js';
import { questionApplicable, questionSnapshot } from '@alpacawork/backend/test-dist/control/question-rules.js';
import { ReturnLifecycle } from '@alpacawork/backend/test-dist/control/return-lifecycle.js';
import { returnLines, returnLinesOf } from '@alpacawork/backend/test-dist/control/return-lines.js';
import { PlacementStore } from '@alpacawork/backend/test-dist/control/placements.js';
import { FileWriter } from '@alpacawork/backend/test-dist/raw/storage.js';
import { initializeControlFixture, seedFixtureTask } from './helpers/control-fixture.ts';
import { createFixtureRun } from './helpers/run-fixture.ts';
import { fields as runFields } from './runs-fixtures.ts';
import { finishRoutingRead } from '@alpacawork/backend/test-dist/control/routing-read-work.js';

/** The router's read of these seats, finished without yielding. */
const readRoutingTasks = (db: Parameters<typeof readRoutingTaskSteps>[0], ids: Parameters<typeof readRoutingTaskSteps>[1],
  seats: Parameters<typeof readRoutingTaskSteps>[2]) => finishRoutingRead(readRoutingTaskSteps(db, ids, seats));

test('routing facts preserve the first closing result, historical question applicability and delivered return text', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'routing-task-facts-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = new FileWriter(root);
  let project: string;
  try { files.save('config.yaml', null, Buffer.from('agents: {}\n')); project = initializeControlFixture(root); }
  finally { files.close(); }
  const ancestor = seedFixtureTask(root, project, 'Intermediate ancestor');
  const task = seedFixtureTask(root, ancestor.id, 'Routing facts');
  const control = new ControlStore(root), at = Date.now();
  try {
    control.write(db => {
      const uuid = String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(task.id)!.id);
      const base: TaskLog = { id: 'ordinary', kind: 'reported', at: new Date(at).toISOString(),
        actor: { kind: 'human' }, title: null, description: 'Ordinary comment body', fromState: null, toState: null };
      const entries: TaskLog[] = [base,
        { ...base, id: 'state', toState: 'error' },
        { ...base, id: 'move', kind: 'moved' },
        { ...base, id: 'question', kind: 'asked', actor: { kind: 'placement', placementId: 'synthetic-owner' },
          askedTo: ancestor.id, decide: [{ question: 'Which result?' }] },
        { ...base, id: 'answer', kind: 'answered', questionId: 'question' },
        { ...base, id: 'withdrawal', kind: 'question_withdrawn', questionId: 'question' },
        { ...base, id: 'expiry', kind: 'question_expired', questionId: 'question', closureReason: 'destination_invalid' },
        ...(['archived', 'deleted', 'restored'] as const).map(kind => ({ ...base, id: kind, kind })),
        { ...base, id: 'LSTARTR999', kind: 'linked', description: null },
        { ...base, id: 'LENDR999', kind: 'linked', description: null },
        { ...base, id: 'return-cause', actor: { kind: 'placement', placementId: 'synthetic-owner' },
          title: 'Fixed urgent note', description: 'Keep exact return words.', urgentReason: 'Needs attention' },
      ];
      const first = 2n ** 53n;
      const insert = db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)');
      // The closing result follows a complete ordinary-comment page, at ordinals unsafe to round to Number.
      for (let index = 0; index < 128; index++) {
        const entry = { ...base, id: `earlier-comment-${index}` };
        insert.run(entry.id, uuid, first + BigInt(index), JSON.stringify(storedTaskLogSchema.parse(entry)));
      }
      for (const [index, entry] of entries.entries()) insert.run(entry.id, uuid, first + 128n + BigInt(index),
        JSON.stringify(storedTaskLogSchema.parse({ ...entry, at: new Date(at + index * 1000).toISOString() })));
      for (const [id, from, until] of [[ancestor.id, 3250, 3800], [project, 3600, 3900]] as const) {
        const owner = String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(id)!.id);
        const next = Number(db.prepare('SELECT max(ordinal) AS n FROM task_log WHERE task_id=?').get(owner)!.n) + 1;
        for (const [index, kind, offset] of [[0, 'archived', from], [1, 'restored', until]] as const)
          insert.run(`${id}-${kind}`, owner, next + index, JSON.stringify(storedTaskLogSchema.parse({ ...base,
            id: `${id}-${kind}`, kind, at: new Date(at + offset).toISOString() })));
      }
      db.prepare(`INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at)
        VALUES (?,NULL,?,'urgent',NULL,?,?)`).run('synthetic-urgent-return', task.id, 'return-cause', base.at);
    });
    control.write(db => {
      const full = new TaskRepository(root, db).getMany([project, ancestor.id, task.id]);
      const partial = readRoutingTasks(db, [project, ancestor.id, task.id], [task.id]);
      const request = { id: 'synthetic-request', taskId: task.id, purpose: 'instruction' as const,
        author: { kind: 'human' as const }, submittedAt: new Date(at).toISOString(), deliveryState: 'queued' as const };
      const run: RunFacts = { id: 'R999' as RunId, task: task.id, role: 'owner', requestId: request.id,
        caller: null, state: 'running', reason: null, into: null, stop_requested: false, ended_at: null };
      const facts = (tasks: typeof partial) => returnFacts(tasks.map(item => taskFactsOf(item.meta, true)), [run]);
      const closed = closureOf(request, facts(partial));
      assert.deepEqual(closed, closureOf(request, facts(full)));
      assert.deepEqual(closed, { outcome: 'failed', runId: null, causeLogId: 'state' },
        'the first failure closes the Request before the later move');
      const applicable = (tasks: typeof partial, when: string) => {
        const own = tasks.find(item => item.id === task.id)!;
        const asked = questionsOf(own.meta.log).find(question => question.asked.id === 'question')!.asked;
        return questionApplicable(task.id, asked, questionSnapshot(tasks), when);
      };
      for (const [offset, expected] of [[3500, true], [3700, false], [3950, true], [4500, false]] as const) {
        const when = new Date(at + offset).toISOString();
        assert.equal(applicable(partial, when), applicable(full, when));
        assert.equal(applicable(partial, when), expected,
          'the containing project can suspend a historical question; an intermediate ancestor does not, and the answer closes it');
      }
      const store = new RunStore(root, { busyTimeoutMs: 1000 }, false, db);
      try {
        store.write(tx => {
          const rows = tx.returns(undefined, [task.id]);
          const text = (tasks: typeof partial) => returnLines(returnLinesOf(new ReturnLifecycle(db, tx, tasks), rows), MAX_INSTRUCTION_BYTES).body;
          assert.equal(text(partial), text(full));
          assert.ok(text(partial).includes('Needs attention'), 'the delivered wake retains the urgent reason');
        });
      } finally { store.close(); }
    });
  } finally { control.close(); }
});

function routingFixture(t: { after(cleanup: () => void): unknown }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'routing-history-narrow-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = new FileWriter(root);
  let project: string;
  try { files.save('config.yaml', null, Buffer.from('agents: {}\n')); project = initializeControlFixture(root); }
  finally { files.close(); }
  const relevant = seedFixtureTask(root, project, 'Relevant seat');
  const causeOnly = seedFixtureTask(root, project, 'Cause-only sibling');
  const placements = new PlacementStore(root);
  const place = (taskId: string) => placements.createAndPlace({ taskId, profileKey: 'fake', responsible: true }).placement;
  let relevantPlacement: { id: string; revision: number }, causeOnlyPlacement: { id: string; revision: number };
  try {
    relevantPlacement = place(relevant.id);
    causeOnlyPlacement = place(causeOnly.id);
  } finally { placements.close(); }
  return { root, project, relevant, causeOnly, relevantPlacement, causeOnlyPlacement };
}

function insertRequestLog(
  root: string,
  db: ControlStore['connection'],
  store: RunStore,
  tx: Parameters<Parameters<RunStore['write']>[0]>[0],
  taskId: string,
  placement: { id: string; revision: number },
  requestId: string,
  ordinal: bigint,
  submittedAt: string,
) {
  const hash = new TaskRepository(root, db).get(taskId).hash;
  tx.insertRequest({
    id: requestId, taskId, placementId: placement.id, placementRevision: placement.revision,
    taskHash: hash, waitCycleId: null, headRunId: null, mode: 'new', body: 'Work',
    purpose: 'instruction', author: { kind: 'human' }, submittedAt, deliveryState: 'queued',
  });
  createFixtureRun(store, tx, runFields({ task: taskId, placementId: placement.id, role: 'owner', requestId }), 'Work');
  const uuid = String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(taskId)!.id);
  db.prepare('INSERT INTO task_log(id,task_id,ordinal,request_id) VALUES (?,?,?,?)').run(requestId, uuid, ordinal, requestId);
}

test('narrow routing reads match filtered full history across transitions, decisions, boundaries and cause-only tasks', t => {
  const { root, project, relevant, causeOnly, relevantPlacement, causeOnlyPlacement } = routingFixture(t);
  const control = new ControlStore(root), at = Date.now();
  const iso = (offsetMs: number) => new Date(at + offsetMs).toISOString();
  const relevantCauseIds = new Set(['rel-cause-note', 'rel-cause-req']);
  const causeOnlyCauseIds = new Set(['sib-cause-req', 'sib-cause-note']);
  try {
    control.write(db => {
      const store = new RunStore(root, { busyTimeoutMs: 1000 }, false, db);
      try {
        store.write(tx => {
          const uuidOf = (externalId: string) => String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(externalId)!.id);
          const relUuid = uuidOf(relevant.id), sibUuid = uuidOf(causeOnly.id);
          const insert = db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)');
          const add = (taskUuid: string, ordinal: bigint, entry: TaskLog) =>
            insert.run(entry.id, taskUuid, ordinal, JSON.stringify(storedTaskLogSchema.parse(entry)));
          const base: TaskLog = {
            id: 'base', kind: 'reported', at: iso(0), actor: { kind: 'human' },
            title: null, description: 'note', fromState: null, toState: null,
          };

          const first = 2n ** 53n;
          add(relUuid, first + 1n, { ...base, id: 'rel-ordinary-comment', kind: 'reported', at: iso(100) });
          add(relUuid, first + 2n, { ...base, id: 'rel-ordinary-body', kind: 'body_updated', at: iso(150) });
          add(relUuid, first + 3n, { ...base, id: 'rel-doing', kind: 'reported', at: iso(200), toState: 'doing' });
          add(relUuid, first + 4n, {
            ...base, id: 'rel-hold', kind: 'reported', at: iso(300), toState: 'held',
            stage: { version: 1, baseState: 'doing', hold: true, policyVersion: 'v1', ruleId: 'hold', action: 'hold' },
          });
          add(relUuid, first + 5n, {
            ...base, id: 'rel-stage-boundary', kind: 'linked', at: iso(400), toState: null, description: null,
            stage: { version: 1, baseState: 'doing', hold: true, policyVersion: 'v1', ruleId: 'boundary', boundary: 'accepted_start', action: 'link' },
          });
          insertRequestLog(root, db, store, tx, relevant.id, relevantPlacement, 'rel-ordinary-req', first + 6n, iso(500));
          insertRequestLog(root, db, store, tx, relevant.id, relevantPlacement, 'rel-cause-req', first + 7n, iso(600));
          add(relUuid, first + 8n, {
            ...base, id: 'rel-unhold', kind: 'reported', at: iso(700), toState: 'doing',
            stage: { version: 1, baseState: 'doing', hold: false, policyVersion: 'v1', ruleId: 'unhold', action: 'unhold' },
          });
          add(relUuid, first + 9n, { ...base, id: 'rel-done', kind: 'reported', at: iso(800), toState: 'done' });
          add(relUuid, first + 10n, {
            ...base, id: 'rel-cause-note', kind: 'reported', at: iso(900),
            actor: { kind: 'placement', placementId: relevantPlacement.id },
            title: 'Urgent note', urgentReason: 'Needs look',
          });
          add(relUuid, first + 11n, { ...base, id: 'rel-moved', kind: 'moved', at: iso(1000) });
          add(relUuid, first + 12n, {
            ...base, id: 'rel-asked', kind: 'asked', at: iso(1100),
            actor: { kind: 'placement', placementId: relevantPlacement.id },
            askedTo: project, decide: [{ question: 'Pick one' }],
          });
          add(relUuid, first + 13n, { ...base, id: 'rel-answered', kind: 'answered', at: iso(1200), questionId: 'rel-asked' });
          add(relUuid, first + 14n, { ...base, id: 'rel-withdrawn', kind: 'question_withdrawn', at: iso(1300), questionId: 'rel-asked' });
          add(relUuid, first + 15n, { ...base, id: 'rel-expired', kind: 'question_expired', at: iso(1400), questionId: 'rel-asked', closureReason: 'destination_invalid' });
          add(relUuid, first + 16n, { ...base, id: 'LSTARTR888', kind: 'linked', at: iso(1500), description: null });
          add(relUuid, first + 17n, { ...base, id: 'LENDR888', kind: 'linked', at: iso(1600), description: null });

          db.prepare(`INSERT INTO result_decisions(id,task_id,source_id,at,origin,actor_kind,subject_log_id,code,aspects)
            VALUES (?,?,?,?,?,?,?,?,?)`)
            .run('dec-own-done', relevant.id, 'dec-src-1', iso(850), 'own_done', 'user', 'rel-done', 'adopted', '[]');

          // Cause-only sibling is not in the routing history set; only its return causes should be loaded,
          // preserving ordinal order and predecessor state for request causes.
          add(sibUuid, first + 1n, { ...base, id: 'sib-doing', kind: 'reported', at: iso(100), toState: 'doing' });
          add(sibUuid, first + 2n, {
            ...base, id: 'sib-hold', kind: 'reported', at: iso(200), toState: 'held',
            stage: { version: 1, baseState: 'doing', hold: true, policyVersion: 'v1', ruleId: 'hold', action: 'hold' },
          });
          add(sibUuid, first + 3n, { ...base, id: 'sib-ordinary-comment', kind: 'body_updated', at: iso(300) });
          insertRequestLog(root, db, store, tx, causeOnly.id, causeOnlyPlacement, 'sib-cause-req', first + 4n, iso(400));
          add(sibUuid, first + 5n, {
            ...base, id: 'sib-cause-note', kind: 'reported', at: iso(500),
            actor: { kind: 'placement', placementId: causeOnlyPlacement.id },
            title: 'Sibling cause', urgentReason: 'Sibling note',
          });

          const insReturn = db.prepare(`INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at)
            VALUES (?,NULL,?,?,NULL,?,?)`);
          insReturn.run('ret-rel-note', relevant.id, 'urgent', 'rel-cause-note', iso(900));
          insReturn.run('ret-rel-req', relevant.id, 'work_changed', 'rel-cause-req', iso(600));
          insReturn.run('ret-sib-req', relevant.id, 'work_changed', 'sib-cause-req', iso(400));
          insReturn.run('ret-sib-note', relevant.id, 'urgent', 'sib-cause-note', iso(500));
        });
      } finally { store.close(); }
    });

    control.read(db => {
      const ids = [project, relevant.id, causeOnly.id];
      const full = new TaskRepository(root, db).getMany(ids);
      const narrow = readRoutingTasks(db, ids, [relevant.id]);
      const routingKinds = new Set<TaskLog['kind']>([
        'moved', 'asked', 'answered', 'question_withdrawn', 'question_expired', 'archived', 'deleted', 'restored',
      ]);
      const forRouting = (event: TaskLog) => event.toState !== null || routingKinds.has(event.kind) ||
        event.stage?.boundary !== undefined || event.id.startsWith('LSTARTR') || event.id.startsWith('LENDR');
      const expected = new Map<string, TaskLog[]>([
        [project, full.find(item => item.id === project)!.meta.log.filter(forRouting)],
        [relevant.id, full.find(item => item.id === relevant.id)!.meta.log.filter(e => relevantCauseIds.has(e.id) || forRouting(e))],
        [causeOnly.id, full.find(item => item.id === causeOnly.id)!.meta.log.filter(e => causeOnlyCauseIds.has(e.id))],
      ]);

      for (const id of ids) {
        assert.deepEqual(narrow.find(item => item.id === id)!.meta.log, expected.get(id), `narrow routing log matches full history for ${id}`);
      }
      const relNarrow = narrow.find(item => item.id === relevant.id)!.meta.log;
      assert.ok(!relNarrow.some(e => e.id === 'rel-ordinary-comment' || e.id === 'rel-ordinary-body' || e.id === 'rel-ordinary-req'),
        'ordinary rows are omitted from routing history');
      assert.equal(relNarrow.find(e => e.id === 'rel-cause-req')?.fromState, 'held');
      assert.equal(relNarrow.find(e => e.id === 'rel-done')?.decisions?.[0]?.taken.code, 'adopted');
      const sibNarrow = narrow.find(item => item.id === causeOnly.id)!.meta.log;
      assert.deepEqual(sibNarrow.map(e => [e.id, e.fromState]), [['sib-cause-req', 'held'], ['sib-cause-note', null]]);
      // Full history readers remain unchanged and still see ordinary entries.
      const relFull = full.find(item => item.id === relevant.id)!.meta.log;
      assert.ok(relFull.some(e => e.id === 'rel-ordinary-comment') && relFull.some(e => e.id === 'rel-ordinary-req'));
    });
  } finally { control.close(); }
});

test('routing history stays bound to its SQLite read point even when KeptTable caches newer commits', t => {
  const { root, project, relevant } = routingFixture(t);
  const release = keepControlTables(root);
  t.after(release);
  const reader = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
  const writer = new ControlStore(root, { busyTimeoutMs: 1000 });
  const at = new Date().toISOString();
  try {
    const uuid = String(writer.read(db => db.prepare('SELECT id FROM tasks WHERE external_id=?').get(relevant.id)!.id));
    const entry = (id: string, toState: TaskLog['toState']) => JSON.stringify(storedTaskLogSchema.parse({
      id, kind: 'reported', at, actor: { kind: 'human' }, title: null, description: id, fromState: null, toState,
    }));

    reader.connection.exec('BEGIN');
    try {
      const before = readRoutingTasks(reader.connection, [project, relevant.id], [relevant.id])
        .find(item => item.id === relevant.id)!.meta.log;
      writer.write(db => {
        db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run('after-begin', uuid, 500, entry('after-begin', 'doing'));
      });
      // Advance KeptTable on another connection; the older routing snapshot must not observe it.
      writer.read(db => new TaskRepository(root, db).getMany([project, relevant.id]));
      const stillBefore = readRoutingTasks(reader.connection, [project, relevant.id], [relevant.id])
        .find(item => item.id === relevant.id)!.meta.log;
      assert.deepEqual(stillBefore, before, 'older read snapshot does not leak newer commits cached in KeptTable');
    } finally { reader.connection.exec('COMMIT'); }

    const afterCommit = reader.read(db => readRoutingTasks(db, [project, relevant.id], [relevant.id])
      .find(item => item.id === relevant.id)!.meta.log);
    assert.ok(afterCommit.some(e => e.id === 'after-begin'), 'new read snapshot observes the committed transition');
  } finally {
    reader.close();
    writer.close();
  }
});

test('routing history rejects malformed log rows and broken request references', t => {
  const { root, project, relevant, causeOnly, relevantPlacement, causeOnlyPlacement } = routingFixture(t);
  const control = new ControlStore(root), at = new Date().toISOString();
  try {
    const uuidOf = (externalId: string) =>
      String(control.connection.prepare('SELECT id FROM tasks WHERE external_id=?').get(externalId)!.id);
    const relUuid = uuidOf(relevant.id), sibUuid = uuidOf(causeOnly.id);
    const relevantHash = new TaskRepository(root, control.connection).get(relevant.id).hash;
    // Seed a valid request cause on the cause-only sibling so predecessor state validation is exercised.
    control.write(db => {
      const store = new RunStore(root, { busyTimeoutMs: 1000 }, false, db);
      try {
        store.write(tx => {
          insertRequestLog(root, db, store, tx, causeOnly.id, causeOnlyPlacement, 'sib-cause-req', 300n, at);
          db.prepare(`INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at)
            VALUES (?,NULL,?,'work_changed',NULL,?,?)`).run('ret-sib-req', relevant.id, 'sib-cause-req', at);
        });
      } finally { store.close(); }
    });

    const expectReject = (label: string, corrupt: (db: ControlStore['connection']) => void, pattern?: RegExp) => {
      control.connection.exec('BEGIN IMMEDIATE');
      try {
        corrupt(control.connection);
        assert.throws(() => readRoutingTasks(control.connection, [project, relevant.id, causeOnly.id], [relevant.id]), pattern, label);
      } finally { control.connection.exec('ROLLBACK'); }
    };

    expectReject('missing toState on relevant stored row', db => {
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run('bad-missing-tostate', relUuid, 200,
        JSON.stringify({ id: 'bad-missing-tostate', kind: 'reported', at, actor: { kind: 'human' }, title: null, description: 'bad', fromState: null }));
    });
    expectReject('unknown kind on relevant stored row', db => {
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run('bad-unknown-kind', relUuid, 200,
        JSON.stringify({ id: 'bad-unknown-kind', kind: 'unknown_kind', at, actor: { kind: 'human' }, title: null, description: 'bad', fromState: null, toState: null }));
    });
    expectReject('non-object stage on relevant stored row', db => {
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run('bad-stage', relUuid, 200,
        JSON.stringify({ id: 'bad-stage', kind: 'reported', at, actor: { kind: 'human' }, title: null, description: 'bad', fromState: null, toState: null, stage: 'bad' }));
    });
    expectReject('duplicate-key invalid toState on relevant stored row', db => {
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run('bad-dup-tostate', relUuid, 200,
        `{"id":"bad-dup-tostate","kind":"reported","at":${JSON.stringify(at)},"actor":{"kind":"human"},"title":null,"description":"bad","fromState":null,"toState":null,"toState":"bogus_state"}`);
    });
    expectReject('duplicate-key invalid stage on relevant stored row', db => {
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run('bad-dup-stage', relUuid, 200,
        `{"id":"bad-dup-stage","kind":"reported","at":${JSON.stringify(at)},"actor":{"kind":"human"},"title":null,"description":"bad","fromState":null,"toState":null,"stage":{},"stage":"bad"}`);
    });
    expectReject('cause request reference without admitted Run', db => {
      db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run('bad-req-no-run', relevant.id, relevantPlacement.id, relevantPlacement.revision, relevantHash, 'new', 'Work',
          'instruction', JSON.stringify({ kind: 'human' }), at, 'queued');
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,request_id) VALUES (?,?,?,?)').run('bad-req-no-run', relUuid, 200, 'bad-req-no-run');
      db.prepare(`INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at)
        VALUES (?,NULL,?,'work_changed',NULL,?,?)`).run('ret-bad-req', relevant.id, 'bad-req-no-run', at);
    }, /has no admitted Run/);
    expectReject('malformed cause row on cause-only task', db => {
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run('bad-sib-cause', sibUuid, 200,
        JSON.stringify({ id: 'bad-sib-cause', kind: 'reported', at, actor: { kind: 'human' }, title: null, description: 'bad', fromState: null }));
      db.prepare(`INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at)
        VALUES (?,NULL,?,'work_changed',NULL,?,?)`).run('ret-sib-bad', relevant.id, 'bad-sib-cause', at);
    });
    expectReject('invalid preceding toState before request cause on cause-only task', db => {
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run('bad-sib-prev-state', sibUuid, 250,
        JSON.stringify({ id: 'bad-sib-prev-state', kind: 'reported', at, actor: { kind: 'human' }, title: null, description: 'bad', fromState: null, toState: 'bogus_state' }));
    });
    expectReject('invalid preceding stage before request cause on cause-only task', db => {
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run('bad-sib-prev-stage', sibUuid, 250,
        JSON.stringify({ id: 'bad-sib-prev-stage', kind: 'reported', at, actor: { kind: 'human' }, title: null, description: 'bad', fromState: null, toState: null, stage: 'bad' }));
    });
    expectReject('cause row with duplicate-key mismatched JSON id spoofing another task cause', db => {
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run('note-A', relUuid, 200,
        JSON.stringify({ id: 'note-A', kind: 'reported', at, actor: { kind: 'placement', placementId: relevantPlacement.id }, title: 'First', description: 'T1', fromState: null, toState: null, urgentReason: 'First' }));
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run('note-B', sibUuid, 200,
        `{"id":"note-B","kind":"reported","at":${JSON.stringify(at)},"actor":{"kind":"placement","placementId":${JSON.stringify(causeOnlyPlacement.id)}},"title":"Second","description":"T2","fromState":null,"toState":null,"urgentReason":"Second","id":"note-A"}`);
      db.prepare(`INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at)
        VALUES (?,NULL,?,'urgent',NULL,?,?)`).run('ret-note-A', relevant.id, 'note-A', at);
      db.prepare(`INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at)
        VALUES (?,NULL,?,'urgent',NULL,?,?)`).run('ret-note-B', relevant.id, 'note-B', at);
      assert.throws(() => new TaskRepository(root, db).events(['note-B']), /mismatched id/);
    }, /mismatched id/);
  } finally { control.close(); }
});

test('sparse request predecessor lookup stays bounded as earlier history and same-task requests grow', t => {
  const tailGap = 30;
  const tailIds = ['req-tail-1', 'req-tail-2', 'req-tail-3', 'req-tail-4', 'req-tail-5', 'req-tail-6'];
  const allIds = ['req-mid-1', 'req-mid-2', ...tailIds];

  const measure = (earlierComments: number) => {
    const { root, project, relevant, causeOnly, causeOnlyPlacement } = routingFixture(t);
    const control = new ControlStore(root), at = Date.now();
    const iso = (offsetMs: number) => new Date(at + offsetMs).toISOString();
    try {
      control.write(db => {
        const store = new RunStore(root, { busyTimeoutMs: 1000 }, false, db);
        try {
          store.write(tx => {
            const sibUuid = String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(causeOnly.id)!.id);
            const insert = db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)');
            let ordinal = 1;
            const add = (entry: TaskLog) =>
              insert.run(entry.id, sibUuid, ordinal++, JSON.stringify(storedTaskLogSchema.parse(entry)));
            const base: TaskLog = {
              id: 'base', kind: 'reported', at: iso(0), actor: { kind: 'human' },
              title: null, description: 'note', fromState: null, toState: null,
            };

            for (let i = 0; i < earlierComments; i++) add({ ...base, id: `pre-${i}`, at: iso(ordinal) });
            add({ ...base, id: 'state-doing', at: iso(ordinal), toState: 'doing' });
            for (let i = 0; i < 5; i++) add({ ...base, id: `mid-note-${i}`, at: iso(ordinal) });
            for (const id of ['req-mid-1', 'req-mid-2']) {
              insertRequestLog(root, db, store, tx, causeOnly.id, causeOnlyPlacement, id, BigInt(ordinal++), iso(ordinal));
            }
            for (let i = 0; i < earlierComments; i++) add({ ...base, id: `gap-${i}`, at: iso(ordinal) });
            add({
              ...base, id: 'state-held', at: iso(ordinal), toState: 'held',
              stage: { version: 1, baseState: 'doing', hold: true, policyVersion: 'v1', ruleId: 'hold', action: 'hold' },
            });
            add({
              ...base, id: 'stage-only-boundary', kind: 'linked', at: iso(ordinal), toState: null, description: null,
              stage: { version: 1, baseState: 'doing', hold: true, policyVersion: 'v1', ruleId: 'boundary', boundary: 'accepted_start', action: 'link' },
            });
            for (let i = 0; i < tailGap; i++) add({ ...base, id: `tail-note-${i}`, at: iso(ordinal) });
            for (const id of tailIds) {
              insertRequestLog(root, db, store, tx, causeOnly.id, causeOnlyPlacement, id, BigInt(ordinal++), iso(ordinal));
            }
            const insReturn = db.prepare(`INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at)
              VALUES (?,NULL,?,'work_changed',NULL,?,?)`);
            for (const id of allIds) insReturn.run(`ret-${id}`, relevant.id, id, iso(ordinal + 10));
          });
        } finally { store.close(); }
      });

      return control.read(db => {
        const repo = new TaskRepository(root, db);
        const fullLog = repo.get(causeOnly.id).meta.log;
        const expectedStates = allIds.map(id => fullLog.find(e => e.id === id)!.fromState);
        assert.deepEqual(expectedStates, ['doing', 'doing', 'held', 'held', 'held', 'held', 'held', 'held']);

        let rows = 0;
        const wrapped = new WeakSet<object>();
        const prepare = db.prepare.bind(db);
        const hook = t.mock.method(db, 'prepare', function(sql: string) {
          const statement = prepare(sql);
          if (!wrapped.has(statement)) {
            wrapped.add(statement);
            const get = statement.get.bind(statement);
            statement.get = (...args) => { const row = get(...args); if (row !== undefined) rows++; return row; };
            const all = statement.all.bind(statement);
            statement.all = (...args) => { const result = all(...args); rows += result.length; return result; };
            const iterate = statement.iterate.bind(statement);
            statement.iterate = (...args) => {
              const inner = iterate(...args);
              return (function*() { for (const row of inner) { rows++; yield row; } })();
            };
          }
          return statement;
        });
        const count = <T>(work: () => T) => { rows = 0; const value = work(); return { value, rows }; };
        try {
          const singleTail = count(() => repo.events([tailIds[0]!]));
          assert.equal(singleTail.value.get(tailIds[0]!)?.fromState, 'held');

          const multiTail = count(() => repo.events(tailIds));
          assert.deepEqual(tailIds.map(id => multiTail.value.get(id)?.fromState), tailIds.map(() => 'held'));

          const allEvents = count(() => repo.events(allIds));
          assert.deepEqual(allIds.map(id => allEvents.value.get(id)?.fromState), expectedStates);

          const routing = count(() => readRoutingTasks(db, [project, relevant.id, causeOnly.id], [relevant.id])
            .find(item => item.id === causeOnly.id)!.meta.log);
          assert.deepEqual(routing.value.map(e => [e.id, e.fromState]), allIds.map((id, i) => [id, expectedStates[i]]));

          return {
            singleTailRows: singleTail.rows,
            multiTailRows: multiTail.rows,
            allEventsRows: allEvents.rows,
            routingRows: routing.rows,
          };
        } finally { hook.mock.restore(); }
      });
    } finally { control.close(); }
  };

  const shortHistory = measure(10);
  const longHistory = measure(200);
  assert.equal(longHistory.allEventsRows, shortHistory.allEventsRows,
    'adding earlier non-transition history does not increase sparse event reads');
  assert.equal(longHistory.routingRows, shortHistory.routingRows,
    'adding earlier non-transition history does not increase cause-only routing reads');
  assert.ok(longHistory.multiTailRows - longHistory.singleTailRows < tailGap,
    'adding same-task requests after the same transition does not rescan the preceding gap');
});

test('routing history matches JS JSON.parse semantics on duplicate JSON keys across transitions, stage, kind and cause-only state', t => {
  const { root, project, relevant, causeOnly, relevantPlacement, causeOnlyPlacement } = routingFixture(t);
  const control = new ControlStore(root), at = Date.now();
  const iso = (offsetMs: number) => new Date(at + offsetMs).toISOString();
  try {
    control.write(db => {
      const store = new RunStore(root, { busyTimeoutMs: 1000 }, false, db);
      try {
        store.write(tx => {
          const uuidOf = (externalId: string) => String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(externalId)!.id);
          const relUuid = uuidOf(relevant.id), sibUuid = uuidOf(causeOnly.id);
          const insert = db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)');

          // Duplicate keys where SQLite json_extract picks the first key while JS JSON.parse picks the last key.
          insert.run('dup-done', relUuid, 100,
            `{"id":"dup-done","kind":"reported","at":${JSON.stringify(iso(100))},"actor":{"kind":"human"},"title":null,"description":"done","fromState":null,"toState":null,"toState":"done"}`);
          insert.run('dup-stage-boundary', relUuid, 101,
            `{"id":"dup-stage-boundary","kind":"linked","at":${JSON.stringify(iso(200))},"actor":{"kind":"human"},"title":null,"description":null,"fromState":null,"toState":null,"stage":{},"stage":{"version":1,"baseState":"doing","hold":false,"policyVersion":"v1","ruleId":"r","boundary":"accepted_start","action":"link"}}`);
          insert.run('dup-kind-asked', relUuid, 102,
            `{"id":"dup-kind-asked","kind":"reported","kind":"asked","at":${JSON.stringify(iso(300))},"actor":{"kind":"placement","placementId":${JSON.stringify(relevantPlacement.id)}},"title":null,"description":"q","fromState":null,"toState":null,"askedTo":${JSON.stringify(project)},"decide":[{"question":"Pick?"}]}`);

          // Cause-only sibling with duplicate-key state transitions before a request cause.
          insert.run('sib-dup-done', sibUuid, 100,
            `{"id":"sib-dup-done","kind":"reported","at":${JSON.stringify(iso(100))},"actor":{"kind":"human"},"title":null,"description":"done","fromState":null,"toState":null,"toState":"done"}`);
          insert.run('sib-dup-stage', sibUuid, 101,
            `{"id":"sib-dup-stage","kind":"reported","at":${JSON.stringify(iso(200))},"actor":{"kind":"human"},"title":null,"description":"hold","fromState":null,"toState":null,"toState":"held","stage":{"version":1,"baseState":"doing","hold":false,"hold":true,"policyVersion":"v1","ruleId":"hold","action":"hold"}}`);
          insertRequestLog(root, db, store, tx, causeOnly.id, causeOnlyPlacement, 'sib-dup-req', 102n, iso(300));
          db.prepare(`INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at)
            VALUES (?,NULL,?,'work_changed',NULL,?,?)`).run('ret-sib-dup', relevant.id, 'sib-dup-req', iso(300));
        });
      } finally { store.close(); }
    });

    control.read(db => {
      const ids = [project, relevant.id, causeOnly.id];
      const full = new TaskRepository(root, db).getMany(ids);
      const narrow = readRoutingTasks(db, ids, [relevant.id]);
      const relNarrow = narrow.find(item => item.id === relevant.id)!.meta.log;
      const relFull = full.find(item => item.id === relevant.id)!.meta.log;
      assert.deepEqual(relNarrow, relFull, 'duplicate-key completion, stage boundary, and asked kind are never dropped');
      assert.equal(relNarrow.find(e => e.id === 'dup-done')?.toState, 'done');
      assert.equal(relNarrow.find(e => e.id === 'dup-stage-boundary')?.stage?.boundary, 'accepted_start');
      assert.equal(relNarrow.find(e => e.id === 'dup-kind-asked')?.kind, 'asked');

      const sibNarrow = narrow.find(item => item.id === causeOnly.id)!.meta.log;
      const sibFullReq = full.find(item => item.id === causeOnly.id)!.meta.log.find(e => e.id === 'sib-dup-req');
      assert.deepEqual(sibNarrow, [sibFullReq], 'cause-only request fromState matches full history under duplicate JSON keys');
      assert.equal(sibNarrow[0]?.fromState, 'held');
    });
  } finally { control.close(); }
});
