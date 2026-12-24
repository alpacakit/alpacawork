/**
 * Where each kind of setting's edits, versions in effect and subjects are read from. Everything that differs between the
 * kinds is here; how changes are counted is `setting-changes.ts`. The control database is given open, and only read.
 */
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { checklistId, modelRuleKeySchema, modelWorkOrderStages, policyKey, requestModelPickSchema,
  type ModelRuleKey, type ModelRuleVersion, type RequestModelPick } from '@alpacawork/contract';
import { isRunEnded, type RunConditions, type RunRecord } from '@alpacawork/contract/run';
import type { SettingEdit } from '@alpacawork/contract/setting-changes';
import { TALLY_VERSION } from '../agents/adapters/tally.js';
import { eventsOf, foldChecklist } from '../control/checklist-events.js';
import { allCatalogProjects, applyCatalogEvent, registeredCheck, type Entry } from '../control/check-catalog-state.js';
import { normalizeHistoryActor, sameCheckContent, type HistoryScope } from '../control/change-history-record.js';
import { activeModelVersion, modelRuleTitle, readModelVersions } from '../control/model-rules.js';
import { projectsAbove } from '../control/task-store.js';
import { PERSONAL_SKILL_FOLDERS } from '../installation/agent-skill-links.js';
import { changeEvents, type ChangeRun } from './changes.js';
import type { FactLaunch, TaskNode, Unit } from './facts.js';
import { versionAt, type SettingKindRules, type SettingPoint, type SettingSpan, type SettingTimeline,
  type Subject } from './setting-changes.js';

export type SettingRead = {
  db: DatabaseSync;
  nodes: ReadonlyMap<string, TaskNode>;
  /** The top tasks of the counted projects. */
  units: readonly Unit[];
  /** Every launch of the counted projects. */
  launches: readonly FactLaunch[];
  /** Whether subjects and Runs of this project are counted; null is what ran in no project. */
  allows(project: string | null): boolean;
  /** Whether a setting of this project (null: global) can reach what is counted. */
  reaches(project: string | null): boolean;
  /** What a Run ran under, or null when it has no record of it. */
  conditions(run: string): RunConditions | null;
};
export type SourceTimeline = SettingTimeline & {
  /** What its reader must be able to read to see it; null for what the counted Runs themselves show. */
  access: HistoryScope | null;
};
export type OpenedSource = {
  timelines: readonly SourceTimeline[];
  /** The subjects of the settings named (by `target.id`) that began at `since` or later. */
  subjects(targets: ReadonlySet<string>, since: number): Iterable<Subject>;
};
export type SettingSource = SettingKindRules & { open(read: SettingRead): OpenedSource };

type Action = SettingEdit['action'];
type HistoryRow = { seq: number; targetId: string; title: string; action: string; actor: string | null; task: string | null;
  reasonId: number | null; at: number; check: number | null; policy: number | null; model: number | null };
const EDIT_ACTIONS: ReadonlySet<string> = new Set<Action>(['created', 'updated', 'activated', 'removed', 'restored']);

function historyRows(db: DatabaseSync, kind: 'check' | 'policy' | 'automation' | 'model-rule'): HistoryRow[] {
  return db.prepare(`SELECT seq,target_id AS targetId,title,action,actor,task,reason_id AS reasonId,at,
      after_check_seq AS "check",after_policy_version_id AS policy,after_model_version_id AS model
    FROM change_history WHERE kind=? ORDER BY seq`).all(kind) as HistoryRow[];
}

/** An edit saved at a known time, told by its change history entry where one holds it. */
function recorded(id: string, at: number, action: Action, row: HistoryRow | undefined,
  made: { actor?: string | null; task?: string | null } = {}): SettingPoint {
  return { id, at, atBasis: 'recorded', lastSeenBefore: null,
    action: row && EDIT_ACTIONS.has(row.action) ? row.action as Action : action,
    actor: row?.actor ?? made.actor ?? null, task: row?.task ?? made.task ?? null,
    history: row?.seq ?? null, reasonId: row?.reasonId ?? null, supported: true };
}

/** A project and the projects above it, then null for the global settings. */
function chains(db: DatabaseSync) {
  const found = new Map<string | null, (string | null)[]>([[null, [null]]]);
  return (project: string | null) => {
    let chain = found.get(project);
    if (!chain) found.set(project, chain = [project, ...projectsAbove(db, project!), null]);
    return chain;
  };
}

