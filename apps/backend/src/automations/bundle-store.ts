import type { AutomationListEntry } from '@alpacawork/contract/automation-program';
import type { AutomationMessageChange } from '@alpacawork/contract/automation';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  AUTOMATION_SDK_CONTRACT_VERSION, automationBundleSchema, automationConfigSchema, automationIncludesAutomated, automationOnEvent, automationTriggers, closestIssues,
  automationProgramDocsSchema, automationSavedPreviewSchema,
  type AutomationApprovalPolicy, type AutomationApprovalSource, type AutomationBundle,
  type AutomationConfig, type AutomationEditApproval, type AutomationEditStatus, type AutomationInheritedApproval,
  type AutomationVersion,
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
import { bundleScheduleTimes } from './bundle-events.js';
import { bundleEventReader, startingBundlePosition } from './bundle-readers.js';
import { requestBundleStop, settleBundleSignalReceipts } from './bundle-runs.js';
import { AUTOMATION_AI_CALL_OPERATIONS_SQL, bundleProject, bundleRunScope } from './bundle-run-scope.js';
import {
  normalizeHistoryActor, recordAutomationHistory, saveChangeReason, startChangeOperation, systemChangeReason,
} from '../control/change-history-record.js';
import { resolveScopedSettings } from '../control/scoped-settings.js';
import { savedTimeZone } from '../receiver/person-state.js';
import { canonicalTimeZone } from '@alpacawork/contract';
export { bundleProject } from './bundle-run-scope.js';

export type BundleReviewer = TaskActor | { kind: 'system' };
type Row = Record<string, SQLOutputValue>;
export type BundleChange = 'created' | 'saved' | 'enabled' | 'disabled' | 'restored' | 'deleted' | 'renamed' |
  'hook_created' | 'hook_rotated' | 'hook_deleted' | 'approval_changed';
export type AutomationChangeReason = string | null | { readonly system: string };
export const AUTOMATION_SYSTEM_REASONS = {
  consecutiveFailures: 'consecutive_failures',
  programContractChanged: 'program_contract_changed',
  programDisabled: 'program_disabled',
  aiUnavailable: 'ai_unavailable',
  builtinInstall: 'builtin_install',
  builtinUpdate: 'builtin_update',
  builtinLanguage: 'builtin_language',
  builtinEnable: 'builtin_enable',
  autoApplyEdit: 'auto_apply_edit',
} as const;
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
  editApproval: AutomationEditApproval | null;
  enabled: boolean;
  deleted: boolean;
  builtin: string | null;
  activationRevision: number | null;
  activationEpoch: number | null;
  disabledReason: string | null;
  nextAt: string | null;
  eventAfter: number | null;
};

/** A comment that starts the automation again would start it without end. */
export const AUTOMATION_COMMENT_LOOP =
  'An automation started by automated comments cannot write comments. Remove includeAutomated from the comment event, or do not call tasks.comment';

