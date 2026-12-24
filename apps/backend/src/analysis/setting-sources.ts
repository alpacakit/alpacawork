/**
 * Where each kind of setting's edits, versions in effect and subjects are read from. Everything that differs between the
 * kinds is here; how changes are counted is `setting-changes.ts`. The control database is given open, and only read.
 */
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { checklistId, modelRuleKeySchema, modelWorkOrderStages, policyKey, requestModelPickSchema,
  type ModelRuleKey, type ModelRuleVersion, type RequestModelPick } from '@alpacawork/contract';
import { isRunEnded, type RunConditions, type RunState } from '@alpacawork/contract/run';
import type { SettingEdit } from '@alpacawork/contract/setting-changes';
import { TALLY_VERSION } from '../agents/adapters/tally.js';
import { eventsOfItems, foldChecklist } from '../control/checklist-events.js';
import { applyCatalogEvent, catalogScopesOf, registeredCheck, type Entry } from '../control/check-catalog-state.js';
import { normalizeHistoryActor, sameCheckContent, type HistoryScope } from '../control/change-history-record.js';
import { firstActiveModelVersion, modelRuleTitle, readModelVersions } from '../control/model-rules.js';
import { inProjects, projectChain, projectValues, type Projects } from '../control/task-store.js';
import { PERSONAL_SKILL_FOLDERS } from '../installation/agent-skill-links.js';
import type { FactLaunch, TaskNode, Unit } from './facts.js';
import { iso } from './rules.js';
import { mergePeriods, versionAt, type SettingKindRules, type SettingPoint, type SettingSpan, type SettingTimeline,
  type Subject, type Wanted } from './setting-changes.js';

export type SettingRead = {
  db: DatabaseSync;
  nodes: ReadonlyMap<string, TaskNode>;
  /** The top tasks of the counted projects. */
  units: readonly Unit[];
  /** Every launch of the counted projects' Tasks. */
  launches: readonly FactLaunch[];
  /** The projects whose subjects and Runs are counted. */
  counted: Projects;
  /** The projects whose settings can reach what is counted: the counted ones and those above the selected one. */
  reaching: Projects;
  /** The counted Runs that no Task holds and that keep what they ran under: those of automations. */
  automationRuns(): readonly { id: string; started: number | null }[];
  /** What a Run ran under, or null when it has no record of it. */
  conditions(run: string): RunConditions | null;
};
export type SourceTimeline = SettingTimeline & {
  /** What its reader must be able to read to see it; null for what the counted Runs themselves show. */
  access: HistoryScope | null;
};
export type OpenedSource = {
  timelines: readonly SourceTimeline[];
  /**
   * The subjects of the settings asked that began in their periods, each with every Run its result rests on; the caller
   * keeps the Runs its reader counts. When a result came out is not bounded.
   */
  subjects(wanted: Wanted): Iterable<Subject>;
};
export type SettingSource = SettingKindRules & {
  /** What `open` needs read one Run at a time, yielding after each so that a long reading can pause. */
  prepare?(read: SettingRead): Iterable<void>;
  open(read: SettingRead): OpenedSource;
};

type Action = SettingEdit['action'];
type HistoryRow = { seq: number; targetId: string; title: string; action: string; actor: string | null; task: string | null;
  reasonId: number | null; at: number; version: number | null };
const EDIT_ACTIONS: ReadonlySet<string> = new Set<Action>(['created', 'updated', 'activated', 'removed', 'restored']);

/**
 * The column by which an entry names the version it made, for the kinds that have one, and the indexed column its
 * entries are picked by.
 */
const HISTORY_COLUMNS = { check: ['after_check_seq', 'target_id'],
  policy: ['after_policy_version_id', 'after_policy_version_id'],
  'model-rule': ['after_model_version_id', 'after_model_version_id'], automation: ['NULL', 'target_id'] } as const;

/** The entries of one kind for the settings or versions named, by the kind's picking column. */
function historyRows(db: DatabaseSync, kind: keyof typeof HISTORY_COLUMNS, of: readonly (string | number)[]): HistoryRow[] {
  const [version, picked] = HISTORY_COLUMNS[kind];
  return db.prepare(`SELECT seq,target_id AS targetId,title,action,actor,task,reason_id AS reasonId,at,${version} AS version
    FROM change_history WHERE kind=? AND ${picked} IN (SELECT value FROM json_each(?)) ORDER BY seq`)
    .all(kind, JSON.stringify(of)) as HistoryRow[];
}

/** An edit saved at a known time, told by its change history entry where one holds it. */
function recorded(id: string, at: number, action: Action, row: HistoryRow | undefined,
  made: { actor?: string | null; task?: string | null } = {}): SettingPoint {
  return { id, at, atBasis: 'recorded', lastSeenBefore: null,
    action: row && EDIT_ACTIONS.has(row.action) ? row.action as Action : action,
    actor: row?.actor ?? made.actor ?? null, task: row?.task ?? made.task ?? null,
    history: row?.seq ?? null, reasonId: row?.reasonId ?? null, supported: true };
}

