import { runNumber as numberOfRun } from '@alpacawork/contract/run';
import { readFileSync, writeFileSync, closeSync, constants, openSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parse, stringify } from 'yaml';
import { tryLock, unlock } from '@alpacawork/core';
import { openControlDatabase, taskHash } from '@alpacawork/db';
import { RUN_FILES } from '@alpacawork/contract/run';
import { taskLogSchema } from '@alpacawork/raw/task-log-schema';
import { RunStore } from '@alpacawork/runs';
import { fixtureAgentSetting, inertFixtureLaunch } from '../../tests/helpers/agent-stub.ts';
import { record } from '../../tests/runs-fixtures.ts';
import { copyWorkspace, createOriginal, profiles } from './fixture.ts';
/**
 * Development-only: one turn of a parent's work drawn in the working card, with each way a request, a Run and a report
 * meet. T300 asks four children at once and does not run now:
 *
 *   T301 reports as asked, after asking a member of its own; T302 asks you, goes on once answered, and takes in T300's
 *   next request while it runs; T303 asks you and works on since the answer; T304 fails, is asked again and reports.
 *
 * Every time is relative to now and every text is fictional. The Run still going is held by this process, which ends by itself.
 *
 *   node scripts/dev-fixtures/flow-scene.ts --dest /absolute/new/root --hold-seconds 1800   then serve that root while it holds.
 */
