import type { AutomationListEntry } from '@alpacawork/contract/automation-program';
import type { AutomationMessageChange } from '@alpacawork/contract/automation';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  AUTOMATION_SDK_CONTRACT_VERSION, automationBundleSchema, automationConfigSchema, automationEvents,
  automationProgramDocsSchema, automationSavedPreviewSchema, automationReviewResultSchema,
  type AutomationAi, type AutomationBundle, type AutomationConfig, type AutomationVersion,
} from '@alpacawork/contract/automation-program';
import type { Issue } from '@alpacawork/core/issues';
import { Problem, PROBLEM_CODE, redactSecrets } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import type { TaskActor } from '@alpacawork/raw';
import { restoreId } from '../release/journal.js';
import {
  checkBuiltinAi, frozenBundleAi, resolveCoordinatorBundleAiStack, resolveDefaultBundleAi,
} from './bundle-ai-selection.js';
import { analyzeAutomationBundle, type RecordedAiUses } from './bundle-source.js';
import { checkAutomationTimezone } from './schedule.js';
import { bundleScheduleTimes } from './bundle-events.js';
import { bundleEventReader, startingBundlePosition } from './bundle-readers.js';
import { requestBundleStop, settleBundleSignalReceipts } from './bundle-runs.js';
import { AUTOMATION_AI_CALL_OPERATIONS_SQL, bundleProject, bundleRunScope } from './bundle-run-scope.js';
import { normalizeHistoryActor, recordAutomationHistory, type AutomationSnapshot } from '../control/change-history-record.js';
export { bundleProject } from './bundle-run-scope.js';

export type BundleReviewer = TaskActor | { kind: 'system' };
type Row = Record<string, SQLOutputValue>;
export type BundleChange = 'created' | 'saved' | 'enabled' | 'disabled' | 'restored' | 'deleted' | 'renamed' |
  'hook_created' | 'hook_rotated' | 'hook_deleted';
export type BundleAutomation = {
  uuid: string;
  id: string;
  projectUuid: string | null;
  project: string | null;
  name: string;
  revision: number;
  hash: string;
  latest: string;
  live: string | null;
  enabled: boolean;
  deleted: boolean;
  builtin: string | null;
  activationRevision: number | null;
  activationEpoch: number | null;
  disabledReason: string | null;
  nextAt: string | null;
  eventAfter: number | null;
};