/** `projectChain`, read once for each project. */
function chains(db: DatabaseSync) {
  const found = new Map<string | null, (string | null)[]>();
  return (project: string | null) => {
    let chain = found.get(project);
    if (!chain) found.set(project, chain = projectChain(db, project));
    return chain;
  };
}

/** The result of a task the user requested: whether it was accepted with no correction. */
function taskResult(unit: Unit) {
  const { requestedAt, acceptedAt, passed } = unit.outcome, ended = unit.node.state === 'done' || unit.node.state === 'stopped';
  return { began: Date.parse(requestedAt), settled: acceptedAt ? Date.parse(acceptedAt) : null,
    ended: acceptedAt !== null || ended, positive: acceptedAt ? passed : null };
}

/** Whether a subject of `target` begun at `time` was asked for. */
const covers = (wanted: Wanted, target: string, time: number) =>
  wanted.get(target)?.some(period => time >= period.from && time < period.to) ?? false;
const askedPeriods = (wanted: Wanted) => mergePeriods([...wanted.values()].flat());
/** SQL: `column` falls in a period any setting asked counts; binds `periodValues(wanted)`. */
const inPeriods = (column: string) =>
  `EXISTS (SELECT 1 FROM json_each(?) w WHERE ${column}>=w.value->>0 AND ${column}<w.value->>1)`;
const periodValues = (wanted: Wanted) =>
  JSON.stringify(askedPeriods(wanted).map(period => [iso(period.from), iso(period.to)]));
/** SQL: the periods of each setting asked, as the table `asked`; binds `askedValues(wanted)`. */
const ASKED = `WITH asked(setting,since,until) AS MATERIALIZED (SELECT value->>0,value->>1,value->>2 FROM json_each(?))`;
const askedValues = (wanted: Wanted) => JSON.stringify([...wanted]
  .flatMap(([setting, periods]) => periods.map(period => [setting, iso(period.from), iso(period.to)])));
/** SQL: `covers`, for a row not yet read: `column` falls in a period asked of the setting `setting` names. */
const coversRow = (setting: string, column: string) =>
  `EXISTS (SELECT 1 FROM asked WHERE asked.setting=${setting} AND ${column}>=asked.since AND ${column}<asked.until)`;

function requestedUnits(read: SettingRead, wanted: Wanted) {
  const periods = askedPeriods(wanted);
  return read.units.filter(unit => {
    const requested = Date.parse(unit.outcome.requestedAt);
    return unit.node.requested && periods.some(period => requested >= period.from && requested < period.to);
  });
}

// Policies

const policies: SettingSource = {
  kind: 'policy', measure: 'accepted-as-is', basis: 'approximate', countsWithoutVersion: true,
  open(read) {
    const rows = read.db.prepare(`SELECT id,project,text,created_at FROM policy_versions WHERE ${inProjects('project')}
      ORDER BY id`).all(...projectValues(read.reaching));
    const history = new Map(historyRows(read.db, 'policy', rows.map(row => Number(row.id))).map(row => [row.version, row]));
    const settings = new Map<string | null, SourceTimeline>();
    for (const row of rows) {
      const project = row.project === null ? null : String(row.project);
      const targetId = policyKey(project), at = Date.parse(String(row.created_at)), text = String(row.text);
      let setting = settings.get(project);
      const first = !setting;
      if (!setting) settings.set(project, setting = { target: { id: targetId, title: targetId, project }, identity: targetId,
        recordedFrom: null, initial: { version: null, content: null }, edits: [], spans: [], access: { kind: 'policy', targetId, project } });
      const made = history.get(Number(row.id)), id = `policy:${row.id}`;
      if (made) setting.target.title = made.title;
      setting.edits.push(recorded(id, at, !text ? 'removed' : first ? 'created' : 'updated', made));
      setting.spans.push({ from: at, version: text ? String(row.id) : null, content: text || null, cause: { by: 'edit', edit: id } });
    }
    const timelines = [...settings.values()], chain = chains(read.db);
    return {
      timelines,
      *subjects(wanted) {
        const asked = timelines.filter(timeline => wanted.has(timeline.target.id));
        for (const unit of requestedUnits(read, wanted)) {
          const reached = chain(unit.node.project), runs = unit.launches.map(run => run.id), result = taskResult(unit);
          for (const timeline of asked)
            if (reached.includes(timeline.target.project) && covers(wanted, timeline.target.id, result.began)) yield {
              target: timeline.target.id, ref: { kind: 'task', task: unit.node.id }, runs, ...result,
              version: { state: 'known', id: versionAt(timeline, result.began).version },
            };
        }
      },
    };
  },
};