const { values } = parseArgs({ options: { dest: { type: 'string' }, 'hold-seconds': { type: 'string', default: '1800' } } });
if (!values.dest) throw Error('--dest is required');
const root = values.dest;
copyWorkspace(createOriginal({ ...profiles.small, seed: 'synthetic-v1' }).root, root);
const config = parse(readFileSync(join(root, 'config.yaml'), 'utf8'));
// Enabled so the Tasks read as placed, on a command that does nothing; nothing launches by itself.
for (const id of ['claude'] as const) config.agents[id] = { ...fixtureAgentSetting(id), command: '/usr/bin/false' };
config.limits = { ...config.limits, automatic_per_placement: 0 };
writeFileSync(join(root, 'config.yaml'), stringify(config));

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const internal = (n: number) => `flow-task-${n}`;
const owner = (n: number) => `flow-owner-${n}`;
const TASKS: { n: number; parent?: number; title: string; state: string }[] = [
  { n: 300, title: 'Make the payment history easier to follow', state: 'doing' },
  { n: 301, parent: 300, title: 'Keep the answered line beside the details', state: 'done' },
  { n: 302, parent: 300, title: 'Balance the section of answers', state: 'done' },
  { n: 303, parent: 300, title: 'Connect the flow to the conversation', state: 'doing' },
  { n: 304, parent: 300, title: 'Replace the up and down arrows', state: 'done' },
];
const running: string[] = [];
const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
try {
  db.exec('BEGIN IMMEDIATE');
  const project = db.prepare(`SELECT id FROM tasks WHERE kind='project' LIMIT 1`).get()!.id as string;
  const insertRequest = db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state,wait_cycle_id,head_run_id)
    VALUES(?,?,?,1,?,'continue',?,?,?,?,'queued',?,?)`);
  const insertRun = db.prepare(`INSERT INTO runs(id,record,prompt,result,result_state) VALUES(?,?,?,?,?)`);
  const insertLog = db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES(?,?,?,?)');
  const insertReturn = db.prepare(`INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,hold_reason,created_at) VALUES(?,?,?,?,NULL,?,NULL,?)`);
  const ordinal = new Map<number, number>();
  let logs = 0, runNumber = 3000, requests = 0, returns = 0;
  const log = (n: number, entry: Record<string, unknown>) => {
    const parsed = taskLogSchema.parse({ id: `flow-log-${++logs}`, title: null, description: null, fromState: null, toState: null, ...entry });
    insertLog.run(parsed.id, internal(n), ordinal.get(n) ?? 0, JSON.stringify(parsed));
    ordinal.set(n, (ordinal.get(n) ?? 0) + 1);
    return parsed.id;
  };
  const placed = (placement: string) => ({ kind: 'placement', placementId: placement });
  const coordinator = { kind: 'main', provider: 'claude', conversationId: 'flow-conversation', message: 'flow-message' };
  db.prepare('INSERT INTO agents(id,created_at) VALUES(?,?)').run('flow-agent-member', ago(200));
  for (const task of TASKS) {
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,revision,created_at,updated_at)
      VALUES(?,'task',?,?,?,?,'active',?,0,?,NULL,1,?,?)`).run(internal(task.n), task.n, task.parent ? internal(task.parent) : project, project, task.title,
      task.state, task.parent ? 0 : 1, ago(75), ago(75));
    db.prepare('INSERT INTO task_values(task_id,field_id,value) VALUES(?,?,?)').run(internal(task.n), 'goal', JSON.stringify(task.title));
    db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at) VALUES(?,?,?,?,1,1,?)`).run(owner(task.n), `T${task.n}`, 'fixture-agent', 'claude', ago(75));
    log(task.n, { kind: 'created', at: ago(75), title: 'Task created', actor: task.parent ? placed(owner(task.parent)) : { kind: 'human' }, toState: 'todo', userRequested: !task.parent });
  }
  db.prepare('INSERT INTO wait_cycles(id,task_id,opened_at,closed_at) VALUES(?,?,?,NULL)').run('flow-wait-300', 'T300', ago(70));
  db.prepare('INSERT INTO wait_cycles(id,task_id,opened_at,closed_at) VALUES(?,?,?,NULL)').run('flow-wait-301', 'T301', ago(62));
  db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at) VALUES(?,?,?,?,0,1,?)`).run('flow-member-301', 'T301', 'flow-agent-member', 'claude', ago(62));

  type Ask = { task: number; at: number; body: string; author: Record<string, unknown>; purpose?: 'instruction' | 'return_continuation'; placement?: string; head?: string };
  const ask = ({ task, at, body, author, purpose = 'instruction', placement = owner(task), head }: Ask) => {
    const id = `flow-request-${++requests}`, wait = purpose === 'instruction' && author.kind === 'placement' ? `flow-wait-${(author.placementId as string).replace('flow-owner-', '')}` : null;
    insertRequest.run(id, `T${task}`, placement, taskHash(internal(task), 1), body, purpose, JSON.stringify(author), ago(at), wait, head ? numberOfRun(head) : null);
    return id;
  };
  /** A Run for a request from `from` minutes ago: ended `to` minutes ago, or still going when `to` is null. */
  const run = (task: number, request: string, from: number, to: number | null, more: { caller?: string; resumes?: string; state?: 'succeeded' | 'failed' | 'joined'; into?: string; placement?: string } = {}) => {
    const id = `R${++runNumber}`, state = to === null ? 'running' : more.state ?? 'succeeded', placement = more.placement ?? owner(task);
    insertRun.run(runNumber, JSON.stringify(record(id, { task: `T${task}`, placementId: placement, requestId: request, agent: 'claude', role: placement === owner(task) ? 'owner' : 'worker', cwd: root,
      state, reason: state === 'failed' ? 'exit' : null, created_at: ago(from), started_at: state === 'joined' ? null : ago(from), ended_at: to === null ? null : ago(to),
      ...(more.caller && { caller: { run: more.caller } }), ...(more.resumes && { resumes: more.resumes }), ...(more.into && { into: more.into }),
      ...(to === null ? { pids: { manager: 1, agent: 2 } } : state === 'joined' ? {} : { pids: { manager: null, agent: 2 }, exit: { code: state === 'failed' ? 1 : 0, signal: null } }),
      launch: inertFixtureLaunch('claude', { model: 'opus', effort: 'medium' }) })), 'This is a fictional request.', to === null ? null : 'This is a fictional result.', to === null ? 'pending' : 'present');
    if (to === null) running.push(id);
    return id;
  };
  const done = (task: number, at: number, runId: string, title: string, closes: string[]) => {
    const id = log(task, { kind: 'reported', at: ago(at), title, description: 'This is a fictional report.', actor: placed(owner(task)), fromState: 'doing', toState: 'done', runId });
    for (const request of closes) insertReturn.run(`flow-return-${++returns}`, request, 'T300', 'succeeded', id, ago(at));
  };
  const question = (task: number, at: number, runId: string, title: string) => log(task, { kind: 'asked', at: ago(at), title, description: 'Choose one.', actor: placed(owner(task)), askedTo: null, runId,
    decide: [{ decide_kind: 'choose', decide_question: title, decide_choices: [{ decide_choice: 'A', decide_choice_detail: 'This is a fictional option.' }, { decide_choice: 'B', decide_choice_detail: 'This is a fictional option.' }] }] });
  const answer = (task: number, at: number, questionId: string) => {
    const id = log(task, { kind: 'answered', at: ago(at), actor: coordinator, questionId, answerParts: { source: 'user', items: [{ n: 1, kind: 'choice', choice: 1, recommended: true, words: false }], words: false } });
    insertReturn.run(`flow-return-${++returns}`, null, `T${task}`, 'answer', id, ago(at));
  };

  // The user asks T300; its owner asks the four children at once, and wakes again for what comes back.
  const start = ask({ task: 300, at: 70, body: 'Please improve how the payment history reads.', author: { kind: 'human' } });
  log(300, { kind: 'reported', at: ago(69.5), title: 'Started', actor: placed(owner(300)), fromState: 'todo', toState: 'doing' });
  const a1 = run(300, start, 70, 66);
  const wake = (at: number, previous: string) => run(300, ask({ task: 300, at, body: 'Returns and notices that arrived.', author: placed(owner(300)), purpose: 'return_continuation', head: previous }), at, at - 1, { caller: previous, resumes: previous });
  const asks = Object.fromEntries([301, 302, 303, 304].map(n => [n, ask({ task: n, at: 67, body: `Please ${TASKS.find(task => task.n === n)!.title.toLowerCase()}, and open a pull request.`, author: placed(owner(300)) })]));

  // T301: asks a member of its own, then reports as asked.
  const b1 = run(301, asks[301]!, 67, 48, { caller: a1 });
  const w1 = ask({ task: 301, at: 62, body: 'Please check the line on a phone.', author: placed(owner(301)), placement: 'flow-member-301' });
  run(301, w1, 62, 56, { caller: b1, placement: 'flow-member-301' });
  done(301, 48, b1, 'The answered line now reaches the details (PR #261)', [asks[301]!]);
  const a2 = wake(47, a1);

  // T302: asks you, goes on once answered, takes in T300's next request while it runs, and reports.
  const c1 = run(302, asks[302]!, 67, 55, { caller: a1 });
  const q302 = question(302, 55, c1, 'Which layout for the answers');
  answer(302, 52, q302);
  const c2 = run(302, ask({ task: 302, at: 52, body: 'Returns and notices that arrived.', author: placed(owner(302)), purpose: 'return_continuation', head: c1 }), 52, 31, { caller: c1, resumes: c1 });
  const a3 = wake(45, a2);
  const more = ask({ task: 302, at: 44, body: 'Two sibling pull requests are open: build on them when you reach a break.', author: placed(owner(300)), head: c2 });
  run(302, more, 44, 44, { caller: a3, state: 'joined', into: c2 });
  done(302, 31, c2, 'Answers sit right under the result (PR #263)', [asks[302]!, more]);

  // T303: asks you, and works on since the answer.
  const d1 = run(303, asks[303]!, 67, 60, { caller: a1 });
  const q303 = question(303, 60, d1, 'Which way to show the link');
  answer(303, 20.2, q303);
  run(303, ask({ task: 303, at: 20.2, body: 'Returns and notices that arrived.', author: placed(owner(303)), purpose: 'return_continuation', head: d1 }), 20, null, { caller: d1, resumes: d1 });

  // T304: fails, is asked again, and reports.
  run(304, asks[304]!, 67, 63, { caller: a1, state: 'failed' });
  const again = ask({ task: 304, at: 40, body: 'The last try stopped: please try again.', author: placed(owner(300)) });
  const e2 = run(304, again, 40, 35, { caller: a3 });
  done(304, 35, e2, 'Every row now has the same dot (PR #262)', [asks[304]!, again]);
  wake(30, a3);

  db.prepare('UPDATE task_sequence SET next_number=?').run(400);
  db.prepare('UPDATE run_sequence SET next_number=?').run(runNumber + 1);
  db.exec('COMMIT');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.exec('PRAGMA journal_mode=DELETE');
} finally { db.close(); }

// A Run goes while its manager lock is held.
const store = new RunStore(root, { busyTimeoutMs: 1000 });
const held = running.map(id => {
  store.prepareFolder(id);
  const fd = openSync(join(store.folder(id), RUN_FILES.managerLock), constants.O_RDWR | constants.O_CREAT, 0o600);
  if (!tryLock(fd)) throw Error(`Manager lock of ${id} is taken`);
  return fd;
});
// Serve is this workspace's one writer.
store.close();
console.log(JSON.stringify({ root, open: 'T300', running }));
setTimeout(() => { for (const fd of held) { unlock(fd); closeSync(fd); } process.exit(0); }, Number(values['hold-seconds']) * 1000);