const orderedBundle = (files: AutomationBundle) => [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
export const automationBundleDigest = (files: AutomationBundle, version = AUTOMATION_SDK_CONTRACT_VERSION) =>
  createHash('sha256').update(JSON.stringify([version, orderedBundle(files)])).digest('hex');

/**
 * A config as it runs now: in the time zone it names, or else in the workspace's. A saved version keeps only what its code
 * names. A caller with many configs reads the workspace's zone once and passes it.
 */
export type RunnableConfig = AutomationConfig & { timezone: string };
export const runnableConfig = <C extends { timezone?: string }>(root: string, config: C, workspaceTimezone?: string): C & { timezone: string } =>
  ({ ...config, timezone: config.timezone ?? workspaceTimezone ?? savedTimeZone(root) });

export function prepareAutomationVersion(root: string, input: AutomationBundle, now = new Date(), checkAvailability = true) {
  const files = orderedBundle(input);
  let checked: AutomationConfig | undefined;
  const { docs, parts, aiUses, directFetch } = analyzeAutomationBundle(files, (config, configPath, configLine, comments) => {
    const decoded = automationConfigSchema.safeParse(config);
    const issues: Issue[] = [];
    const issue = (keys: readonly PropertyKey[], message: string) => issues.push({
      path: `${configPath}:config${keys.length ? '.' + keys.map(String).join('.') : ''}`,
      code: 'invalid_value', message, params: { line: configLine(keys) },
    });
    if (!decoded.success) {
      for (const error of closestIssues(decoded.error.issues)) issue(error.path, error.message);
      return issues;
    }
    const value = decoded.data;
    if (automationIncludesAutomated(value.on, 'comment')) for (const { path, line } of comments)
      issues.push({ path, code: 'invalid_value', message: AUTOMATION_COMMENT_LOOP, params: { line } });
    const timezone = value.timezone === undefined ? undefined : canonicalTimeZone(value.timezone);
    if (timezone === null) issue(['timezone'], 'Use an IANA time zone');
    else if (timezone) value.timezone = timezone;
    if (automationOnEvent(value.on).candidates === 'next' && !issues.length) {
      try {
        if (!bundleScheduleTimes(runnableConfig(root, value), now).length)
          throw new Error('The schedule has no upcoming occurrence');
      } catch (error) { issue(['on', 'where', 'cron'], (error as Error).message); }
    }
    if (checkAvailability) {
      for (const [name, selection] of Object.entries(value.uses?.ai ?? {})) {
        try { frozenBundleAi(root, selection); }
        catch (error) { issue(['uses', 'ai', name], (error as Error).message); }
      }
    }
    if (!issues.length) checked = value;
    return issues;
  });
  if (!checked) throw new Error('The automation analyzer omitted config validation');
  return { files, digest: automationBundleDigest(files), contractVersion: AUTOMATION_SDK_CONTRACT_VERSION,
    config: checked, docs: automationProgramDocsSchema.parse(docs), parts, aiUses, directFetch };
}

export type PreparedAutomationVersion = ReturnType<typeof prepareAutomationVersion>;
export type RunnableAutomationVersion = Pick<PreparedAutomationVersion, 'digest' | 'files'> & { config: RunnableConfig };
export type SavedVersion = PreparedAutomationVersion & { savedAt: string; savedBy: BundleReviewer };

function decodeAutomation(row: Row): BundleAutomation {
  const id = String(row.external_id), revision = Number(row.revision);
  return {
    uuid: String(row.id), id, projectUuid: row.project_task_id as string | null, project: row.project as string | null, name: String(row.name), revision,
    hash: createHash('sha256').update(JSON.stringify([row.id, revision])).digest('hex'),
    latest: String(row.latest_digest), live: row.live_digest as string | null,
    editApproval: (row.edit_approval ?? null) as AutomationEditApproval | null, enabled: Boolean(row.enabled),
    deleted: Boolean(row.deleted), builtin: row.builtin as string | null, activationRevision: row.activation_revision as number | null, disabledReason: row.disabled_reason as string | null,
    activationEpoch: row.activation_epoch as number | null,
    nextAt: row.next_at as string | null, eventAfter: row.event_after as number | null,
  };
}

const automationFrom = 'FROM automations a LEFT JOIN tasks p ON p.id=a.project_task_id';
const automationRows = `SELECT a.*,p.external_id AS project ${automationFrom}`;
export function readBundleAutomation(db: DatabaseSync, id: string, scope: string | null = null): BundleAutomation {
  const row = db.prepare(automationRows + ' WHERE a.external_id=? AND (? IS NULL OR p.external_id=? OR a.project_task_id IS NULL)').get(id, scope, scope);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Automation does not exist', undefined,
    { reason: { kind: 'automation_does_not_exist' } });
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

/** A built-in automation, the version an update last saved to it, and whether a person gave it its name. */
export function readBuiltinAutomation(db: DatabaseSync, project: string | null, builtin: string) {
  const row = db.prepare(`SELECT a.*,p.external_id AS project,
    EXISTS(SELECT 1 FROM automation_changes c WHERE c.automation_id=a.id AND c.kind='renamed') AS renamed,
    (SELECT c.digest FROM automation_changes c WHERE c.automation_id=a.id AND c.actor='system' AND c.kind IN ('created','saved')
      ORDER BY c.revision DESC LIMIT 1) AS shipped_digest
    ${automationFrom} WHERE (? IS NULL AND a.project_task_id IS NULL OR p.external_id=?) AND a.builtin=? AND a.deleted=0`).get(project, project, builtin);
  return row ? { ...decodeAutomation(row), renamed: row.renamed === 1, shipped: row.shipped_digest as string | null } : null;
}

export function activeBundlePrograms(db: DatabaseSync, root: string, timezone: string) {
  return db.prepare(`SELECT a.*,p.external_id AS project,v.config,b.contract_version ${automationFrom}
    JOIN automation_versions v ON v.automation_id=a.id AND v.digest=a.live_digest
    JOIN automation_bundles b ON b.digest=v.digest
    WHERE a.enabled=1 AND a.deleted=0 ORDER BY a.number`).all().map(row => ({
    automation: decodeAutomation(row),
    version: { digest: String(row.live_digest), contractVersion: Number(row.contract_version),
      config: runnableConfig(root, JSON.parse(String(row.config)) as AutomationConfig, timezone) },
  }));
}

function assertEditable(automation: BundleAutomation, expectedHash: string): void {
  if (automation.deleted) throw new Problem(PROBLEM_CODE.notFound, 'Automation was deleted', undefined,
    { reason: { kind: 'automation_does_not_exist' } });
  if (expectedHash !== automation.hash) throw new Problem(PROBLEM_CODE.conflict, 'Automation changed; read it again', { hash: automation.hash },
    { reason: { kind: 'automation_changed' } });
}

export function editableBundleAutomation(db: DatabaseSync, id: string, hash: string): BundleAutomation {
  const automation = readBundleAutomation(db, id);
  assertEditable(automation, hash);
  return automation;
}

function insertVersion(db: DatabaseSync, uuid: string, bundle: PreparedAutomationVersion, now: string, actor: BundleReviewer,
  change: string | null = null): boolean {
  db.prepare('INSERT INTO automation_bundles(digest,contract_version,files) VALUES (?,?,?) ON CONFLICT(digest) DO NOTHING')
    .run(bundle.digest, bundle.contractVersion, JSON.stringify(bundle.files));
  return !!db.prepare(`INSERT INTO automation_versions(automation_id,digest,saved_at,saved_by,config,docs,parts,ai_uses,direct_fetch,change)
    VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(automation_id,digest) DO UPDATE SET change=excluded.change WHERE excluded.change IS NOT NULL`)
    .run(uuid, bundle.digest, now, JSON.stringify(actor), JSON.stringify(bundle.config),
      JSON.stringify(bundle.docs), JSON.stringify(bundle.parts), JSON.stringify(bundle.aiUses), +bundle.directFetch, change).changes;
}

export function bundleVersion(db: DatabaseSync, uuid: string, digest: string): SavedVersion {
  const row = db.prepare(`SELECT v.*,b.files,b.contract_version FROM automation_versions v
    JOIN automation_bundles b USING(digest) WHERE v.automation_id=? AND v.digest=?`).get(uuid, digest);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Automation version does not exist', undefined,
    { reason: { kind: 'automation_version_does_not_exist' } });
  return { digest, contractVersion: Number(row.contract_version), savedAt: String(row.saved_at), savedBy: JSON.parse(String(row.saved_by)),
    files: automationBundleSchema.parse(JSON.parse(String(row.files))),
    config: JSON.parse(String(row.config)) as AutomationConfig,
    docs: automationProgramDocsSchema.parse(JSON.parse(String(row.docs))), parts: JSON.parse(String(row.parts)),
    aiUses: JSON.parse(String(row.ai_uses)) as RecordedAiUses,
    directFetch: Boolean(row.direct_fetch) };
}