// Checks

/** One registration of a check, followed through the events: its versions are the events that changed what it holds. */
type CheckSetting = SourceTimeline & {
  held: ReturnType<typeof registeredCheck>;
  /** Each event from which another content holds, with the version the registration has from then on. */
  versions: { seq: number; version: string | null }[];
  contents: { mark: string; check: NonNullable<ReturnType<typeof registeredCheck>> }[];
};

function checkSettings(read: SettingRead) {
  const { db } = read;
  const scopes = new Map(catalogScopesOf(db, read.reaching).map(scope => [scope.uuid, scope]));
  const rows = db.prepare(`SELECT seq,project_task_id,entry,kind,definition,at,actor,source_task_id
    FROM check_catalog_events WHERE kind<>'folder'
      AND (project_task_id IS NULL OR project_task_id IN (SELECT value FROM json_each(?))) ORDER BY seq`)
    .all(JSON.stringify([...scopes.keys()]));
  const history = new Map(historyRows(db, 'check', [...new Set(rows.map(row => String(row.entry)))])
    .map(row => [row.version, row]));
  const entries = new Map<string, Entry>(), settings = new Map<string, CheckSetting>(), followers = new Map<string, Set<string>>();
  const external = (uuid: unknown) => uuid === null ? null
    : db.prepare('SELECT external_id FROM tasks WHERE id=?').get(String(uuid))?.external_id as string | undefined ?? null;

  /** Reads one registration again after event `seq`; true when what it holds changed. */
  const reread = (id: string, seq: number, at: number, cause: SettingSpan['cause']) => {
    const entry = entries.get(id)!, setting = settings.get(id)!;
    const held = registeredCheck(entry, entry.link && entries.get(entry.link.global), 0);
    const before = setting.held;
    if (held === undefined ? before === undefined : before !== undefined && sameCheckContent(before, held)) return false;
    setting.held = held;
    let mark: string | null = null;
    if (held) {
      mark = setting.contents.find(known => sameCheckContent(known.check, held))?.mark ?? null;
      if (mark === null) setting.contents.push({ mark: mark = String(seq), check: held });
      setting.target.title = held.text;
    }
    const version = held ? String(seq) : null;
    setting.versions.push({ seq, version });
    setting.spans.push({ from: at, version, content: mark, cause });
    return true;
  };

  for (const row of rows) {
    const seq = Number(row.seq), id = String(row.entry), at = Date.parse(String(row.at));
    const scope = scopes.get(row.project_task_id as string | null)!;
    let entry = entries.get(id);
    if (!entry) {
      entries.set(id, entry = { id, scope, revision: seq });
      settings.set(id, { target: { id, title: id, project: scope.id }, identity: id, recordedFrom: null,
        initial: { version: null, content: null }, edits: [], spans: [], access: { kind: 'check', targetId: id, project: scope.id },
        held: undefined, versions: [], contents: [] });
    }
    const followed = entry.link?.global, existed = settings.get(id)!.held !== undefined;
    applyCatalogEvent(entry, seq, { kind: row.kind, detail: row.definition === null ? null : JSON.parse(String(row.definition)) } as
      Parameters<typeof applyCatalogEvent>[2]);
    if (followed !== entry.link?.global) {
      if (followed) followers.get(followed)?.delete(id);
      if (entry.link) followers.set(entry.link.global, (followers.get(entry.link.global) ?? new Set()).add(id));
    }
    const edit = `check:${seq}`;
    if (reread(id, seq, at, { by: 'edit', edit })) {
      const setting = settings.get(id)!;
      const action: Action = setting.held === undefined ? 'removed' : row.kind === 'restored' ? 'restored'
        : existed || setting.edits.length ? 'updated' : 'created';
      const made = history.get(seq);
      setting.edits.push(recorded(edit, at, action, made, made ? {} : {
        actor: normalizeHistoryActor(JSON.parse(String(row.actor))), task: external(row.source_task_id) }));
    }
    for (const follower of followers.get(id) ?? []) reread(follower, seq, at, { by: 'inherited' });
  }
  return [...settings.values()];
}