const orderedBundle = (files: AutomationBundle) => [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
export const automationBundleDigest = (files: AutomationBundle, version = AUTOMATION_SDK_CONTRACT_VERSION) =>
  createHash('sha256').update(JSON.stringify([version, orderedBundle(files)])).digest('hex');

export function prepareAutomationVersion(root: string, input: AutomationBundle, now = new Date(), checkAvailability = true) {
  const files = orderedBundle(input);
  let checked: (AutomationConfig & { timezone: string }) | undefined;
  const { docs, parts, aiUses, directFetch } = analyzeAutomationBundle(files, (config, configPath, configLine) => {
    const decoded = automationConfigSchema.safeParse(config);
    const issues: Issue[] = [];
    const issue = (keys: readonly PropertyKey[], message: string) => issues.push({
      path: `${configPath}:config${keys.length ? '.' + keys.map(String).join('.') : ''}`,
      code: 'invalid_value', message, params: { line: configLine(keys) },
    });
    if (!decoded.success) {
      for (const error of decoded.error.issues) issue(error.path, error.message);
      return issues;
    }
    const value = decoded.data;
    const timezone = value.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    try { checkAutomationTimezone(timezone); }
    catch (error) { issue(['timezone'], (error as Error).message); }
    if (automationEvents[value.on.event].candidates === 'next' && !issues.length) {
      try {
        if (!bundleScheduleTimes({ ...value, timezone }, now).length)
          throw new Error('The schedule has no upcoming occurrence');
      } catch (error) { issue(['on', 'where', 'cron'], (error as Error).message); }
    }
    if (checkAvailability) {
      for (const [name, selection] of Object.entries(value.uses?.ai ?? {})) {
        try { frozenBundleAi(root, selection); }
        catch (error) { issue(['uses', 'ai', name], (error as Error).message); }
      }
    }
    if (!issues.length) checked = { ...value, timezone };
    return issues;
  });
  if (!checked) throw new Error('The automation analyzer omitted config validation');
  return { files, digest: automationBundleDigest(files), contractVersion: AUTOMATION_SDK_CONTRACT_VERSION,
    config: checked, docs: automationProgramDocsSchema.parse(docs), parts, aiUses, directFetch };
}

export type PreparedAutomationVersion = ReturnType<typeof prepareAutomationVersion>;
export type RunnableAutomationVersion = Pick<PreparedAutomationVersion, 'digest' | 'config' | 'files'>;
type SavedVersion = PreparedAutomationVersion & { savedAt: string; savedBy: BundleReviewer; review: AutomationVersion['review'] };

function decodeAutomation(row: Row): BundleAutomation {
  const id = String(row.external_id), revision = Number(row.revision);
  return {
    uuid: String(row.id), id, projectUuid: row.project_task_id as string | null, project: row.project as string | null, name: String(row.name), revision,
    hash: createHash('sha256').update(JSON.stringify([row.id, revision])).digest('hex'),
    latest: String(row.latest_digest), live: row.live_digest as string | null, enabled: Boolean(row.enabled),
    deleted: Boolean(row.deleted), builtin: row.builtin as string | null, activationRevision: row.activation_revision as number | null, disabledReason: row.disabled_reason as string | null,
    activationEpoch: row.activation_epoch as number | null,
    nextAt: row.next_at as string | null, eventAfter: row.event_after as number | null,
  };
}

const automationFrom = 'FROM automations a LEFT JOIN tasks p ON p.id=a.project_task_id';
const automationRows = `SELECT a.*,p.external_id AS project ${automationFrom}`;
export function readBundleAutomation(db: DatabaseSync, id: string, scope: string | null = null): BundleAutomation {
  const row = db.prepare(automationRows + ' WHERE a.external_id=? AND (? IS NULL OR p.external_id=? OR a.project_task_id IS NULL)').get(id, scope, scope);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Automation does not exist');
  return decodeAutomation(row);
}

export function listBundleAutomations(db: DatabaseSync, project: string | null, ids?: readonly string[]): BundleAutomation[] {
  const rows = automationRows + ' WHERE a.deleted=0'
    + (ids === undefined ? '' : ' AND a.external_id IN (SELECT value FROM json_each($ids))');
  const args: Record<string, string> = {};
  if (ids !== undefined) args.$ids = JSON.stringify(ids);
  if (project !== null) args.$project = project;
  const sql = project === null ? rows : `${rows} AND a.project_task_id=(SELECT id FROM tasks WHERE external_id=$project)
    UNION ALL ${rows} AND a.project_task_id IS NULL`;
  return db.prepare(sql + ' ORDER BY number').all(args).map(decodeAutomation);
}

export function readBuiltinAutomation(db: DatabaseSync, project: string | null, builtin: string) {
  const row = db.prepare(`SELECT a.*,p.external_id AS project,json_extract(v.saved_by,'$.kind')='system' AS system_version
    FROM automations a LEFT JOIN tasks p ON p.id=a.project_task_id
    JOIN automation_versions v ON v.automation_id=a.id AND v.digest=a.latest_digest
    WHERE (? IS NULL AND a.project_task_id IS NULL OR p.external_id=?) AND a.builtin=? AND a.deleted=0`).get(project, project, builtin);
  return row ? { ...decodeAutomation(row), systemVersion: row.system_version === 1 } : null;
}

export function activeBundlePrograms(db: DatabaseSync) {
  return db.prepare(`SELECT a.*,p.external_id AS project,v.config,b.contract_version ${automationFrom}
    JOIN automation_versions v ON v.automation_id=a.id AND v.digest=a.live_digest
    JOIN automation_bundles b ON b.digest=v.digest
    WHERE a.enabled=1 AND a.deleted=0 ORDER BY a.number`).all().map(row => ({
    automation: decodeAutomation(row),
    version: { digest: String(row.live_digest), contractVersion: Number(row.contract_version),
      config: JSON.parse(String(row.config)) as PreparedAutomationVersion['config'] },
  }));
}

function assertEditable(automation: BundleAutomation, expectedHash: string): void {
  if (automation.deleted) throw new Problem(PROBLEM_CODE.notFound, 'Automation was deleted');
  if (expectedHash !== automation.hash) throw new Problem(PROBLEM_CODE.conflict, 'Automation changed; read it again', { hash: automation.hash });
}

export function editableBundleAutomation(db: DatabaseSync, id: string, hash: string): BundleAutomation {
  const automation = readBundleAutomation(db, id);
  assertEditable(automation, hash);
  return automation;
}

function insertVersion(db: DatabaseSync, uuid: string, bundle: PreparedAutomationVersion, now: string, actor: BundleReviewer): boolean {
  const review: AutomationVersion['review'] = { state: actor.kind === 'system' ? 'ok' : 'running', findings: [], summary: actor.kind === 'system' ? bundle.docs.run.summary : '', reasonKind: null, model: null, at: now, acknowledged: null };
  db.prepare('INSERT INTO automation_bundles(digest,contract_version,files) VALUES (?,?,?) ON CONFLICT(digest) DO NOTHING')
    .run(bundle.digest, bundle.contractVersion, JSON.stringify(bundle.files));
  return !!db.prepare(`INSERT INTO automation_versions(automation_id,digest,saved_at,saved_by,config,docs,parts,ai_uses,direct_fetch,review)
    VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(automation_id,digest) DO NOTHING`)
    .run(uuid, bundle.digest, now, JSON.stringify(actor), JSON.stringify(bundle.config),
      JSON.stringify(bundle.docs), JSON.stringify(bundle.parts), JSON.stringify(bundle.aiUses), +bundle.directFetch, JSON.stringify(review)).changes;
}

export function bundleVersion(db: DatabaseSync, uuid: string, digest: string): SavedVersion {
  const row = db.prepare(`SELECT v.*,b.files,b.contract_version FROM automation_versions v
    JOIN automation_bundles b USING(digest) WHERE v.automation_id=? AND v.digest=?`).get(uuid, digest);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Automation version does not exist');
  return { digest, contractVersion: Number(row.contract_version), savedAt: String(row.saved_at), savedBy: JSON.parse(String(row.saved_by)),
    files: automationBundleSchema.parse(JSON.parse(String(row.files))),
    config: JSON.parse(String(row.config)) as AutomationConfig & { timezone: string },
    docs: automationProgramDocsSchema.parse(JSON.parse(String(row.docs))), parts: JSON.parse(String(row.parts)),
    aiUses: JSON.parse(String(row.ai_uses)) as RecordedAiUses,
    directFetch: Boolean(row.direct_fetch),
    review: automationReviewResultSchema.parse(JSON.parse(String(row.review))) };
}

export function bundleTrialSettings(db: DatabaseSync, uuid: string, digest: string) {
  const row = db.prepare(`SELECT config -> '$.on' AS event,config ->> '$.timezone' AS timezone,
    config ->> '$.limits.perDay' AS per_day,parts,direct_fetch,
    EXISTS(SELECT 1 FROM json_each(v.review,'$.findings') f WHERE json_extract(f.value,'$.outsideEffect') IS NOT NULL) AS review_effect
    FROM automation_versions v WHERE automation_id=? AND digest=?`).get(uuid, digest);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Automation version does not exist');
  const config = {
    on: JSON.parse(String(row.event)) as AutomationConfig['on'],
    timezone: String(row.timezone), limits: { perDay: Number(row.per_day) },
  };
  const directEffects = row.review_effect === 1 || bundleOutsideEffects({
    parts: JSON.parse(String(row.parts)), directFetch: Boolean(row.direct_fetch),
  }).length > 0;
  return { config, directEffects };
}

export const CONTRACT_CHANGED_MESSAGE = 'Save with the current SDK';

/** Whether a saved version's SDK contract matches the current runtime. */
export function isCurrentAutomationContract(contractVersion: number): boolean {
  return contractVersion === AUTOMATION_SDK_CONTRACT_VERSION;
}

export function assertCurrentAutomationContract(contractVersion: number): void {
  if (!isCurrentAutomationContract(contractVersion)) throw new Problem(PROBLEM_CODE.conflict, CONTRACT_CHANGED_MESSAGE);
}

export function bundleRunnableVersion(db: DatabaseSync, uuid: string, digest: string): RunnableAutomationVersion {
  const row = db.prepare(`SELECT v.config,b.files,b.contract_version FROM automation_versions v JOIN automation_bundles b ON b.digest=v.digest
    WHERE v.automation_id=? AND v.digest=?`).get(uuid, digest);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Automation version does not exist');
  assertCurrentAutomationContract(Number(row.contract_version));
  return { digest, config: JSON.parse(String(row.config)), files: automationBundleSchema.parse(JSON.parse(String(row.files))) };
}
function recordChange(db: DatabaseSync, automation: BundleAutomation, kind: BundleChange, actor: BundleReviewer, at: string,
  message?: { id: string; badge: 'match' | 'mismatch' | 'no_badge' }, acknowledgement?: unknown) {
  const actors = { main: 'coordinator', placement: 'coordinator', human: 'human', automation: 'automation', system: 'system' } as const;
  db.prepare(`INSERT INTO automation_changes(automation_id,revision,kind,actor,digest,acknowledgement,message_id,badge_match,at)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(automation.uuid, automation.revision, kind,
      actors[actor.kind], automation.latest, acknowledgement === undefined ? null : JSON.stringify(acknowledgement), message?.id ?? null, message?.badge ?? null, at);
  touch(db, { kind: 'automation', id: automation.id });
}

function automationSnapshot(automation: BundleAutomation): AutomationSnapshot {
  return { id: automation.id, project: automation.project, name: automation.name, latest: automation.latest,
    live: automation.live, deleted: automation.deleted };
}

export function createBundleAutomation(db: DatabaseSync, project: string | null, name: string, bundle: PreparedAutomationVersion,
  actor: BundleReviewer, at: string, message?: Parameters<typeof recordChange>[5], builtin: string | null = null) {
  const uuid = randomUUID(), projectUuid = project === null ? null : bundleProject(db, project);
  const row = db.prepare(`INSERT INTO automations(id,number,project_task_id,name,latest_digest,builtin,revision)
    VALUES (?, (SELECT coalesce(max(number),0)+1 FROM automations),?,?,?,?,1) RETURNING external_id`)
    .get(uuid, projectUuid, name, bundle.digest, builtin)!;
  insertVersion(db, uuid, bundle, at, actor);
  const automation = readBundleAutomation(db, String(row.external_id));
  db.prepare('UPDATE automation_previews SET automation_id=? WHERE project_task_id IS ? AND automation_id IS NULL AND digest=?')
    .run(uuid, projectUuid, bundle.digest);
  recordChange(db, automation, 'created', actor, at, message);
  recordAutomationHistory(db, { before: null, after: automationSnapshot(automation), at: Date.parse(at), actor, action: 'created' });
  return { automation, inserted: true };
}

export function saveBundleAutomation(db: DatabaseSync, automation: BundleAutomation, bundle: PreparedAutomationVersion,
  actor: BundleReviewer, at: string, message?: Parameters<typeof recordChange>[5], name?: string) {
  const before = automationSnapshot(readBundleAutomation(db, automation.id));
  const inserted = insertVersion(db, automation.uuid, bundle, at, actor);
  const renamed = name !== undefined && name !== automation.name;
  if (bundle.digest === automation.latest && !renamed) return { automation, inserted };
  if (renamed) db.prepare('UPDATE automations SET name=?,latest_digest=?,revision=revision+1 WHERE id=?').run(name, bundle.digest, automation.uuid);
  else db.prepare('UPDATE automations SET latest_digest=?,revision=revision+1 WHERE id=?').run(bundle.digest, automation.uuid);
  const saved = readBundleAutomation(db, automation.id);
  recordChange(db, saved, 'saved', actor, at, message);
  recordAutomationHistory(db, { before, after: automationSnapshot(saved), at: Date.parse(at), actor, action: 'updated' });
  return { automation: saved, inserted };
}

export function updateBundleReview(db: DatabaseSync, automation: BundleAutomation, digest: string, review: AutomationVersion['review']) {
  db.prepare('UPDATE automation_versions SET review=? WHERE automation_id=? AND digest=?').run(JSON.stringify(review), automation.uuid, digest);
  touch(db, { kind: 'automation', id: automation.id });
}

const effectParts: Readonly<Record<string, AutomationVersion['outsideEffects'][number]['kind']>> = {
  fs: 'file', http: 'network', https: 'network', http2: 'network', net: 'network', tls: 'network',
  dgram: 'network', dns: 'network', child_process: 'process', cluster: 'process', worker_threads: 'process',
  module: 'other', vm: 'other', process: 'process',
};

export function bundleOutsideEffects(version: Pick<PreparedAutomationVersion, 'parts' | 'directFetch'>): AutomationVersion['outsideEffects'] {
  const effects: AutomationVersion['outsideEffects'] = [];
  for (const part of version.parts) {
    const module = part.slice('node:'.length).split('/')[0]!;
    if (Object.hasOwn(effectParts, module)) effects.push({ kind: effectParts[module]!, text: part });
  }
  if (version.directFetch) effects.push({ kind: 'network', text: 'fetch' });
  return effects;
}

export function matchesBundleOutsidePart(
  part: AutomationVersion['outsideEffects'][number], finding: AutomationVersion['review']['findings'][number],
): boolean {
  return part.kind === finding.outsideEffect && part.text === finding.outsidePart;
}

/** The first save owns provenance even when the same content is restored or saved again. */
function versionSourceRequest(db: DatabaseSync, automation: string, digest: string): AutomationVersion['sourceRequest'] {
  const result = db.prepare(`SELECT q.id,q.body AS text
    FROM automation_changes c LEFT JOIN requests q ON q.id=c.message_id
    WHERE c.automation_id=? AND c.digest=? AND c.kind IN ('created','saved') ORDER BY c.revision LIMIT 1`)
    .get(automation, digest);
  if (typeof result?.id !== 'string' || typeof result.text !== 'string' || !result.text.trim()) return null;
  const text = redactSecrets(result.text).replace(/https?:\/\/[^\s<>"']+/gi, value => {
    try { return new URL(value).origin; } catch { return '[redacted]'; }
  });
  return { id: result.id, text };
}

export function bundleDestinationReadiness(db: DatabaseSync, root: string, project: string, names: readonly string[]) {
  if (!names.length) return { outside: [], missingDestinations: [] };
  const generation = restoreId(root);
  const outside = db.prepare(`SELECT i.value AS name,d.host,(s.restore_id=? AND s.version=d.version) AS ready
    FROM json_each(?) i LEFT JOIN automation_destinations d ON d.project_task_id=? AND d.name=i.value
    LEFT JOIN automation_destination_secrets s ON s.project_task_id=d.project_task_id AND s.name=d.name
    ORDER BY i.key`).all(generation, JSON.stringify(names), project)
    .map(row => ({ name: String(row.name), host: row.host as string | null, ready: row.ready === 1 }));
  return { outside, missingDestinations: outside.filter(row => !row.ready).map(row => row.name) };
}

export function bundleMissingDestinations(db: DatabaseSync, root: string, project: string | null, names: readonly string[]): string[] {
  if (!names.length) return [];
  if (project === null) return [...names];
  return bundleDestinationReadiness(db, root, project, names).missingDestinations;
}

function bundleWhen(config: AutomationConfig, filter: string | null) {
  return { event: config.on.event, where: config.on.where ?? null, textKey: automationEvents[config.on.event].textKey, filter };
}

const DEFAULT_TIMEOUT_MINUTES = 10;

export function bundleVersionSummaries(db: DatabaseSync, uuid: string) {
  return db.prepare(`SELECT digest,saved_at,saved_by,json_extract(config,'$.limits.timeoutMinutes') AS timeout_minutes
    FROM automation_versions WHERE automation_id=? ORDER BY saved_at DESC,digest`).all(uuid).map(row => ({
    digest: String(row.digest), savedAt: String(row.saved_at), savedBy: JSON.parse(String(row.saved_by)),
    timeoutMinutes: Number(row.timeout_minutes ?? DEFAULT_TIMEOUT_MINUTES),
  }));
}

function isReviewPending(review: { state: string; acknowledged?: unknown }): boolean {
  return review.state === 'running' || (review.state !== 'ok' && !review.acknowledged);
}

/** Whether turning the latest version on requires the before-on confirmation band (unenabled version, unread/running review, or missing destinations). */
export function bundleNeedsBeforeEnable(options: {
  latestEverEnabled: boolean;
  review: { state: string; acknowledged?: unknown };
  missingDestinations: readonly string[];
}): boolean {
  return !options.latestEverEnabled || isReviewPending(options.review) || options.missingDestinations.length > 0;
}

export function listedBundleVersions(db: DatabaseSync, uuids: string) {
  const versions = new Map<string, Map<string, {
    savedAt: string;
    review: AutomationVersion['review'];
    destinations: string[];
    view: AutomationListEntry['latest'];
  }>>();
  const rows = db.prepare(`SELECT a.id,v.digest,v.saved_at,v.config,v.review,json_extract(v.docs,'$.condition.summary') AS condition_summary,
    json_type(v.docs,'$.condition')='object' AS has_condition,
    json_array_length(v.ai_uses,'$.default')>0 AS has_default_ai
    FROM json_each(?) i JOIN automations a ON a.id=i.value JOIN automation_versions v
      ON v.automation_id=a.id AND v.digest IN (a.latest_digest,a.live_digest)`).all(uuids);
  for (const row of rows) {
    const uuid = String(row.id);
    const config = JSON.parse(String(row.config)) as AutomationConfig & { timezone: string };
    const destinations = [...(config.uses?.destinations ?? [])];
    const byDigest = versions.get(uuid) ?? new Map();
    byDigest.set(String(row.digest), {
      savedAt: String(row.saved_at),
      review: automationReviewResultSchema.parse(JSON.parse(String(row.review))),
      destinations,
      view: {
        when: bundleWhen(config, row.condition_summary as string | null), timezone: config.timezone,
        hasCondition: Boolean(row.has_condition), hasTasks: (config.limits.tasksPerRun ?? 0) > 0,
        hasAi: Object.keys(config.uses?.ai ?? {}).length > 0 || Boolean(row.has_default_ai),
        hasDestinations: destinations.length > 0,
      },
    });
    versions.set(uuid, byDigest);
  }
  return versions;
}

export function bundleVersionView(db: DatabaseSync, root: string, automation: BundleAutomation, digest: string, now: Date,
  includeSource = false, readScope: string | null = null): AutomationVersion {
  const saved = bundleVersion(db, automation.uuid, digest), { config } = saved;
  const project = automation.projectUuid;
  const read = bundleRunScope(readScope);
  // Attached previews follow the automation across a scope change. Their recorded project still limits who can read them.
  const completed = "digest=$digest AND result IS NOT NULL AND json_extract(result,'$.trial') IS NOT 1";
  const latestPreview = db.prepare(`WITH selected AS (
    SELECT p.result,p.at,p.id FROM automation_previews p WHERE p.automation_id=$automation AND ${completed} AND ${read.owned('p')}
    UNION ALL
    SELECT p.result,p.at,p.id FROM automation_previews p
    WHERE p.automation_id IS NULL AND p.project_task_id IS $project AND ${completed} AND ${read.owned('p')}
    ORDER BY at DESC,id LIMIT 1
  )
  SELECT json_object(
    'intents', (SELECT json_group_array(json_object(
      'name', value -> '$.name', 'code', value -> '$.code', 'outcome', value -> '$.outcome',
      'target', CASE WHEN json_type(value,'$.target')='object' THEN json_object(
        'task', value -> '$.target.task', 'name', value -> '$.target.name', 'host', value -> '$.target.host') END,
      'input', json_object('title', value -> '$.input.title', 'instruction', value -> '$.input.instruction', 'ai', value -> '$.input.ai'),
      'httpStatus', value -> '$.result.status'
    )) FROM json_each(result,'$.operations') WHERE json_extract(value,'$.replaced')=1)
  ) AS summary FROM selected`).get({ ...read.params, $automation: automation.uuid, $digest: digest, $project: project });
  const recent = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const ai = config.uses?.ai ?? {};
  const choices = Object.entries(ai);
  const costs = choices.length ? db.prepare(`SELECT json_extract(o.target,'$.name') AS alias,sum(o.cost_usd)/count(DISTINCT o.call_id) AS mean
    FROM automation_operations o JOIN json_each(?) i ON json_extract(o.target,'$.name')=i.key
      AND json_extract(o.target,'$.agent')=json_extract(i.value,'$.agent')
      AND coalesce(json_extract(o.target,'$.model'),'')=coalesce(json_extract(i.value,'$.model'),'')
      AND coalesce(json_extract(o.target,'$.effort'),'')=coalesce(json_extract(i.value,'$.effort'),'')
    WHERE o.name IN (${AUTOMATION_AI_CALL_OPERATIONS_SQL}) AND o.at>=? AND o.cost_usd IS NOT NULL
      ${project === null ? '' : 'AND o.project_task_id=?'} AND ${read.operation('o')} GROUP BY alias`)
    .all(read.params, JSON.stringify(ai), recent, ...(project === null ? [] : [project])) : [];
  const meanByAlias = new Map(costs.map(row => [row.alias, row.mean]));
  const { outside, missingDestinations } = project === null
    ? { outside: [], missingDestinations: [...(config.uses?.destinations ?? [])] }
    : bundleDestinationReadiness(db, root, project, config.uses?.destinations ?? []);
  const effects = bundleOutsideEffects(saved);
  const findings = saved.review.findings;
  const defaultUses = saved.aiUses.default;
  const aiFacts: AutomationVersion['facts']['ai'] = [];
  for (const [name, row] of choices) {
    const mean = meanByAlias.get(name);
    const costHint = typeof mean === 'number' ? { perCallUsd: mean } : null;
    const calls = Object.hasOwn(saved.aiUses.named, name) ? saved.aiUses.named[name]! : [];
    if (!calls.length) aiFacts.push({ name, ...row, uses: null, purpose: null, costHint });
    else for (const call of calls) aiFacts.push({ name, ...row, uses: [call.use], purpose: call.purpose, costHint });
  }
  if (defaultUses.length) {
    const taskDefault = defaultUses.some(call => call.use === 'tasks.request' || call.use === 'tasks.createAndRequest')
      ? resolveDefaultBundleAi(root, db, project) : null;
    const agentDefault = defaultUses.some(call => call.use.endsWith('.agent.run')) ? resolveDefaultBundleAi(root, db) : null;
    const coordinatorDefault = defaultUses.some(call => call.use === 'coordinator.run')
      ? resolveCoordinatorBundleAiStack(root, db, null, now.getTime())[0] ?? null : null;
    for (const call of defaultUses) {
      const resolved = call.use === 'coordinator.run' ? coordinatorDefault : call.use.endsWith('.agent.run') ? agentDefault : taskDefault;
      aiFacts.push({
        name: null,
        agent: resolved?.agent ?? 'default',
        model: resolved?.model ?? null,
        effort: resolved?.effort ?? null,
        uses: [call.use],
        purpose: call.purpose,
        costHint: null,
      });
    }
  }
  return {
    digest, contractVersion: saved.contractVersion, savedAt: saved.savedAt, savedBy: saved.savedBy,
    files: saved.files.map(({ path, source }) => ({ path, bytes: Buffer.byteLength(source) })), docs: saved.docs, parts: saved.parts,
    // Every effect the program has is said, a review's finding on it too: the screen puts them together.
    outsideEffects: effects,
    sourceRequest: includeSource ? versionSourceRequest(db, automation.uuid, digest) : null,
    facts: {
      when: bundleWhen(config, saved.docs.condition?.summary ?? null),
      limits: { perDay: config.limits.perDay, cooldownMinutes: config.limits.cooldownMinutes ?? 0, waitForPrevious: config.limits.waitForPrevious ?? true,
        until: config.limits.until ?? null, timeoutMinutes: config.limits.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES,
        aiCallsPerDay: config.limits.aiCallsPerDay ?? 20, tasksPerRun: config.limits.tasksPerRun ?? 0, timezone: config.timezone },
      ai: aiFacts,
      outside,
      directNetwork: findings.some(finding => finding.outsideEffect === 'network') || effects.some(effect => effect.kind === 'network'),
      coordinator: Boolean(config.uses?.coordinator),
    },
    missingDestinations, review: saved.review, preview: latestPreview ? automationSavedPreviewSchema.parse(JSON.parse(String(latestPreview.summary))) : null,
  };
}

function writeAutomationRow(db: DatabaseSync, uuid: string, values: {
  name: string; latest: string; live: string | null; activation: number | null; epoch: number | null;
  disabled: string | null; deleted: boolean; next: string | null; after: number | null;
}): void {
  db.prepare(`UPDATE automations SET name=?,latest_digest=?,live_digest=?,activation_revision=?,activation_epoch=?,disabled_reason=?,deleted=?,
    next_at=?,event_after=?,revision=revision+1 WHERE id=?`)
    .run(values.name, values.latest, values.live, values.activation, values.epoch, values.disabled, +values.deleted,
      values.next, values.after, uuid);
}

export function bundleLifecycle(db: DatabaseSync, root: string, automation: BundleAutomation, command:
  { kind: 'enabled'; acknowledge: boolean } | { kind: 'disabled'; reason?: string } | { kind: 'deleted' }
  | { kind: 'restored'; digest: string } | { kind: 'renamed'; name: string }, actor: BundleReviewer, now: Date,
  recordHistory = true): BundleAutomation {
  const at = now.toISOString(), values = { latest: automation.latest, live: automation.live, activation: automation.activationRevision, epoch: automation.activationEpoch,
    name: automation.name, deleted: automation.deleted, disabled: automation.disabledReason, next: automation.nextAt,
    after: automation.eventAfter };
  let acknowledgement: unknown;
  const swapping = command.kind === 'enabled' && automation.live !== null && automation.live !== automation.latest;
  switch (command.kind) {
    case 'enabled': {
      const version = bundleVersion(db, automation.uuid, automation.latest);
      assertCurrentAutomationContract(version.contractVersion);
      if (version.config.limits.until && automationLocalDay(version.config.timezone, now) > version.config.limits.until)
        throw new Problem(PROBLEM_CODE.conflict, 'The automation has expired');
      if (automation.builtin && version.savedBy.kind === 'system') {
        checkBuiltinAi(root, version.config, version.aiUses);
      } else {
        for (const selection of Object.values(version.config.uses?.ai ?? {})) frozenBundleAi(root, selection);
      }
      const missingDestinations = bundleMissingDestinations(db, root, automation.projectUuid, version.config.uses?.destinations ?? []);
      if (missingDestinations.length)
        throw new Problem(PROBLEM_CODE.invalidInput, `Enter the missing destinations before enabling: ${missingDestinations.join(', ')}`,
          undefined, { reason: { kind: 'automation_destination_missing', names: missingDestinations } });
      const reviewPending = isReviewPending(version.review);
      if (version.review.state === 'running' || (reviewPending && !command.acknowledge))
        throw new Problem(PROBLEM_CODE.conflict, 'Acknowledge the review before enabling',
          undefined, { reason: { kind: 'automation_review_unacknowledged' } });
      if (reviewPending) {
        acknowledgement = { by: actor, at, reviewAt: version.review.at };
        updateBundleReview(db, automation, automation.latest, { ...version.review, acknowledged: { by: actor, at } });
      }
      if (automation.latest === automation.live) return automation;
      values.live = automation.latest;
      values.activation = automation.revision + 1;
      values.epoch = automation.activationEpoch ?? values.activation;
      values.disabled = null;
      Object.assign(values, startingBundlePosition(bundleEventReader(version.config.on), db, version.config, now));
      break;
    }
    case 'deleted':
      if (automation.builtin) throw new Problem(PROBLEM_CODE.forbidden, 'A built-in automation cannot be deleted. Turn it off instead.',
        undefined, { reason: { kind: 'automation_builtin_delete' } });
      values.deleted = true;
    // Both operations revoke all ongoing work.
    case 'disabled':
      values.live = null; values.activation = null; values.epoch = null; values.next = null; values.after = null;
      values.disabled = command.kind === 'disabled' ? command.reason ?? null : null;
      break;
    case 'restored':
      bundleVersion(db, automation.uuid, command.digest);
      if (values.latest === command.digest) return automation;
      values.latest = command.digest;
      break;
    case 'renamed':
      if (values.name === command.name) return automation;
      values.name = command.name;
      break;
  }
  writeAutomationRow(db, automation.uuid, values);
  const turningOff = command.kind === 'disabled' || command.kind === 'deleted';
  if (turningOff || swapping) {
    const pending = db.prepare(`UPDATE automation_runs SET state='skipped',phase=NULL,version=version+1,expires_at=NULL,finished_at=?,
      reason_kind=?,reason=?
      WHERE automation_id=? AND state IN ('waiting','running') AND (?=1 OR mode='live') AND attempt IS NULL RETURNING number`)
      .all(at, turningOff ? 'off' : 'version_changed', turningOff ? 'Automation turned off' : 'The enabled version changed', automation.uuid, +turningOff);
    for (const row of pending) {
      settleBundleSignalReceipts(db, { uuid: automation.uuid, number: Number(row.number) }, at);
      touch(db, { kind: 'automation_run', id: JSON.stringify([automation.id, row.number]) });
    }
    db.prepare('DELETE FROM automation_pending_skill_events WHERE automation_id=?').run(automation.uuid);
  }
  if (turningOff) {
    requestBundleStop(db, automation, now);
    db.prepare(`UPDATE automation_previews SET attempt=json_set(attempt,'$.phase','stopping')
      WHERE automation_id=? AND result IS NULL AND attempt IS NOT NULL`).run(automation.uuid);
  }
  const result = readBundleAutomation(db, automation.id);
  recordChange(db, result, command.kind, actor, at, undefined, acknowledgement);
  if (recordHistory) {
    const action = command.kind === 'enabled' ? 'activated' : command.kind === 'disabled' ? 'deactivated'
      : command.kind === 'deleted' ? 'removed' : command.kind === 'restored' ? 'restored' : 'updated';
    recordAutomationHistory(db, { before: automationSnapshot(automation), after: automationSnapshot(result),
      at: Date.parse(at), actor, action });
  }
  return result;
}

/**
 * Restores an automation's saved metadata and existence without ever changing the live version or run history.
 * Deleted automations come back stopped; removing a live or built-in automation is refused.
 */
export function restoreBundleAutomation(db: DatabaseSync, root: string, id: string,
  target: { name: string; latest: string; deleted: boolean }, actor: string, at: number): { automation: BundleAutomation; historySeq: number } {
  const current = readBundleAutomation(db, id);
  const before = automationSnapshot(current);
  const iso = new Date(at).toISOString();
  if (!target.name.trim()) throw new Problem(PROBLEM_CODE.conflict, 'The automation name is empty');
  if (!db.prepare('SELECT 1 FROM automation_versions WHERE automation_id=? AND digest=?').get(current.uuid, target.latest))
    throw new Problem(PROBLEM_CODE.conflict, 'The automation version is no longer available');
  if (target.deleted) {
    if (current.builtin) throw new Problem(PROBLEM_CODE.conflict, 'A built-in automation cannot be removed');
    if (current.live !== null) throw new Problem(PROBLEM_CODE.conflict, 'Turn off the automation before removing it');
    if (!current.deleted) {
      bundleLifecycle(db, root, current, { kind: 'deleted' }, { kind: 'human' }, new Date(at), false);
      const afterDelete = readBundleAutomation(db, id);
      if (afterDelete.name !== target.name || afterDelete.latest !== target.latest) {
        writeAutomationRow(db, current.uuid, { name: target.name, latest: target.latest, live: null,
          activation: null, epoch: null, disabled: null, deleted: true, next: null, after: null });
        recordChange(db, readBundleAutomation(db, id), 'restored', { kind: 'human' }, iso);
      }
    } else {
      writeAutomationRow(db, current.uuid, { name: target.name, latest: target.latest, live: current.live,
        activation: current.activationRevision, epoch: current.activationEpoch, disabled: current.disabledReason,
        deleted: true, next: current.nextAt, after: current.eventAfter });
      recordChange(db, readBundleAutomation(db, id), 'restored', { kind: 'human' }, iso);
    }
  } else {
    writeAutomationRow(db, current.uuid, { name: target.name, latest: target.latest, live: current.live,
      activation: current.activationRevision, epoch: current.activationEpoch,
      disabled: current.live === null ? null : current.disabledReason, deleted: false,
      next: current.nextAt, after: current.eventAfter });
    recordChange(db, readBundleAutomation(db, id), 'restored', { kind: 'human' }, iso);
  }
  const result = readBundleAutomation(db, id);
  const historySeq = recordAutomationHistory(db, {
    before, after: automationSnapshot(result), at, actor: normalizeHistoryActor(actor), action: 'restored',
  });
  if (historySeq === null) throw new Error('Automation restore was not indexed');
  return { automation: result, historySeq };
}

export function bundleHookChange(db: DatabaseSync, automation: BundleAutomation, operation: 'create' | 'rotate' | 'delete',
  seed: string, actor: BundleReviewer, at: string) {
  const has = db.prepare('SELECT 1 FROM automation_secrets WHERE automation_id=?').get(automation.uuid);
  if (operation === 'create' && has) return automation;
  if (operation !== 'create' && !has) throw new Problem(PROBLEM_CODE.notFound, 'HTTP hook does not exist');
  if (operation === 'delete') db.prepare('DELETE FROM automation_secrets WHERE automation_id=?').run(automation.uuid);
  else {
    const version = bundleVersion(db, automation.uuid, automation.latest);
    if (automationEvents[version.config.on.event].source !== 'signal') throw new Problem(PROBLEM_CODE.conflict, 'Only a signal automation can have an HTTP hook');
    db.prepare(`INSERT INTO automation_secrets VALUES (?,?) ON CONFLICT(automation_id) DO UPDATE SET hook_token=excluded.hook_token`)
      .run(automation.uuid, seed);
  }
  db.prepare('UPDATE automations SET revision=revision+1 WHERE id=?').run(automation.uuid);
  const result = readBundleAutomation(db, automation.id);
  recordChange(db, result, operation === 'create' ? 'hook_created' : operation === 'rotate' ? 'hook_rotated' : 'hook_deleted', actor, at);
  return result;
}

export const automationLocalDay = (timezone: string, now: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

export function automationMessageChanges(db: DatabaseSync, messageIds: readonly string[]): Map<string, AutomationMessageChange[]> {
  const changes = new Map<string, AutomationMessageChange[]>();
  const rows = db.prepare(`SELECT c.message_id,a.external_id,c.kind,c.revision,c.badge_match,c.at
    FROM automation_changes c JOIN automations a ON a.id=c.automation_id
    WHERE c.message_id IN (SELECT value FROM json_each(?)) ORDER BY c.at,a.number,c.revision`).all(JSON.stringify(messageIds));
  for (const row of rows) {
    const id = String(row.message_id), list = changes.get(id) ?? [];
    list.push({ automationId: String(row.external_id), kind: (row.kind === 'saved' ? 'edited' : row.kind) as AutomationMessageChange['kind'],
      revision: Number(row.revision), badgeMatch: row.badge_match as AutomationMessageChange['badgeMatch'], at: String(row.at) });
    changes.set(id, list);
  }
  return changes;
}
