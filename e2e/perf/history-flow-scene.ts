/**
 * The synthetic perf workspace's longest History (T2, about 4,900 records) given turns on top, for history-flow.ts: each
 * turn is your instruction (or the Coordinator's, every fifth after a dialogue with it), the owner's Run, its member's work
 * and report, and the owner's report. The newest turn is still at work: its owner's and member's Runs go while `hold`
 * keeps their manager locks. Every text is fictional; agents stay disabled, so nothing is launched.
 */
import { closeSync, constants, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { coordinatorRunRecordSchema, RUN_FILES, type RunActivity } from '@alpacawork/contract/run';
import type { RunId } from '@alpacawork/contract/fields';
import { openControlDatabase, taskHash } from '@alpacawork/db';
import { RunStore } from '@alpacawork/runs';
import { tryLock, unlock } from '@alpacawork/core';
import { taskLogSchema } from '@alpacawork/raw/task-log-schema';
import { inertFixtureLaunch } from '../../tests/helpers/agent-stub.ts';
import { record } from '../../tests/runs-fixtures.ts';

export const TURNS = 24;
const OWNER = 'fixture-placement-2', MEMBER = 'history-flow-member', CYCLE = 'history-flow-cycle', CONVERSATION = '10000000-0000-4000-8000-0000000000f2';
const launch = () => inertFixtureLaunch('codex', { model: 'gpt-6.2-sol', effort: 'high' });
const report = (n: number) => Array.from({ length: 3 }, (_, i) => `### Part ${i + 1}\nTurn ${n} checked **part ${i + 1}** of the work.\n\n- Result one\n- Result two\n- Result three\n`).join('\n');

/** Seeds `root` (a copy of the perf workspace), its newest turn `now - 1 minute`. Returns the Task and the Runs that go. */
export function seedHistoryFlow(root: string, now = Date.now()) {
  const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
  let owner = '', member = '';
  try {
    db.exec('BEGIN IMMEDIATE');
    const task = db.prepare(`SELECT id, revision FROM tasks WHERE external_id='T2'`).get() as { id: string; revision: number };
    const hash = taskHash(task.id, Number(task.revision));
    let runNumber = Number((db.prepare('SELECT MAX(id) n FROM runs').get() as { n: number }).n);
    let ordinal = Number((db.prepare('SELECT MAX(ordinal) n FROM task_log WHERE task_id=?').get(task.id) as { n: number }).n);
    let minute = -(TURNS * 8 + 2);
    const at = () => new Date(now + ++minute * 60_000).toISOString();
    const since = at();
    db.prepare('INSERT INTO agents(id,created_at) VALUES(?,?)').run(MEMBER, since);
    db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at) VALUES(?,'T2',?,'fixture',0,1,?)`).run(MEMBER, MEMBER, since);
    // The owner's requests belong to its Task's one wait cycle.
    const cycle = (db.prepare(`SELECT id FROM wait_cycles WHERE task_id='T2'`).get() as { id: string } | undefined)?.id
      ?? (db.prepare('INSERT INTO wait_cycles(id,task_id,opened_at) VALUES(?,?,?)').run(CYCLE, 'T2', at()), CYCLE);
    db.prepare('INSERT INTO coordinator_conversations(id,started_at) VALUES(?,?)').run(CONVERSATION, at());
    const insertRequest = db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state,wait_cycle_id)
      VALUES(?,'T2',?,1,?,'new',?,'instruction',?,?,'queued',?)`);
    const insertRun = db.prepare(`INSERT INTO runs(id,record,prompt,result,result_state) VALUES(?,?,?,?,?)`);
    const run = (placementId: string, requestId: string, role: 'owner' | 'worker', when: string, caller: string | null, going: boolean) => {
      const id = `R${++runNumber}`;
      insertRun.run(runNumber, JSON.stringify(record(id, { task: 'T2', placementId, requestId, agent: 'fixture', role, caller: caller ? { run: caller as RunId } : null, cwd: root,
        state: going ? 'running' : 'succeeded', created_at: when, started_at: when, ended_at: going ? null : when, exit: going ? null : { code: 0, signal: null },
        pids: going ? { manager: 1, agent: 2 } : { manager: null, agent: null }, launch: launch() })), 'Fictional prompt.', going ? null : 'Fictional result.', going ? 'pending' : 'present');
      return id;
    };
    const log = (entry: Record<string, unknown>) => {
      const parsed = taskLogSchema.parse(entry);
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES(?,?,?,?)').run(parsed.id, task.id, ++ordinal, JSON.stringify(parsed));
    };
    for (let n = 1; n <= TURNS; n++) {
      const going = n === TURNS, coordinator = n % 5 === 0;
      if (coordinator) {
        // You talk about the Task with the Coordinator, which then instructs its owner.
        const said = `history-flow-dialogue-${n}`, saidAt = at(), reply = ++runNumber;
        db.prepare(`INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state) VALUES(?,?,'new',?,'instruction',?,?,'queued')`)
          .run(said, CONVERSATION, `Turn ${n} question: how far along is the work?`, JSON.stringify({ kind: 'human' }), saidAt);
        insertRun.run(reply, JSON.stringify(coordinatorRunRecordSchema.parse({ ...record(`R${reply}`), task: null, placementId: null, requestId: said, agent: 'fixture', role: 'coordinator',
          caller: null, cwd: root, state: 'succeeded', reason: null, created_at: saidAt, started_at: saidAt, ended_at: saidAt, exit: { code: 0, signal: null },
          conversationId: CONVERSATION, message: { context: 'T2', attachments: [], intent: null }, launch: launch() })), 'Fictional prompt.', `Turn ${n} answer: half of it is done.`, 'present');
        db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES(?,?)').run(task.id, said);
      }
      const asked = `history-flow-request-${n}`, askedAt = at();
      const author = coordinator ? { kind: 'main', provider: 'claude', conversationId: CONVERSATION, quote: `Turn ${n} question` } : { kind: 'human' };
      insertRequest.run(asked, OWNER, hash, `Turn ${n} instruction: check the next part of the work.\n\n- Read the notes\n- Compare with the last result\n\nStop if the plan changes.`,
        JSON.stringify(author), askedAt, null);
      const ownerRun = run(OWNER, asked, 'owner', askedAt, null, going);
      const helped = `history-flow-member-request-${n}`, helpedAt = at();
      insertRequest.run(helped, MEMBER, hash, `Turn ${n}: list what changed.`, JSON.stringify({ kind: 'placement', placementId: OWNER }), helpedAt, cycle);
      const memberRun = run(MEMBER, helped, 'worker', helpedAt, ownerRun, going);
      if (going) { owner = ownerRun; member = memberRun; break; }
      log({ id: `history-flow-member-report-${n}`, kind: 'reported', at: at(), title: `Turn ${n} member note`, description: 'Three entries changed since the last result.',
        actor: { kind: 'placement', placementId: MEMBER }, fromState: null, toState: null, runId: memberRun });
      log({ id: `history-flow-report-${n}`, kind: 'reported', at: at(), title: `Turn ${n} report`, description: report(n),
        actor: { kind: 'placement', placementId: OWNER }, fromState: n === 1 ? 'todo' : 'doing', toState: 'done', runId: ownerRun });
    }
    db.prepare(`UPDATE tasks SET base_state='doing', revision=revision+1, updated_at=? WHERE id=?`).run(at(), task.id);
    db.prepare('UPDATE run_sequence SET next_number=?').run(runNumber + 1);
    db.exec('COMMIT');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally { db.close(); }
  return { task: 'T2', owner, member };
}

/** Holds the going Runs' manager locks, so serve sees them at work; `release` lets them go. */
export function hold(root: string, runs: string[]) {
  // The store is closed again at once: serve refuses a workspace another writer has open.
  const store = new RunStore(root, { busyTimeoutMs: 1000 });
  const folders = new Map(runs.map(id => [id, store.prepareFolder(id as RunId)]));
  store.close();
  const fds = runs.map(id => {
    const fd = openSync(join(folders.get(id)!, RUN_FILES.managerLock), constants.O_RDWR | constants.O_CREAT, 0o600);
    if (!tryLock(fd)) throw new Error(`Manager lock of ${id} is taken`);
    return fd;
  });
  /** The Run's latest output, as its agent would write it: what it is doing now. */
  const write = (id: string, activity: RunActivity) => writeFileSync(join(folders.get(id)!, RUN_FILES.activity), JSON.stringify(activity));
  const output = (id: string, text: string) => write(id, { at: new Date().toISOString(), kind: 'output',
    toolName: null, doing: null, note: { at: new Date().toISOString(), text }, context: null, steps: [] });
  return { output, write, release: () => { for (const fd of fds) { unlock(fd); closeSync(fd); } } };
}