const checks: SettingSource = {
  kind: 'check', measure: 'first-check-ok', basis: 'exact', countsWithoutVersion: false,
  open(read) {
    const timelines = checkSettings(read);
    const byId = new Map(timelines.map(timeline => [timeline.target.id, timeline]));
    return {
      timelines,
      *subjects(wanted) {
        const added = read.db.prepare(`${ASKED}
          SELECT e.task_id AS uuid,t.external_id AS task,e.item
          FROM checklist_events e JOIN tasks t ON t.id=e.task_id LEFT JOIN tasks p ON p.id=t.project_task_id
          WHERE e.kind='added' AND ${inProjects('p.external_id')} AND (
            ${coversRow("e.detail->>'$.source.check'", 'e.at')} OR
            ${coversRow("e.detail->>'$.source.global.check'", 'e.at')})`)
          .all(askedValues(wanted), ...projectValues(read.counted));
        const tasks = new Map(added.map(row => [String(row.uuid), String(row.task)]));
        const items = added.map(row => [String(row.uuid), Number(row.item)] as const);
        for (const [uuid, events] of eventsOfItems(read.db, items)) {
          const task = tasks.get(uuid)!, folded = foldChecklist(events);
          const node = read.nodes.get(task);
          const ended = !node || node.state === 'done' || node.state === 'stopped' || node.lifecycle === 'deleted';
          const excluded = new Set(folded.items.filter(item => item.status === 'excluded').map(item => item.id));
          for (const event of events) {
            if (event.kind !== 'added' || excluded.has(checklistId(event.item))) continue;
            const source = event.detail.source;
            if (source.kind !== 'catalog') continue;
            // An item made from a check that follows a global one is a subject of both: the global one's words are in it.
            const followed = source.global && source.global.check !== source.check ? source.global : undefined;
            const under = [[source.check, Math.max(source.revision, source.global?.revision ?? 0)] as const,
              ...followed ? [[followed.check, followed.revision] as const] : []]
              .filter(([check]) => covers(wanted, check, Date.parse(event.at)));
            const verdict = events.find(each => each.item === event.item && each.seq > event.seq && folded.counted.has(each.seq));
            const runs = [...new Set([event.run, verdict?.run].flatMap(run => run ? [run] : []))];
            for (const [check, seen] of under) {
              const version = byId.get(check)!.versions.filter(each => each.seq <= seen).at(-1);
              yield {
                target: check, ref: { kind: 'check-item', task, item: checklistId(event.item) }, runs,
                began: Date.parse(event.at), settled: verdict ? Date.parse(verdict.at) : null, ended: !!verdict || ended,
                positive: verdict ? verdict.kind === 'ok' : null,
                version: version ? { state: 'known', id: version.version } : { state: 'unreadable' },
              };
            }
          }
        }
      },
    };
  },
};

// Automations

const automations: SettingSource = {
  kind: 'automation', measure: 'automation-done', basis: 'exact', countsWithoutVersion: false,
  open(read) {
    // A global automation runs in each project, so it is read whatever is counted. One of a project runs in it alone.
    const rows = read.db.prepare(`SELECT c.automation_id AS uuid,c.revision,c.kind,c.actor,c.digest,c.at,a.external_id AS id,a.name,
        p.external_id AS project FROM automation_changes c JOIN automations a ON a.id=c.automation_id
        LEFT JOIN tasks p ON p.id=a.project_task_id
      WHERE c.kind IN ('created','saved','restored','enabled','deleted') AND (a.project_task_id IS NULL OR ${inProjects('p.external_id')})
      ORDER BY c.automation_id,c.revision`).all(...projectValues(read.counted));
    const history = new Map(historyRows(read.db, 'automation', [...new Set(rows.map(row => String(row.id)))])
      .map(row => [`${row.targetId}\0${row.at}\0${row.action}`, row]));
    const settings = new Map<string, SourceTimeline & {
      /** The version each `enabled` change made live, by its revision. */
      activations: Map<number, string> }>();
    for (const row of rows) {
      const project = row.project === null ? null : String(row.project);
      const uuid = String(row.uuid), target = String(row.id), revision = Number(row.revision), at = Date.parse(String(row.at));
      let setting = settings.get(uuid);
      if (!setting) settings.set(uuid, setting = { target: { id: target, title: String(row.name), project }, identity: target,
        recordedFrom: null, initial: { version: null, content: null }, edits: [], spans: [],
        access: { kind: 'automation', targetId: target, project }, activations: new Map() });
      const id = `automation:${target}:${revision}`;
      const edit = (action: Action, historyAction: string = action) => setting.edits.push(recorded(id, at, action,
        history.get(`${target}\0${Math.trunc(at)}\0${historyAction}`), { actor: normalizeHistoryActor(row.actor) }));
      const boundary = (version: string | null, content: string | null) =>
        setting.spans.push({ from: at, version, content, cause: { by: 'edit', edit: id } });
      if (row.kind === 'enabled') {
        const digest = String(row.digest), current = setting.spans.at(-1);
        if (current?.content !== digest) {
          edit('activated');
          boundary(String(revision), digest);
        }
        setting.activations.set(revision, setting.spans.at(-1)!.version!);
      } else if (row.kind === 'deleted') {
        if (setting.spans.at(-1)?.content != null) {
          edit('removed');
          boundary(null, null);
        }
      } else edit(row.kind === 'created' ? 'created' : row.kind === 'restored' ? 'restored' : 'updated');
    }
    const timelines = [...settings.values()];
    return {
      timelines,
      *subjects(wanted) {
        const asked = new Map([...settings].filter(([, setting]) => wanted.has(setting.target.id)));
        const byUuid: Wanted = new Map([...asked].map(([uuid, setting]) => [uuid, wanted.get(setting.target.id)!]));
        const live = read.db.prepare(`${ASKED}
          SELECT r.automation_id AS uuid,r.number,r.activation_revision,r.state,r.at,r.finished_at
          FROM automation_runs r LEFT JOIN tasks p ON p.id=r.project_task_id
          WHERE r.automation_id IN (SELECT setting FROM asked) AND r.mode='live' AND r.state<>'skipped'
            AND ${coversRow('r.automation_id', 'r.at')} AND ${inProjects('p.external_id')}
          ORDER BY r.automation_id,r.number`)
          .all(askedValues(byUuid), ...projectValues(read.counted));
        const called = calledRuns(read.db,
          live.map(row => [asked.get(String(row.uuid))!.target.id, Number(row.number)] as const));
        for (const row of live) {
          const setting = asked.get(String(row.uuid))!;
          const version = setting.activations.get(Number(row.activation_revision));
          const positive = row.state === 'done' ? true : row.state === 'failed' ? false : null;
          const ended = row.finished_at !== null;
          yield {
            target: setting.target.id, ref: { kind: 'automation-run', automation: setting.target.id, run: Number(row.number) },
            runs: called.get(`${setting.target.id}\0${row.number}`) ?? [],
            began: Date.parse(String(row.at)), settled: ended && positive !== null ? Date.parse(String(row.finished_at)) : null,
            ended, positive, version: version === undefined ? { state: 'unreadable' } : { state: 'known', id: version },
          };
        }
      },
    };
  },
};