export function bundleTrialSettings(db: DatabaseSync, root: string, uuid: string, digest: string) {
  const row = db.prepare(`SELECT config -> '$.on' AS triggers,config ->> '$.timezone' AS timezone,
    config ->> '$.limits.perDay' AS per_day,parts,direct_fetch
    FROM automation_versions v WHERE automation_id=? AND digest=?`).get(uuid, digest);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Automation version does not exist', undefined,
    { reason: { kind: 'automation_version_does_not_exist' } });
  const config = runnableConfig(root, {
    on: JSON.parse(String(row.triggers)) as AutomationConfig['on'],
    timezone: row.timezone === null ? undefined : String(row.timezone), limits: { perDay: Number(row.per_day) },
  });
  const directEffects = bundleOutsideEffects({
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
  if (!isCurrentAutomationContract(contractVersion)) throw new Problem(PROBLEM_CODE.conflict, CONTRACT_CHANGED_MESSAGE, undefined,
    { reason: { kind: 'automation_contract_changed' } });
}

export function bundleRunnableVersion(db: DatabaseSync, root: string, uuid: string, digest: string): RunnableAutomationVersion {
  const row = db.prepare(`SELECT v.config,b.files,b.contract_version FROM automation_versions v JOIN automation_bundles b ON b.digest=v.digest
    WHERE v.automation_id=? AND v.digest=?`).get(uuid, digest);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Automation version does not exist', undefined,
    { reason: { kind: 'automation_version_does_not_exist' } });
  assertCurrentAutomationContract(Number(row.contract_version));
  return { digest, config: runnableConfig(root, JSON.parse(String(row.config)) as AutomationConfig), files: automationBundleSchema.parse(JSON.parse(String(row.files))) };
}
type AutomationAcknowledgement = { readonly source: 'auto' };
function actorMessage(actor: BundleReviewer) {
  return actor.kind === 'main' && actor.provider === 'screen' ? actor.message : undefined;
}

function badgeMatch(db: DatabaseSync, message: string, expected: string | null): AutomationMessageChange['badgeMatch'] {
  const badge = db.prepare(`SELECT json_extract(record,'$.message.automation') AS badge FROM runs
    WHERE request_id=? AND attempt=0 AND task_id IS NULL`).get(message)?.badge;
  return typeof badge !== 'string' ? 'no_badge' : badge === expected ? 'match' : 'mismatch';
}

type MessageSource = { message?: string; scheduleTimezone?: string };

export function scheduleTimezone(root: string, config: AutomationConfig): string | undefined {
  return automationTriggers(config.on)[0]?.event === 'schedule' ? runnableConfig(root, config).timezone : undefined;
}