const unrecorded = (read: SettingRead, runs: readonly string[]) => () => runs.some(run => !read.conditions(run));

/** The result of a task the user requested: whether it was accepted with no correction. */
function taskResult(unit: Unit) {
  const { requestedAt, acceptedAt, passed } = unit.outcome, ended = unit.node.state === 'done' || unit.node.state === 'stopped';
  return { began: Date.parse(requestedAt), settled: acceptedAt ? Date.parse(acceptedAt) : null,
    ended: acceptedAt !== null || ended, positive: acceptedAt ? passed : null };
}

function requestedUnits(read: SettingRead, since: number) {
  return read.units.filter(unit => unit.node.requested && Date.parse(unit.outcome.requestedAt) >= since);
}

// Policies

const policies: SettingSource = {
  kind: 'policy', measure: 'accepted-as-is', basis: 'approximate', countsWithoutVersion: true, hasRuns: true,
  open(read) {
    const history = new Map(historyRows(read.db, 'policy').map(row => [row.policy, row]));
    const settings = new Map<string | null, SourceTimeline>();
    for (const row of read.db.prepare('SELECT id,project,text,created_at FROM policy_versions ORDER BY id').all()) {
      const project = row.project === null ? null : String(row.project);
      if (!read.reaches(project)) continue;
      const targetId = policyKey(project), at = Date.parse(String(row.created_at)), text = String(row.text);
      let setting = settings.get(project);
      const first = !setting;
      if (!setting) settings.set(project, setting = { target: { id: targetId, title: targetId, project }, recordedFrom: null,
        initial: { version: null, content: null }, edits: [], spans: [], access: { kind: 'policy', targetId, project } });
      const made = history.get(Number(row.id)), id = `policy:${row.id}`;
      if (made) setting.target.title = made.title;
      setting.edits.push(recorded(id, at, !text ? 'removed' : first ? 'created' : 'updated', made));
      setting.spans.push({ from: at, version: text ? String(row.id) : null, content: text || null, cause: { by: 'edit', edit: id } });
    }
    const timelines = [...settings.values()], chain = chains(read.db);
    return {
      timelines,
      *subjects(targets, since) {
        const wanted = timelines.filter(timeline => targets.has(timeline.target.id));
        for (const unit of requestedUnits(read, since)) {
          const reached = chain(unit.node.project), runs = unit.launches.map(run => run.id), result = taskResult(unit);
          for (const timeline of wanted) if (reached.includes(timeline.target.project)) yield {
            target: timeline.target.id, ref: { kind: 'task', task: unit.node.id }, runs, ...result,
            version: { state: 'known', id: versionAt(timeline, result.began).version }, unconfirmed: unrecorded(read, runs),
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
  const scopes = new Map(allCatalogProjects(db, { includeInactive: true }).map(scope => [scope.uuid, scope]));
  const history = new Map(historyRows(db, 'check').map(row => [row.check, row]));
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

  for (const row of db.prepare(`SELECT seq,project_task_id,entry,kind,definition,at,actor,source_task_id
    FROM check_catalog_events WHERE kind<>'folder' ORDER BY seq`).iterate()) {
    const seq = Number(row.seq), id = String(row.entry), at = Date.parse(String(row.at));
    const scope = scopes.get(row.project_task_id as string | null);
    if (!scope) continue;
    let entry = entries.get(id);
    if (!entry) {
      entries.set(id, entry = { id, scope, revision: seq });
      settings.set(id, { target: { id, title: id, project: scope.id }, recordedFrom: null, initial: { version: null, content: null },
        edits: [], spans: [], access: { kind: 'check', targetId: id, project: scope.id },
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
  return [...settings.values()].filter(setting => read.reaches(setting.target.project));
}

const checks: SettingSource = {
  kind: 'check', measure: 'first-check-ok', basis: 'exact', countsWithoutVersion: false, hasRuns: true,
  open(read) {
    const timelines = checkSettings(read);
    const byId = new Map(timelines.map(timeline => [timeline.target.id, timeline]));
    return {
      timelines,
      *subjects(targets, since) {
        const tasks = read.db.prepare(`SELECT DISTINCT e.task_id AS uuid,t.external_id AS task,p.external_id AS project
          FROM checklist_events e JOIN tasks t ON t.id=e.task_id LEFT JOIN tasks p ON p.id=t.project_task_id
          WHERE e.kind='added' AND e.at>=?`).all(new Date(since).toISOString());
        for (const { uuid, task, project } of tasks) {
          if (!read.allows(project as string | null)) continue;
          const events = eventsOf(read.db, String(uuid)), folded = foldChecklist(events);
          const added = new Map(events.filter(event => event.kind === 'added').map(event => [event.item, event]));
          const node = read.nodes.get(String(task));
          const ended = !node || node.state === 'done' || node.state === 'stopped' || node.lifecycle === 'deleted';
          const excluded = new Set(folded.items.filter(item => item.status === 'excluded').map(item => item.id));
          for (const [item, event] of added) {
            if (event.kind !== 'added' || excluded.has(checklistId(item))) continue;
            const source = event.detail.source;
            if (source.kind !== 'catalog' || Date.parse(event.at) < since) continue;
            // An item made from a check that follows a global one is a subject of both: the global one's words are in it.
            const followed = source.global && source.global.check !== source.check ? source.global : undefined;
            const under = [[source.check, Math.max(source.revision, source.global?.revision ?? 0)] as const,
              ...followed ? [[followed.check, followed.revision] as const] : []].filter(([check]) => targets.has(check));
            if (!under.length) continue;
            const verdict = events.find(each => each.item === item && each.seq > event.seq && folded.counted.has(each.seq));
            const runs = [...new Set([event.run, verdict?.run].flatMap(run => run ? [run] : []))];
            for (const [check, seen] of under) {
              const version = byId.get(check)!.versions.filter(each => each.seq <= seen).at(-1);
              yield {
                target: check, ref: { kind: 'check-item', task: String(task), item: checklistId(item) }, runs,
                began: Date.parse(event.at), settled: verdict ? Date.parse(verdict.at) : null, ended: !!verdict || ended,
                positive: verdict ? verdict.kind === 'ok' : null,
                version: version ? { state: 'known', id: version.version } : { state: 'unreadable' },
                unconfirmed: unrecorded(read, runs),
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
  kind: 'automation', measure: 'automation-done', basis: 'exact', countsWithoutVersion: false, hasRuns: true,
  open(read) {
    const history = new Map(historyRows(read.db, 'automation').map(row => [`${row.targetId}\0${row.at}\0${row.action}`, row]));
    const settings = new Map<string, SourceTimeline & { live: string | null; saved: boolean;
      /** The version each `enabled` change made live, by its revision. */
      activations: Map<number, string> }>();
    const rows = read.db.prepare(`SELECT c.automation_id AS uuid,c.revision,c.kind,c.actor,c.digest,c.at,a.external_id AS id,a.name,
        p.external_id AS project FROM automation_changes c JOIN automations a ON a.id=c.automation_id
        LEFT JOIN tasks p ON p.id=a.project_task_id
      WHERE c.kind IN ('created','saved','restored','enabled','deleted') ORDER BY c.automation_id,c.revision`).iterate();
    for (const row of rows) {
      const project = row.project === null ? null : String(row.project);
      // An automation runs in its own project, so a project above the counted ones has no runs to count.
      if (project !== null && !read.allows(project)) continue;
      const uuid = String(row.uuid), target = String(row.id), revision = Number(row.revision), at = Date.parse(String(row.at));
      let setting = settings.get(uuid);
      if (!setting) settings.set(uuid, setting = { target: { id: target, title: String(row.name), project }, recordedFrom: null,
        initial: { version: null, content: null }, edits: [], spans: [], access: { kind: 'automation', targetId: target, project },
        live: null, saved: false, activations: new Map() });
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
      *subjects(targets, since) {
        const runsOf = read.db.prepare('SELECT id FROM runs WHERE automation_id=? AND automation_run_number=? ORDER BY id');
        for (const [uuid, setting] of settings) {
          if (!targets.has(setting.target.id)) continue;
          for (const row of read.db.prepare(`SELECT r.number,r.activation_revision,r.state,r.at,r.finished_at,p.external_id AS project
            FROM automation_runs r LEFT JOIN tasks p ON p.id=r.project_task_id
            WHERE r.automation_id=? AND r.mode='live' AND r.state<>'skipped' AND r.at>=? ORDER BY r.number`)
            .all(uuid, new Date(since).toISOString())) {
            if (!read.allows(row.project as string | null)) continue;
            const version = setting.activations.get(Number(row.activation_revision));
            const runs = runsOf.all(setting.target.id, row.number!).map(run => `R${run.id}`);
            const positive = row.state === 'done' ? true : row.state === 'failed' ? false : null;
            const ended = row.finished_at !== null;
            yield {
              target: setting.target.id, ref: { kind: 'automation-run', automation: setting.target.id, run: Number(row.number) }, runs,
              began: Date.parse(String(row.at)), settled: ended && positive !== null ? Date.parse(String(row.finished_at)) : null,
              ended, positive, version: version === undefined ? { state: 'unreadable' } : { state: 'known', id: version },
              unconfirmed: unrecorded(read, runs),
            };
          }
        }
      },
    };
  },
};

// Skills

const personalFolder = (folder: string) =>
  PERSONAL_SKILL_FOLDERS.find(known => folder.replaceAll('\\', '/').endsWith(`/${known}`)) ?? folder;

/** The personal skills a Run read, under the folder's name without the home it is in. */
function personalSkills(conditions: RunConditions | null) {
  const found = conditions?.skills.find(folder => folder.scope === 'personal');
  return found && { folder: personalFolder(found.folder), items: found.items };
}

type SkillSetting = SourceTimeline & { folder: string };

function skillSettings(read: SettingRead): SkillSetting[] {
  const observing = read.launches.flatMap(run => {
    const skills = run.started === null ? undefined : personalSkills(read.conditions(run.id));
    return skills ? [{ run, skills }] : [];
  }).sort((a, b) => a.run.started - b.run.started || Number(a.run.id.slice(1)) - Number(b.run.id.slice(1)));

  // A digest that could not be read is no observation: the last one read stands until the name is gone from its folder.
  const last = new Map<string, string>(), unread = new Set<string>(), found = new Set<string>();
  const folders = new Map<string, number>();
  const runs: ChangeRun[] = observing.map(({ run, skills: { folder, items } }) => {
    if (!folders.has(folder)) folders.set(folder, run.started);
    const names = new Set(items.map(item => `${folder}:${item.name}`));
    for (const key of [...last.keys(), ...unread]) if (key.startsWith(`${folder}:`) && !names.has(key)) {
      last.delete(key);
      unread.delete(key);
    }
    const shown = items.flatMap(({ name, digest }) => {
      const key = `${folder}:${name}`;
      if (digest !== null) {
        // Readable for the first time since it was listed: what it held before is unknown, so this is no change.
        if (unread.delete(key)) found.add(`${run.id}\0${key}`);
        last.set(key, digest);
      } else if (!last.has(key)) unread.add(key);
      const held = last.get(key);
      return held === undefined ? [] : [{ name, digest: held }];
    });
    return { id: run.id, task: run.task, agent: run.agent, model: run.model, effort: run.effort, started: run.started,
      conditions: { ...read.conditions(run.id)!, version: '', instructions: [], skills: [{ scope: 'personal' as const, folder, items: shown }] } };
  });
  const folderOf = new Map(observing.map(({ run, skills }) => [run.id, skills.folder]));

  const settings = new Map<string, SkillSetting>(), seen = new Map<string, Set<string>>();
  for (const { run, previous, changes } of changeEvents(runs, run => folderOf.get(run.id)!)) {
    const folder = folderOf.get(run.id)!, at = run.started!;
    for (const change of changes) {
      if (change.what !== 'skill') continue;
      const name = change.name!.slice('personal:'.length), key = `${folder}:${name}`;
      if (change.from === null && found.has(`${run.id}\0${key}`)) continue;
      const from = change.from as string | null, to = change.to as string | null;
      let setting = settings.get(key);
      if (!setting) {
        settings.set(key, setting = { folder, target: { id: key, title: name, project: null }, recordedFrom: folders.get(folder)!,
          initial: { version: from, content: from }, edits: [], spans: [], access: null });
        seen.set(key, new Set(from === null ? [] : [from]));
      }
      const digests = seen.get(key)!, id = `skill:${key}@${at}`;
      setting.edits.push({ id, at, atBasis: 'first-seen', lastSeenBefore: previous!.started, task: null, history: null,
        reasonId: null, actor: null, supported: true,
        action: to === null ? 'removed' : digests.has(to) ? 'restored' : from === null ? 'created' : 'updated' });
      setting.spans.push({ from: at, version: to, content: to, cause: { by: 'edit', edit: id } });
      if (to !== null) digests.add(to);
    }
  }
  return [...settings.values()];
}

const skills: SettingSource = {
  kind: 'skill', measure: 'accepted-as-is', basis: 'approximate', countsWithoutVersion: false, hasRuns: true,
  open(read) {
    const timelines = skillSettings(read);
    return {
      timelines,
      *subjects(targets, since) {
        const wanted = timelines.filter(timeline => targets.has(timeline.target.id));
        const units = requestedUnits(read, since);
        const used = new Map(read.db.prepare(`SELECT run_id,names FROM analysis_run_skills
          WHERE parser_version=? AND run_id IN (SELECT value FROM json_each(?))`)
          .all(TALLY_VERSION, JSON.stringify(units.flatMap(unit => unit.launches.map(run => Number(run.id.slice(1))))))
          .map(row => [`R${row.run_id}`, new Set(JSON.parse(String(row.names)) as string[])]));
        for (const unit of units) {
          const result = taskResult(unit);
          for (const timeline of wanted) {
            const name = timeline.target.title;
            const using = unit.launches.filter(run => used.get(run.id)?.has(name)).map(run => run.id);
            if (!using.length) continue;
            const version = versionUsed(using.map(run => read.conditions(run)), name, timeline.folder);
            if (version) yield { target: timeline.target.id, ref: { kind: 'task', task: unit.node.id }, runs: using, ...result,
              version, unconfirmed: unrecorded(read, using) };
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
  const history = historyRows(read.db, 'model-rule');
  const made = new Map(history.map(row => [row.model, row]));
  const rules = new Map<string, ModelRuleVersion[]>();
  for (const version of versions) {
    const id = JSON.stringify(version.key), saved = rules.get(id);
    if (saved) saved.push(version);
    else rules.set(id, [version]);
  }
  const chain = chains(read.db);
  const definition = (work: string) =>
    versions.filter(version => version.key.kind === 'row' && version.key.work === work).at(-1) ?? null;
  const recordedFrom = versions.length ? Math.min(...versions.map(version => Date.parse(version.createdAt))) : null;

  /** The version of a rule in effect at `at`, its own project alone. */
  const activeIn = (saved: readonly ModelRuleVersion[], at: string) => {
    const latest = saved.filter(version => version.createdAt <= at).at(-1) ?? null;
    return activeModelVersion(latest, at, number => saved.find(version => version.version === number) ?? null);
  };

  return [...rules.values()].flatMap((saved): ModelSetting[] => {
    const { key } = saved[0]!;
    const checked = key.kind === 'order' && key.target?.kind === 'check' ? key.target.project : null;
    if (!read.reaches(key.project) || checked !== null && !read.reaches(checked)) return [];
    const targetId = made.get(saved[0]!.id)?.targetId ?? JSON.stringify(key);
    const supported = key.kind === 'order' && !key.coordinator;
    const places: ModelRuleVersion[][] = !supported ? [] : chain(key.project).flatMap(project => {
      const found = rules.get(JSON.stringify({ ...key, project }));
      return found ? [found] : [];
    });
    const effective = (at: string): ModelRuleVersion | null => {
      for (const place of places) {
        const found = activeIn(place, at);
        if (found) return found;
      }
      return null;
    };
    const spans: SettingSpan[] = [];
    const times = [...new Set(places.flat().flatMap(version => [version.createdAt, ...version.expiresAt ? [version.expiresAt] : []]))].sort();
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
    return [{ key, target: { id: targetId, title, project: key.project }, recordedFrom, initial: { version: null, content: null },
      edits, spans, access: { kind: 'model-rule', targetId, project: key.project } }];
  });
}

type Candidate = RequestModelPick['candidates'][number];
/** Sources that name an AI for this one request, ahead of any rule. */
const CHOSEN: ReadonlySet<string> = new Set(['request', 'placement', 'request_policy', 'placement_policy', 'selected']);

/** The candidates whose launch a Run's matches, the most exact ones. */
function candidatesOf(run: RunRecord, candidates: readonly Candidate[]) {
  const matched = candidates.flatMap(candidate => {
    const values = Object.entries(candidate.effective).filter(([, value]) => value !== null);
    return candidate.agent === run.agent && values.every(([key, value]) => isDeepStrictEqual((run.launch.values as Record<string, unknown>)[key], value))
      ? [{ candidate, exact: values.length }] : [];
  });
  const most = Math.max(...matched.map(each => each.exact));
  return matched.filter(each => each.exact === most).map(each => each.candidate);
}

const modelRules: SettingSource = {
  kind: 'model-rule', measure: 'request-adopted', basis: 'exact', countsWithoutVersion: true, hasRuns: true,
  open(read) {
    const versions = readModelVersions(read.db);
    const timelines = modelSettings(read, versions);
    const byVersion = new Map(versions.map(version => [version.id, version]));
    const parents = new Map(versions.flatMap(version => version.key.kind === 'row' && 'parent' in version.content
      ? [[version.key.work, version.content.parent] as const] : []));
    const chain = chains(read.db);
    return {
      timelines,
      *subjects(targets, since) {
        const wanted = new Map<string, ModelSetting[]>();
        for (const timeline of timelines) {
          if (!targets.has(timeline.target.id) || timeline.key.kind !== 'order' || timeline.key.coordinator) continue;
          const stage = stageOf(timeline.key), found = wanted.get(stage);
          if (found) found.push(timeline);
          else wanted.set(stage, [timeline]);
        }
        if (!wanted.size) return;
        const requests = read.db.prepare(`SELECT id,task_id,submitted_at,delivery_state,model_pick FROM requests
          WHERE model_pick IS NOT NULL AND task_id IS NOT NULL AND submitted_at>=? ORDER BY submitted_at`)
          .all(new Date(since).toISOString());
        const runsOf = read.db.prepare('SELECT record FROM runs WHERE request_id=? ORDER BY id');
        const decisionOf = read.db.prepare(`SELECT code,at,subject_run_id FROM result_decisions
          WHERE subject_request_id=? AND code IN ('adopted','fix','redo','dropped') ORDER BY at,rowid LIMIT 1`);
        for (const request of requests) {
          const pick = requestModelPickSchema.parse(JSON.parse(String(request.model_pick)));
          if (pick.key.coordinator || !read.allows(pick.project)) continue;
          const stages = modelWorkOrderStages(pick.project, pick.key.work, pick.key.target,
            pick.key.work ? parents.get(pick.key.work) ?? null : null).map(stage => stageOf(stage.key));
          const places = chain(pick.project);
          const reached = stages.flatMap((stage, index) => (wanted.get(stage) ?? [])
            .filter(timeline => places.includes(timeline.key.project)).map(timeline => ({ timeline, index })));
          if (!reached.length) continue;
          const all = runsOf.all(String(request.id)).map(row => JSON.parse(String(row.record)) as RunRecord);
          const decision = decisionOf.get(String(request.id));
          const judged = decision && all.find(run => decision.subject_run_id !== null && run.id === `R${decision.subject_run_id}`);
          const ran = judged ? [judged] : all.filter(run => run.started_at !== null);
          const runs = ran.map(run => run.id);
          const began = Date.parse(String(request.submitted_at));
          const positive = !decision || decision.code === 'dropped' ? null : decision.code === 'adopted';
          const waiting = ['queued', 'waiting_for_run', 'waiting_for_session'].includes(String(request.delivery_state));
          const ended = !!decision || !waiting && all.every(run => isRunEnded(run.state));
          // Every Run counted must have run under the same one.
          const used = ran.length ? ran.map(run => candidatesOf(run, pick.candidates)) : [pick.candidates.slice(0, 1)];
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
            const found = used.flatMap(candidates => candidates.length ? candidates.map(classify) : [{ state: 'unreadable' as const }]);
            yield {
              target: timeline.target.id, ref: { kind: 'request', task: String(request.task_id), request: String(request.id) }, runs,
              began, settled: positive === null ? null : Date.parse(String(decision!.at)), ended, positive,
              version: found.every(each => isDeepStrictEqual(each, found[0])) ? found[0]! : { state: 'unreadable' },
              unconfirmed: unrecorded(read, runs),
            };
          }
        }
      },
    };
  },
};

export const settingSources: readonly SettingSource[] = [policies, checks, automations, skills, modelRules];