/**
 * Narrows `runs` to those with no Request, as every automation Run is. It is indexed, so the thousands of coordinator
 * Runs, which have no Task either, are not read to find the few automation ones.
 */
export const NO_REQUEST = 'request_id IS NULL';

/** The Runs that each automation run named, by automation ID and run number, called. */
function calledRuns(db: DatabaseSync, runs: readonly (readonly [automation: string, number: number])[]) {
  const called = new Map<string, string[]>();
  if (!runs.length) return called;
  // `runs` has no index by automation.
  for (const row of db.prepare(`SELECT id,automation_id AS automation,automation_run_number AS number FROM runs
    WHERE ${NO_REQUEST} AND (automation_id,automation_run_number) IN (SELECT value->>0,value->>1 FROM json_each(?))
    ORDER BY id`).all(JSON.stringify(runs))) {
    const key = `${row.automation}\0${row.number}`, list = called.get(key);
    if (list) list.push(`R${row.id}`);
    else called.set(key, [`R${row.id}`]);
  }
  return called;
}

// Skills

const personalFolder = (folder: string) =>
  PERSONAL_SKILL_FOLDERS.find(known => folder.replaceAll('\\', '/').endsWith(`/${known}`)) ?? folder;

/** The personal skills a Run read, under the folder's name without the home it is in. */
function personalSkills(conditions: RunConditions | null) {
  const found = conditions?.skills.find(folder => folder.scope === 'personal');
  return found && { folder: personalFolder(found.folder), items: found.items };
}

type SkillSetting = SourceTimeline & { folder: string };

/** Every counted Run that may show what a skill held: a Task's or an automation's. */
const observers = (read: SettingRead) => [...read.launches, ...read.automationRuns()];

/**
 * What a folder's Runs last showed of one skill, and when: its digest, null while it was not listed, and undefined while
 * it has been listed and never read.
 */
type Shown = { digest: string | null | undefined; at: number };