function recordChange(db: DatabaseSync, automation: BundleAutomation, source: MessageSource & {
  kind: BundleChange; actor: BundleReviewer; at: string; acknowledgement?: AutomationAcknowledgement;
}) {
  const { kind, actor, at, message, acknowledgement } = source;
  const match = message ? badgeMatch(db, message, kind === 'created' ? null : automation.id) : null;
  // Hook changes share the latest settings snapshot. Both writes run in the same transaction.
  const state = message ? db.prepare(`SELECT after_version_id FROM change_history
    WHERE kind='automation' AND target_id=? ORDER BY seq DESC LIMIT 1`).get(automation.id) : undefined;
  db.prepare(`INSERT INTO automation_changes(automation_id,revision,kind,actor,digest,acknowledgement,message_id,badge_match,at,
      state_version_id,schedule_timezone) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(automation.uuid, automation.revision, kind,
      normalizeHistoryActor(actor), automation.latest, acknowledgement === undefined ? null : JSON.stringify(acknowledgement), message ?? null, match, at,
      state?.after_version_id ?? null, message ? source.scheduleTimezone ?? null : null);
  touch(db, { kind: 'automation', id: automation.id });
}

const historyActions = {
  created: 'created', saved: 'updated', renamed: 'updated', approval_changed: 'updated', enabled: 'activated',
  disabled: 'deactivated', deleted: 'removed', restored: 'restored',
} as const;
const operationKinds = {
  created: 'automation/new', saved: 'automation/save', renamed: 'automation/rename', approval_changed: 'automation/approval/set',
  enabled: 'automation/enable', disabled: 'automation/disable', deleted: 'automation/delete', restored: 'automation/restore',
} as const;
type SettingsChange = keyof typeof historyActions;
type RecordedReason = { readonly reasonId: number | null };
type SettingsChangeSource = MessageSource & {
  kind: SettingsChange;
  actor: BundleReviewer;
  at: string;
  acknowledgement?: AutomationAcknowledgement;
  reason: AutomationChangeReason | RecordedReason;
};

function recordBundleReason(db: DatabaseSync, source: SettingsChangeSource, at: number): number | null {
  const kind = operationKinds[source.kind];
  const { reason, actor } = source;
  if (reason === null) return null;
  if (typeof reason === 'string') return saveChangeReason(db, { at, actor, kind, reason });
  if ('reasonId' in reason) return reason.reasonId;
  return startChangeOperation(db, { at, actor, kind }).addReason({ source: 'system', text: reason.system });
}

function recordBundleSettings(db: DatabaseSync, before: BundleAutomation | null, after: BundleAutomation, source: SettingsChangeSource) {
  const at = Date.parse(source.at);
  const historySeq = recordAutomationHistory(db, {
    before, after, at, actor: source.actor, action: historyActions[source.kind], reasonId: () => recordBundleReason(db, source, at),
  });
  // Stopping an already stopped automation still revokes work, but has no settings change to show.
  const message = historySeq === null ? undefined : source.message ?? actorMessage(source.actor);
  recordChange(db, after, { ...source, message });
  return historySeq;
}

export function createBundleAutomation(db: DatabaseSync, project: string | null, name: string, bundle: PreparedAutomationVersion,
  actor: BundleReviewer, at: string, reason: AutomationChangeReason, source?: MessageSource, builtin: string | null = null) {
  const uuid = randomUUID(), projectUuid = project === null ? null : bundleProject(db, project);
  const row = db.prepare(`INSERT INTO automations(id,number,project_task_id,name,latest_digest,builtin,revision)
    VALUES (?, (SELECT coalesce(max(number),0)+1 FROM automations),?,?,?,?,1) RETURNING external_id`)
    .get(uuid, projectUuid, name, bundle.digest, builtin)!;
  insertVersion(db, uuid, bundle, at, actor);
  const automation = readBundleAutomation(db, String(row.external_id));
  db.prepare('UPDATE automation_previews SET automation_id=? WHERE project_task_id IS ? AND automation_id IS NULL AND digest=?')
    .run(uuid, projectUuid, bundle.digest);
  recordBundleSettings(db, null, automation, { kind: 'created', actor, at, ...source, reason });
  return { automation, inserted: true };
}

/**
 * Save a version as the latest. One an alpacawork update ships (`shipped`) is recorded even where its content is the latest
 * already: that record is what tells the next start that this release has arrived (readBuiltinAutomation).
 */
export function saveBundleAutomation(db: DatabaseSync, root: string, automation: BundleAutomation, bundle: PreparedAutomationVersion,
  actor: BundleReviewer, now: Date, reason: AutomationChangeReason, source?: MessageSource,
  shipped?: { name: string; change: string | null }) {
  const at = now.toISOString();
  const inserted = insertVersion(db, automation.uuid, bundle, at, actor, shipped?.change);
  const values = { ...automation, name: shipped?.name ?? automation.name, latest: bundle.digest };
  if (!shipped && values.latest === automation.latest) return { automation, inserted };
  const saved = writeBundleSettings(db, automation, values, { kind: 'saved', actor, at, ...source, reason });
  const updated = values.latest !== automation.latest
    ? bundleMaybeAutoApplyEdit(db, root, saved.automation, now)
    : saved.automation;
  return { automation: updated, inserted };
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

export function bundleWhen(config: AutomationConfig, filter: string | null) {
  return { on: automationTriggers(config.on).map(({ event, where }) => ({ event, where: where ?? null })), filter };
}

const DEFAULT_TIMEOUT_MINUTES = 10;

/** The limits a saved version runs under, with the defaults of the ones its config leaves out. */
export function bundleLimits({ limits, timezone }: RunnableConfig): AutomationVersion['facts']['limits'] {
  return { perDay: limits.perDay, cooldownMinutes: limits.cooldownMinutes ?? 0, waitForPrevious: limits.waitForPrevious ?? true,
    until: limits.until ?? null, timeoutMinutes: limits.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES,
    aiCallsPerDay: limits.aiCallsPerDay ?? 20, tasksPerRun: limits.tasksPerRun ?? 0, timezone };
}

export function bundleVersionSummaries(db: DatabaseSync, uuid: string) {
  const rows = db.prepare(`SELECT digest,saved_at,saved_by,change,json_extract(config,'$.limits.timeoutMinutes') AS timeout_minutes
    FROM automation_versions WHERE automation_id=? ORDER BY saved_at DESC,digest`).all(uuid);
  return rows.map((row, index) => ({
    number: rows.length - index,
    digest: String(row.digest), savedAt: String(row.saved_at), savedBy: JSON.parse(String(row.saved_by)),
    timeoutMinutes: Number(row.timeout_minutes ?? DEFAULT_TIMEOUT_MINUTES),
    change: row.change as string | null,
  }));
}

/** Resolves an individual automation's edit approval policy from its override, project chain, and global setting. */
export function resolveAutomationEditApproval(
  db: DatabaseSync,
  automation: Pick<BundleAutomation, 'projectUuid' | 'editApproval'>,
): AutomationApprovalPolicy {
  const scope = resolveScopedSettings(db, automation.projectUuid, ['automations.edit_approval']).settings['automations.edit_approval'];
  const inherited: AutomationInheritedApproval = { value: scope.effective, source: scope.source };
  const setting = automation.editApproval;
  const effective = setting ?? inherited.value;
  const source: AutomationApprovalSource = setting !== null ? { kind: 'automation' } : inherited.source;
  return { setting, effective, source, inherited };
}

/** Whether turning the latest version on opens the before-on band: it was never enabled, or a destination is missing. */
export function bundleNeedsBeforeEnable(options: { latestEverEnabled: boolean; missingDestinations: readonly string[] }): boolean {
  return !options.latestEverEnabled || options.missingDestinations.length > 0;
}

/** The version enabled last, which is still the approved one while the automation is off. */
function lastEnabledVersion(db: DatabaseSync, uuid: string): string | null {
  const change = db.prepare(`SELECT digest FROM automation_changes
    WHERE automation_id=? AND kind='enabled' ORDER BY revision DESC LIMIT 1`).get(uuid);
  return change ? String(change.digest) : null;
}

const ENABLED_BY = { human: 'person', coordinator: 'coordinator', run: 'ai', system: 'system' } as const;

/** The one projection of how the latest edit version stands for the screen. */
export function bundleEditApplication(
  db: DatabaseSync,
  automation: Pick<BundleAutomation, 'uuid' | 'latest' | 'live'>,
  editApproval: AutomationApprovalPolicy,
  lastEnabledDigest: string | null,
): AutomationEditStatus {
  const applied = automation.live ?? lastEnabledDigest;
  if (applied !== null && automation.latest === applied) {
    const change = db.prepare(`SELECT actor,acknowledgement FROM automation_changes
      WHERE automation_id=? AND kind='enabled' ORDER BY revision DESC LIMIT 1`).get(automation.uuid);
    let acknowledgement: { source?: unknown } | null = null;
    if (typeof change?.acknowledgement === 'string') {
      try { acknowledgement = JSON.parse(change.acknowledgement) as { source?: unknown }; } catch { acknowledgement = null; }
    }
    return { state: 'applied', by: acknowledgement?.source === 'auto' ? 'auto' : ENABLED_BY[change!.actor as keyof typeof ENABLED_BY] };
  }
  if (editApproval.effective === 'manual') return { state: 'awaiting', reason: 'manual' };
  if (automation.live === null) return { state: 'awaiting', reason: 'not_running' };
  return { state: 'awaiting', reason: 'unapplied' };
}

export function listedBundleVersions(db: DatabaseSync, root: string, uuids: string) {
  const timezone = savedTimeZone(root);
  const versions = new Map<string, Map<string, {
    savedAt: string;
    destinations: string[];
    view: AutomationListEntry['latest'];
  }>>();
  const rows = db.prepare(`SELECT a.id,v.digest,v.saved_at,v.config,json_extract(v.docs,'$.condition.summary') AS condition_summary,
    json_type(v.docs,'$.condition')='object' AS has_condition,
    json_array_length(v.ai_uses,'$.default')>0 AS has_default_ai
    FROM json_each(?) i JOIN automations a ON a.id=i.value JOIN automation_versions v
      ON v.automation_id=a.id AND v.digest IN (a.latest_digest,a.live_digest)`).all(uuids);
  for (const row of rows) {
    const uuid = String(row.id);
    const config = runnableConfig(root, JSON.parse(String(row.config)) as AutomationConfig, timezone);
    const destinations = [...(config.uses?.destinations ?? [])];
    const byDigest = versions.get(uuid) ?? new Map();
    byDigest.set(String(row.digest), {
      savedAt: String(row.saved_at),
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
  const saved = bundleVersion(db, automation.uuid, digest), config = runnableConfig(root, saved.config);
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
    outsideEffects: effects,
    sourceRequest: includeSource ? versionSourceRequest(db, automation.uuid, digest) : null,
    facts: {
      when: bundleWhen(config, saved.docs.condition?.summary ?? null),
      limits: bundleLimits(config),
      ai: aiFacts,
      outside,
      directNetwork: effects.some(effect => effect.kind === 'network'),
      coordinator: Boolean(config.uses?.coordinator),
    },
    missingDestinations, preview: latestPreview ? automationSavedPreviewSchema.parse(JSON.parse(String(latestPreview.summary))) : null,
  };
}

type BundleSettings = Pick<BundleAutomation, 'name' | 'latest' | 'live' | 'editApproval' | 'activationRevision' | 'activationEpoch'
  | 'disabledReason' | 'deleted' | 'nextAt' | 'eventAfter'>;

function writeBundleSettings(db: DatabaseSync, automation: BundleAutomation, values: BundleSettings, source: SettingsChangeSource) {
  const turningOff = source.kind === 'disabled' || (!automation.deleted && values.deleted);
  const swapping = automation.live !== null && values.live !== null && automation.live !== values.live;
  db.prepare(`UPDATE automations SET name=?,latest_digest=?,live_digest=?,edit_approval=?,activation_revision=?,activation_epoch=?,disabled_reason=?,deleted=?,
    next_at=?,event_after=?,revision=revision+1 WHERE id=?`)
    .run(values.name, values.latest, values.live, values.editApproval, values.activationRevision, values.activationEpoch, values.disabledReason, +values.deleted,
      values.nextAt, values.eventAfter, automation.uuid);
  if (turningOff || swapping) {
    const pending = db.prepare(`UPDATE automation_runs SET state='skipped',phase=NULL,version=version+1,expires_at=NULL,finished_at=?,
      reason_kind=?,reason=?
      WHERE automation_id=? AND state IN ('waiting','running') AND (?=1 OR mode='live') AND attempt IS NULL RETURNING number`)
      .all(source.at, turningOff ? 'off' : 'version_changed', turningOff ? 'Automation turned off' : 'The enabled version changed', automation.uuid, +turningOff);
    for (const row of pending) {
      settleBundleSignalReceipts(db, { uuid: automation.uuid, number: Number(row.number) }, source.at);
      touch(db, { kind: 'automation_run', id: JSON.stringify([automation.id, row.number]) });
    }
    db.prepare('DELETE FROM automation_pending_skill_events WHERE automation_id=?').run(automation.uuid);
  }
  if (turningOff) {
    requestBundleStop(db, automation, new Date(source.at));
    db.prepare(`UPDATE automation_previews SET attempt=json_set(attempt,'$.phase','stopping')
      WHERE automation_id=? AND result IS NULL AND attempt IS NOT NULL`).run(automation.uuid);
  }
  const result = readBundleAutomation(db, automation.id);
  const historySeq = recordBundleSettings(db, automation, result, source);
  return { automation: result, historySeq };
}

function stoppedBundleSettings(disabledReason: string | null) {
  return { live: null, activationRevision: null, activationEpoch: null, nextAt: null, eventAfter: null, disabledReason };
}

/** Sets or clears an individual automation's edit approval override without switching the live version. */
export function setBundleEditApproval(db: DatabaseSync, automation: BundleAutomation, approval: AutomationEditApproval | null,
  reason: AutomationChangeReason, actor: BundleReviewer, at: string): BundleAutomation {
  if (automation.editApproval === approval) return automation;
  return writeBundleSettings(db, automation, { ...automation, editApproval: approval },
    { kind: 'approval_changed', actor, at, reason }).automation;
}

/** Expected reasons a saved version cannot start running yet; the caller leaves it waiting for a person. */
function bundleEnableRefusal(db: DatabaseSync, root: string, automation: BundleAutomation, version: SavedVersion, now: Date): Problem | null {
  try {
    assertCurrentAutomationContract(version.contractVersion);
    if (version.config.limits.until && automationLocalDay(runnableConfig(root, version.config).timezone, now) > version.config.limits.until)
      return new Problem(PROBLEM_CODE.conflict, 'The automation has expired', undefined,
        { reason: { kind: 'automation_expired' } });
    if (automation.builtin && version.savedBy.kind === 'system') {
      checkBuiltinAi(root, version.config, version.aiUses);
    } else {
      for (const selection of Object.values(version.config.uses?.ai ?? {})) frozenBundleAi(root, selection);
    }
    const missingDestinations = bundleMissingDestinations(db, root, automation.projectUuid, version.config.uses?.destinations ?? []);
    if (missingDestinations.length)
      return new Problem(PROBLEM_CODE.invalidInput, `Enter the missing destinations before enabling: ${missingDestinations.join(', ')}`,
        undefined, { reason: { kind: 'automation_destination_missing', names: missingDestinations } });
    return null;
  } catch (error) {
    if (error instanceof Problem) return error;
    throw error;
  }
}

/** Expected refusal for enabling or keeping a saved version running, or null when its preconditions hold. */
export function bundleVersionEnableRefusal(db: DatabaseSync, root: string, automation: BundleAutomation, digest: string, now: Date): Problem | null {
  return bundleEnableRefusal(db, root, automation, bundleVersion(db, automation.uuid, digest), now);
}

/** Whether the latest version waits for a person's approval: under manual edit approval, any version but the one enabled last. */
export function latestAwaitsPerson(db: DatabaseSync, automation: BundleAutomation): boolean {
  return resolveAutomationEditApproval(db, automation).effective === 'manual' && lastEnabledVersion(db, automation.uuid) !== automation.latest;
}

export function bundleLifecycle(db: DatabaseSync, root: string, automation: BundleAutomation, command:
  { kind: 'enabled'; approvedBy?: 'auto' } | { kind: 'disabled'; disabledReason?: string } | { kind: 'deleted' }
  | { kind: 'restored'; digest: string } | { kind: 'renamed'; name: string }, reason: AutomationChangeReason,
  actor: BundleReviewer, now: Date): BundleAutomation {
  const at = now.toISOString(), values: BundleSettings = { ...automation };
  let acknowledgement: AutomationAcknowledgement | undefined;
  let timezone: string | undefined;
  switch (command.kind) {
    case 'enabled': {
      const version = bundleVersion(db, automation.uuid, automation.latest);
      const refusal = bundleEnableRefusal(db, root, automation, version, now);
      if (refusal) throw refusal;
      if ((actor.kind === 'main' || actor.kind === 'placement') && latestAwaitsPerson(db, automation))
        throw new Problem(PROBLEM_CODE.forbidden, 'Only a person enables a new version of this automation: its edit approval is manual');
      if (command.approvedBy === 'auto') {
        acknowledgement = { source: 'auto' };
      }
      if (automation.latest === automation.live) return automation;
      values.live = automation.latest;
      values.activationRevision = automation.revision + 1;
      values.activationEpoch = automation.activationEpoch ?? values.activationRevision;
      values.disabledReason = null;
      const config = runnableConfig(root, version.config);
      timezone = scheduleTimezone(root, config);
      const { next, after } = startingBundlePosition(bundleEventReader(config.on), db, config, now);
      values.nextAt = next;
      values.eventAfter = after;
      break;
    }
    case 'deleted':
      if (automation.builtin) throw new Problem(PROBLEM_CODE.forbidden, 'A built-in automation cannot be deleted. Turn it off instead.',
        undefined, { reason: { kind: 'automation_builtin_delete' } });
      values.deleted = true;
    // Both operations revoke all ongoing work.
    case 'disabled':
      Object.assign(values, stoppedBundleSettings(command.kind === 'disabled' ? command.disabledReason ?? null : null));
      break;
    case 'restored': {
      const version = bundleVersion(db, automation.uuid, command.digest);
      if (values.latest === command.digest) return automation;
      if (actorMessage(actor)) timezone = scheduleTimezone(root, version.config);
      values.latest = command.digest;
      break;
    }
    case 'renamed':
      if (values.name === command.name) return automation;
      values.name = command.name;
      break;
  }
  return writeBundleSettings(db, automation, values, { kind: command.kind, actor, at, acknowledgement, reason, scheduleTimezone: timezone }).automation;
}

/**
 * The one synchronous automatic application path, on edit save and for a built-in release at start: applies the latest version to a currently
 * running automation only when the resolved approval policy is auto, and all enable
 * preconditions hold. Otherwise leaves the running version active for a person to confirm.
 */
export function bundleMaybeAutoApplyEdit(db: DatabaseSync, root: string, automation: BundleAutomation, now: Date): BundleAutomation {
  if (automation.deleted || automation.live === null || automation.live === automation.latest) return automation;
  if (resolveAutomationEditApproval(db, automation).effective !== 'auto') return automation;
  if (bundleVersionEnableRefusal(db, root, automation, automation.latest, now)) return automation;
  return bundleLifecycle(db, root, automation, { kind: 'enabled', approvedBy: 'auto' },
    systemChangeReason(AUTOMATION_SYSTEM_REASONS.autoApplyEdit), { kind: 'system' }, now);
}

/**
 * Restores an automation's saved metadata and existence without ever changing the live version or run history.
 * Deleted automations come back stopped; removing a live or built-in automation is refused.
 */
export function restoreBundleAutomation(db: DatabaseSync, id: string,
  target: Pick<BundleSettings, 'name' | 'latest' | 'deleted'>, actor: { kind: 'human' }, at: string, reasonId: number | null): number {
  const current = readBundleAutomation(db, id);
  if (target.deleted) {
    if (current.builtin) throw new Problem(PROBLEM_CODE.conflict, 'A built-in automation cannot be removed', undefined,
      { reason: { kind: 'automation_builtin_delete' } });
    if (current.live !== null) throw new Problem(PROBLEM_CODE.conflict, 'Turn off the automation before removing it', undefined,
      { reason: { kind: 'automation_delete_while_on' } });
  }
  const values = { ...current, ...target };
  if (target.deleted || current.deleted) Object.assign(values, stoppedBundleSettings(null));
  const { historySeq } = writeBundleSettings(db, current, values, { kind: 'restored', actor, at, reason: { reasonId } });
  if (historySeq === null) throw new Problem(PROBLEM_CODE.conflict, 'The automation settings did not change', undefined,
    { reason: { kind: 'restore_already_current' } });
  return historySeq;
}

export function bundleHookChange(db: DatabaseSync, automation: BundleAutomation, operation: 'create' | 'rotate' | 'delete',
  seed: string, actor: BundleReviewer, at: string) {
  const has = db.prepare('SELECT 1 FROM automation_secrets WHERE automation_id=?').get(automation.uuid);
  if (operation === 'create' && has) return automation;
  if (operation !== 'create' && !has) throw new Problem(PROBLEM_CODE.notFound, 'HTTP hook does not exist', undefined,
    { reason: { kind: 'automation_hook_does_not_exist' } });
  if (operation === 'delete') db.prepare('DELETE FROM automation_secrets WHERE automation_id=?').run(automation.uuid);
  else {
    const version = bundleVersion(db, automation.uuid, automation.latest);
    if (automationOnEvent(version.config.on).source !== 'signal') throw new Problem(PROBLEM_CODE.conflict, 'Only a signal automation can have an HTTP hook', undefined,
      { reason: { kind: 'automation_hook_signal_only' } });
    db.prepare(`INSERT INTO automation_secrets VALUES (?,?) ON CONFLICT(automation_id) DO UPDATE SET hook_token=excluded.hook_token`)
      .run(automation.uuid, seed);
  }
  db.prepare('UPDATE automations SET revision=revision+1 WHERE id=?').run(automation.uuid);
  const result = readBundleAutomation(db, automation.id);
  recordChange(db, result, { kind: operation === 'create' ? 'hook_created' : operation === 'rotate' ? 'hook_rotated' : 'hook_deleted',
    actor, at, message: actorMessage(actor) });
  return result;
}

export const automationLocalDay = (timezone: string, now: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

// A version's sourceRequest is the conversation that supplied it. Any task instructions
// are produced at run time, so a settings change has no request text to expose.
export function automationMessageChanges(db: DatabaseSync, messageIdsJson: string): Map<string, AutomationMessageChange[]> {
  const changes = new Map<string, AutomationMessageChange[]>();
  const rows = db.prepare(`SELECT c.message_id,a.external_id,s.name,a.deleted,c.kind,c.revision,c.badge_match,
      c.schedule_timezone,CASE WHEN c.schedule_timezone IS NOT NULL THEN (
        SELECT v.config ->> '$.on.where.cron' FROM automation_versions v
        WHERE v.automation_id=c.automation_id AND v.digest=c.digest
      ) END AS cron
    FROM automation_changes c JOIN automations a ON a.id=c.automation_id
    LEFT JOIN automation_state_versions s ON s.id=c.state_version_id AND s.automation_id=c.automation_id
    WHERE c.message_id IN (SELECT value FROM json_each(?)) ORDER BY c.at,a.number,c.revision`).all(messageIdsJson);
  for (const row of rows) {
    const id = String(row.message_id), list = changes.get(id) ?? [];
    list.push({ automationId: String(row.external_id), deleted: Boolean(row.deleted),
      ...(typeof row.name === 'string' ? { name: redactSecrets(row.name) } : {}),
      ...(typeof row.cron === 'string' && typeof row.schedule_timezone === 'string'
        ? { schedule: { cron: row.cron, timezone: row.schedule_timezone } } : {}),
      kind: (row.kind === 'saved' ? 'edited' : row.kind) as AutomationMessageChange['kind'],
      revision: Number(row.revision), badgeMatch: row.badge_match as AutomationMessageChange['badgeMatch'] });
    changes.set(id, list);
  }
  return changes;
}
