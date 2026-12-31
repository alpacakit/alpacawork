import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { controlDatabasePath, packagedMigrationFiles, standardMigrationHistorySQL } from '@alpacawork/db';

const at = '2026-12-20T09:00:00.000Z';
const person = '{"kind":"human"}';

/** The immediately preceding schema, with inert records and no production files. */
export function createModelRowMigrationScene(root: string) {
  const path = controlDatabasePath(root);
  mkdirSync(root, { mode: 0o700 });
  mkdirSync(dirname(path));
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
    db.exec(standardMigrationHistorySQL('control'));
    const record = db.prepare('INSERT INTO __drizzle_migrations(hash,created_at,name,applied_at) VALUES (?,?,?,?)');
    for (const migration of packagedMigrationFiles('control')) {
      if (migration.name === '20261221100000_model_row_tree') break;
      for (const sql of migration.sql) db.exec(sql);
      record.run(migration.hash, migration.folderMillis, migration.name, at);
    }
    const task = db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,settings,lifecycle,base_state,hold,revision,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,'active','todo',0,1,?,?)`);
    task.run('workspace', 'project', 1, null, null, 'Workspace', '{"color":"#596f8a"}', at, at);
    task.run('project', 'project', 2, 'workspace', null, 'Synthetic project', '{"color":"#55785d"}', at, at);
    task.run('build', 'task', 3, 'project', 'project', 'Build an example', null, at, at);
    db.prepare('UPDATE task_sequence SET next_number=4').run();

    const version = db.prepare(`INSERT INTO model_rule_versions
      (kind, project, role, work, version, content, state, origin, reason, change_id, created_at)
      VALUES (?,?,?,?,?,?,'normal','user','Synthetic order','migration-fixture',?)`);
    const policy = version.run('policy', 'P2', null, null, 1,
      JSON.stringify({ works: ['集計'], descriptions: [{ work: '集計', text: '集めて数える' }], exclude: [],
        efforts: [{ agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' }] }), at).lastInsertRowid;
    const defaultOrder = version.run('order', 'P2', 'owner', '*', 1,
      JSON.stringify({ prefix: [{ agent: 'codex' }], exclude: [], preferTo: [] }), at).lastInsertRowid;
    const winning = version.run('order', 'P2', 'make', '実装', 1,
      JSON.stringify({ prefix: [{ agent: 'claude', values: { model: 'opus' } }, 'stop'], preferTo: ['P2'],
        exclude: [{ agent: 'claude', model: 'sonnet', allowWork: ['設計'] }] }), at).lastInsertRowid;
    const discarded = version.run('order', 'P2', 'review', '実装', 1,
      JSON.stringify({ prefix: [{ agent: 'codex' }], exclude: [], preferTo: [] }), at).lastInsertRowid;
    const op = db.prepare('INSERT INTO change_operations(at,actor,kind) VALUES (?,?,?)')
      .run(Date.parse(at), 'human', 'model-rule').lastInsertRowid;
    const reason = db.prepare('INSERT INTO change_reasons(operation_id,source,body) VALUES (?,?,?)')
      .run(op, 'user', 'Synthetic order rationale').lastInsertRowid;
    const history = db.prepare(`INSERT INTO change_history
      (at,kind,target_id,project,title,action,actor,reason_id,after_model_version_id)
      VALUES (?,'model-rule',?,'P2',?,'created','human',?,?)`);
    const oldKey = (role: string, work: string) => ({ role, work, target: null });
    history.run(Date.parse(at), JSON.stringify({ kind: 'policy', project: 'P2' }), 'Common settings', reason, policy);
    history.run(Date.parse(at), JSON.stringify({ kind: 'order', project: 'P2', ...oldKey('make', '実装') }),
      'Implementation model', reason, winning);
    history.run(Date.parse(at), JSON.stringify({ kind: 'order', project: 'P2', ...oldKey('review', '実装') }),
      'Review model', reason, discarded);
    db.prepare(`INSERT INTO cli_operations(op_id,operation,fingerprint,status,response_json,committed_at)
      VALUES ('model-save','model/rules/set','synthetic-fingerprint',200,?,?)`).run(
      JSON.stringify({ changeId: 'migration-fixture', rows: ['make', 'review'].map((role, index) => ({
        key: { kind: 'order', project: 'P2', ...oldKey(role, '実装') },
        latestVersion: 1, activeVersion: Number(index === 0 ? winning : discarded),
      })) }), at);
    const key = oldKey('make', '実装');
    const input = { work: '実装', policyCandidates: [{ source: 'P2', project: 'P2', key, prefix: [{ agent: 'codex' }] }] };
    const placement = { project: 'P2', key, profile: null, userNamed: false, input };
    db.prepare('INSERT INTO agents(id,created_at) VALUES (?,?)').run('inert', at);
    db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at,ended_at,model_pick)
      VALUES ('placement','T3','inert','claude',1,1,?,?,?)`).run(at, at, JSON.stringify(placement));
    const excluded = [['work', Number(winning)], ['placement', null], ['root', Number(defaultOrder)], ['unavailable', null]]
      .map(([source, version], rank) => ({ agent: 'claude', source: 'work', rank, reason: `Set aside by ${source}`,
        excludedBy: { source, version, index: source === 'unavailable' ? null : 0 } }));
    const request = {
      project: 'P2', key, workVersion: Number(winning), rootVersion: Number(defaultOrder), policyVersions: [Number(policy)],
      candidates: [], excluded, selected: null, summary: 'Synthetic model receipt',
      inputs: { request: input, requestSelected: null, userNamed: false, automation: false,
        placement: { prefix: null, profile: null, userNamed: false, input } },
    };
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state,model_pick)
      VALUES ('request','T3','placement',1,?,'new','Build the example','instruction',?,?,'aborted',?)`)
      .run('a'.repeat(64), person, at, JSON.stringify(request));
    db.prepare('INSERT INTO runs(id,record) VALUES (7,?)').run(JSON.stringify({ id: 'R7', role: 'owner', state: 'succeeded',
      task: 'T3', placementId: 'placement', requestId: 'request', started_at: at, ended_at: at }));
    db.prepare("INSERT INTO deliverables(id,task_id,name,note,created_at) VALUES (4,'build','Example','',?)").run(at);
    db.prepare("INSERT INTO deliverable_versions(id,deliverable_id,number,created_at,source,run_id) VALUES (9,4,1,?,'run',7)").run(at);
    db.prepare("INSERT INTO deliverable_parts(id,kind,ref,repo) VALUES (5,'commit',?,'git@github.com:acme/app.git')").run('a'.repeat(40));
    db.prepare("INSERT INTO version_parts(version_id,role,label,ordinal,part_id) VALUES (9,'whole','commit',0,5)").run();
    const git = db.prepare(`INSERT INTO change_history(at,kind,target_id,project,title,action,actor,task,git_json,source_key)
      VALUES (?,'git',?,'P2',?,?,'run','T3',?,?)`);
    git.run(Date.parse(at), 'aaaaaaa', 'コミット aaaaaaa', 'referenced', JSON.stringify({ type: 'commit', ref: 'a'.repeat(40),
      url: `https://github.com/acme/app/commit/${'a'.repeat(40)}`, status: 'unknown', deliverable: 'D4', version: 1, part: 'commit' }), null);
    git.run(Date.parse(at), 'bbbbbbb', 'コミット bbbbbbb', 'committed',
      JSON.stringify({ type: 'commit', ref: 'bbbbbbbbb', url: null, status: 'unknown', branch: 'feature/example' }), 'run-git:R7:committed:bbbbbbbbb');
    const pr = 'https://github.com/acme/app/pull/7';
    git.run(Date.parse(at), 'PR#7', 'PR #7', 'merged', JSON.stringify({ type: 'pr', ref: pr, url: pr, status: 'merged' }), `run-git:R7:merged:${pr}`);
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Invalid old fixture references');
    db.exec('COMMIT');
  } finally { db.close(); }
  writeFileSync(`${root}/config.yaml`, JSON.stringify({
    agents: {
      claude: { command: '/usr/bin/false' },
      codex: { command: '/usr/bin/false' },
      'claude-chrome': { adapter: 'claude', command: '/usr/bin/false' },
    },
  }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [root, ...extra] = process.argv.slice(2);
  if (!root || !isAbsolute(root) || extra.length)
    throw new Error('Usage: node scripts/dev-fixtures/model-row-migration-scene.ts /absolute/new-workspace');
  createModelRowMigrationScene(root);
  console.log(JSON.stringify({ root }));
}