/** Each change of the digest a folder's Runs read under a name, in the order the Runs started. */
function skillSettings(read: SettingRead): SkillSetting[] {
  const observing = observers(read).flatMap(({ id, started }) => {
    const skills = started === null ? undefined : personalSkills(read.conditions(id));
    return skills ? [{ number: Number(id.slice(1)), at: started!, skills }] : [];
  }).sort((a, b) => a.at - b.at || a.number - b.number);

  const folders = new Map<string, { since: number; last: number; names: Map<string, Shown> }>();
  const settings = new Map<string, SkillSetting>(), digests = new Map<string, Set<string>>();
  for (const { at, skills: { folder, items } } of observing) {
    let seen = folders.get(folder);
    const earlier = seen?.last;
    if (!seen) folders.set(folder, seen = { since: at, last: at, names: new Map() });
    const { since, names } = seen;
    seen.last = at;

    const observe = (name: string, to: string | null) => {
      const { digest: from, at: lastSeen } = names.get(name)!;
      names.set(name, { digest: to, at });
      // The first digest read under a name that was there all along tells no change: what it held before is unknown.
      if (from === undefined || from === to) return;
      const key = `${folder}:${name}`;
      let setting = settings.get(key);
      if (!setting) {
        settings.set(key, setting = { folder, target: { id: key, title: name, project: null }, identity: name,
          recordedFrom: since, initial: { version: from, content: from }, edits: [], spans: [], access: null });
        digests.set(key, new Set(from === null ? [] : [from]));
      }
      const held = digests.get(key)!, id = `skill:${key}@${at}`;
      setting.edits.push({ id, at, atBasis: 'first-seen', lastSeenBefore: lastSeen, task: null, history: null,
        reasonId: null, actor: null, supported: true,
        action: to === null ? 'removed' : held.has(to) ? 'restored' : from === null ? 'created' : 'updated' });
      setting.spans.push({ from: at, version: to, content: to, cause: { by: 'edit', edit: id } });
      if (to !== null) held.add(to);
    };

    const listed = new Set(items.map(item => item.name));
    for (const name of names.keys()) if (!listed.has(name)) observe(name, null);
    for (const { name, digest } of items) {
      // A name the folder's earlier Runs never listed was not there at the last of them.
      if (!names.has(name)) names.set(name, earlier === undefined ? { digest: undefined, at } : { digest: null, at: earlier });
      // A digest that could not be read says only that the name is listed: what was last read stands.
      if (digest !== null) observe(name, digest);
    }
  }
  return [...settings.values()];
}

const skills: SettingSource = {
  kind: 'skill', measure: 'accepted-as-is', basis: 'approximate', countsWithoutVersion: false,
  *prepare(read) {
    for (const run of observers(read)) {
      if (run.started === null) continue;
      read.conditions(run.id);
      yield;
    }
  },
  open(read) {
    const timelines = skillSettings(read);
    return {
      timelines,
      *subjects(wanted) {
        const asked = timelines.filter(timeline => wanted.has(timeline.target.id));
        const units = requestedUnits(read, wanted);
        const used = new Map(read.db.prepare(`SELECT run_id,names FROM analysis_run_skills
          WHERE parser_version=? AND run_id IN (SELECT value FROM json_each(?))`)
          .all(TALLY_VERSION, JSON.stringify(units.flatMap(unit => unit.launches.map(run => Number(run.id.slice(1))))))
          .map(row => [`R${row.run_id}`, new Set(JSON.parse(String(row.names)) as string[])]));
        for (const unit of units) {
          const result = taskResult(unit);
          for (const timeline of asked) {
            if (!covers(wanted, timeline.target.id, result.began)) continue;
            const name = timeline.target.title;
            const using = unit.launches.filter(run => used.get(run.id)?.has(name)).map(run => run.id);
            if (!using.length) continue;
            const version = versionUsed(using.map(run => read.conditions(run)), name, timeline.folder);
            if (version) yield { target: timeline.target.id, ref: { kind: 'task', task: unit.node.id }, runs: using, ...result,
              version };
          }
        }
      },
    };
  },
};

/** Which version of a folder's skill the using Runs ran under; null when none of them used it from that folder. */
function versionUsed(using: readonly (RunConditions | null)[], name: string, folder: string): Subject['version'] | null {
  let fromFolder = false, unreadable = false, recorded = false;
  const digests = new Set<string>();
  for (const conditions of using) {
    if (!conditions) { unreadable = true; continue; }
    recorded = true;
    const personal = personalSkills(conditions), own = personal?.items.find(item => item.name === name);
    const project = conditions.skills.filter(each => each.scope === 'project').flatMap(each => each.items.filter(item => item.name === name));
    const found = [...own ? [own] : [], ...project].map(item => item.digest);
    // A name found only among the project's skills was not used from this personal folder.
    if (personal?.folder === folder && (own || !project.length)) fromFolder = true;
    if (!found.length || found.includes(null) || new Set(found).size > 1) unreadable = true;
    else digests.add(found[0]!);
  }
  // With no record at all, which folder it was cannot be told.
  if (recorded && !fromFolder) return null;
  return unreadable ? { state: 'unreadable' } : digests.size > 1 ? { state: 'mixed' } : { state: 'known', id: [...digests][0]! };
}

// Model rules

/** Which work and target a key is for, whichever project it is saved in. */
function stageOf(key: ModelRuleKey) {
  return JSON.stringify(modelRuleKeySchema.parse({ ...key, project: null }));
}

type ModelSetting = SourceTimeline & { key: ModelRuleKey };

function modelSettings(read: SettingRead, versions: readonly ModelRuleVersion[]) {
  const history = historyRows(read.db, 'model-rule', versions.map(version => version.id));
  const made = new Map(history.map(row => [row.version, row]));
  const rules = new Map<string, ModelRuleVersion[]>();
  for (const version of versions) {
    const id = JSON.stringify(version.key), saved = rules.get(id);
    if (saved) saved.push(version);
    else rules.set(id, [version]);
  }
  const chain = chains(read.db);
  const definition = (work: string) =>
    versions.filter(version => version.key.kind === 'row' && version.key.work === work).at(-1) ?? null;
  // Since when rules are recorded is one time for the workspace, whoever's rule the oldest version is.
  const first = read.db.prepare('SELECT min(created_at) AS at FROM model_rule_versions').get()!.at;
  const recordedFrom = first === null ? null : Date.parse(String(first));

  return [...rules.values()].map((saved): ModelSetting => {
    const { key } = saved[0]!;
    const targetId = made.get(saved[0]!.id)?.targetId ?? JSON.stringify(key);
    const supported = key.kind === 'order' && !key.coordinator;
    const projects = supported ? chain(key.project) : [];
    const savedIn = (project: string | null) => rules.get(JSON.stringify({ ...key, project })) ?? [];
    const effective = (at: string) => firstActiveModelVersion(projects, at, project => {
      const own = savedIn(project);
      return { latest: own.filter(version => version.createdAt <= at).at(-1) ?? null,
        versionOf: number => own.find(version => version.version === number) ?? null };
    });
    const spans: SettingSpan[] = [];
    const times = [...new Set(projects.flatMap(savedIn).flatMap(version => [version.createdAt, ...version.expiresAt ? [version.expiresAt] : []]))].sort();
    let current = null as ModelRuleVersion | null;
    for (const at of times) {
      const next = effective(at);
      if (next?.id === current?.id) continue;
      const own = saved.find(version => version.createdAt === at);
      const cause: SettingSpan['cause'] = own ? { by: 'edit', edit: `model-rule:${own.id}` }
        : { by: current?.expiresAt === at ? 'expiry' : 'inherited' };
      spans.push({ from: Date.parse(at), version: next ? String(next.id) : null,
        content: next ? JSON.stringify(next.content) : null, cause });
      current = next;
    }
    const edits = saved.map((version, index) => ({
      ...recorded(`model-rule:${version.id}`, Date.parse(version.createdAt),
        'cleared' in version.content ? 'removed' : index ? 'updated' : 'created', made.get(version.id)), supported }));
    // A rule saved before there was a change history is named as the history would name it.
    const title = saved.map(version => made.get(version.id)?.title).filter(Boolean).at(-1) ??
      modelRuleTitle(key, saved.at(-1)!, definition);
    return { key, target: { id: targetId, title, project: key.project }, identity: targetId, recordedFrom,
      initial: { version: null, content: null }, edits, spans, access: { kind: 'model-rule', targetId, project: key.project } };
  });
}

type Candidate = RequestModelPick['candidates'][number];
/** Sources that name an AI for this one request, ahead of any rule. */
const CHOSEN: ReadonlySet<string> = new Set(['request', 'placement', 'request_policy', 'placement_policy', 'selected']);

/** The candidates whose launch a Run's matches, the most exact ones. */
function candidatesOf(run: { agent: string; values: Record<string, unknown> }, candidates: readonly Candidate[]) {
  const matched = candidates.flatMap(candidate => {
    const values = Object.entries(candidate.effective).filter(([, value]) => value !== null);
    return candidate.agent === run.agent && values.every(([key, value]) => isDeepStrictEqual(run.values[key], value))
      ? [{ candidate, exact: values.length }] : [];
  });
  const most = Math.max(...matched.map(each => each.exact));
  return matched.filter(each => each.exact === most).map(each => each.candidate);
}

/** The rows of each request, in the order the query gave them. */
function byRequest<T extends Record<string, unknown>>(rows: readonly T[]) {
  const found = new Map<string, T[]>();
  for (const row of rows) {
    const list = found.get(String(row.request));
    if (list) list.push(row);
    else found.set(String(row.request), [row]);
  }
  return found;
}

const modelRules: SettingSource = {
  kind: 'model-rule', measure: 'request-adopted', basis: 'exact', countsWithoutVersion: true,
  open(read) {
    const versions = readModelVersions(read.db, read.reaching);
    const timelines = modelSettings(read, versions);
    const byVersion = new Map(versions.map(version => [version.id, version]));
    const parents = new Map(versions.flatMap(version => version.key.kind === 'row' && 'parent' in version.content
      ? [[version.key.work, version.content.parent] as const] : []));
    const chain = chains(read.db);
    return {
      timelines,
      *subjects(wanted) {
        const byStage = new Map<string, ModelSetting[]>();
        for (const timeline of timelines) {
          if (!wanted.has(timeline.target.id) || timeline.key.kind !== 'order' || timeline.key.coordinator) continue;
          const stage = stageOf(timeline.key), found = byStage.get(stage);
          if (found) found.push(timeline);
          else byStage.set(stage, [timeline]);
        }
        if (!byStage.size) return;
        // A request counts where it was made; a Task moves only within its project.
        const requests = read.db.prepare(`SELECT id,task_id,submitted_at,delivery_state,model_pick FROM requests
          WHERE model_pick IS NOT NULL AND task_id IS NOT NULL AND ${inPeriods('submitted_at')}
            AND model_pick->>'$.key.coordinator' IS NOT 1 AND ${inProjects("model_pick->>'$.project'")} ORDER BY submitted_at`)
          .all(periodValues(wanted), ...projectValues(read.counted)).flatMap(request => {
            const pick = requestModelPickSchema.parse(JSON.parse(String(request.model_pick)));
            const task = String(request.task_id);
            const stages = modelWorkOrderStages(pick.project, pick.key.work, pick.key.target,
              pick.key.work ? parents.get(pick.key.work) ?? null : null).map(stage => stageOf(stage.key));
            const places = chain(pick.project), began = Date.parse(String(request.submitted_at));
            const reached = stages.flatMap((stage, index) => (byStage.get(stage) ?? [])
              .filter(timeline => places.includes(timeline.key.project) && covers(wanted, timeline.target.id, began))
              .map(timeline => ({ timeline, index })));
            return reached.length ? [{ request, task, pick, stages, places, reached }] : [];
          });
        const named = JSON.stringify(requests.map(each => String(each.request.id)));
        const runsOf = byRequest(read.db.prepare(`SELECT request_id AS request,id,state,record->>'$.agent' AS agent,
            record->>'$.started_at' AS started,record->'$.launch.values' AS launched
          FROM runs WHERE request_id IN (SELECT value FROM json_each(?)) ORDER BY request_id,id`).all(named));
        const decisionsOf = byRequest(read.db.prepare(`SELECT subject_request_id AS request,code,at,subject_run_id
          FROM result_decisions WHERE subject_request_id IN (SELECT value FROM json_each(?))
            AND code IN ('adopted','fix','redo','dropped') ORDER BY at,rowid`).all(named));
        for (const { request, task, pick, stages, places, reached } of requests) {
          const id = String(request.id);
          const all = (runsOf.get(id) ?? []).map(row => ({ id: `R${row.id}`, state: row.state as RunState,
            started: row.started, agent: String(row.agent),
            values: JSON.parse(String(row.launched)) as Record<string, unknown> }));
          const decision = decisionsOf.get(id)?.[0];
          // The Run the verdict names; with no verdict naming one, every Run that started.
          const judged = decision?.subject_run_id ?? null;
          const ran = judged === null ? all.filter(run => run.started !== null) : all.filter(run => run.id === `R${judged}`);
          const runs = ran.map(run => run.id);
          const began = Date.parse(String(request.submitted_at));
          const positive = !decision || decision.code === 'dropped' ? null : decision.code === 'adopted';
          const waiting = ['queued', 'waiting_for_run', 'waiting_for_session'].includes(String(request.delivery_state));
          const ended = !!decision || !waiting && all.every(run => isRunEnded(run.state));
          // Only a Run tells which candidate was used: with none, the version the request ran under is not known.
          const used = ran.map(run => candidatesOf(run, pick.candidates));
          for (const { timeline, index } of reached) {
            const expected = versionAt(timeline, began).version;
            const classify = (candidate: Candidate): Subject['version'] => {
              if (candidate.version !== null && String(candidate.version) === expected) return { state: 'known', id: expected };
              if (CHOSEN.has(candidate.source) || candidate.named) return { state: 'bypassed' };
              const rule = candidate.version === null ? undefined : byVersion.get(candidate.version)?.key;
              const stage = rule ? stages.indexOf(stageOf(rule)) : stages.length;
              const nearer = rule ? places.indexOf(rule.project) - places.indexOf(timeline.key.project) : 0;
              if (stage < 0) return { state: 'unreadable' };
              if (stage < index || stage === index && nearer < 0) return { state: 'bypassed' };
              if (stage === index && nearer === 0) return { state: 'unreadable' };
              return expected === null ? { state: 'known', id: null } : { state: 'bypassed' };
            };
            // Every Run counted must have run under the same one.
            const found = used.flatMap(candidates => candidates.length ? candidates.map(classify) : [{ state: 'unreadable' as const }]);
            yield {
              target: timeline.target.id, ref: { kind: 'request', task, request: id }, runs,
              began, settled: positive === null ? null : Date.parse(String(decision!.at)), ended, positive,
              version: found.length && found.every(each => isDeepStrictEqual(each, found[0])) ? found[0]! : { state: 'unreadable' },
            };
          }
        }
      },
    };
  },
};

export const settingSources: readonly SettingSource[] = [policies, checks, automations, skills, modelRules];
