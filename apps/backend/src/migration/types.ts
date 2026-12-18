/** Types and pluggable data-transform boundary for v0.1.15 -> v0.2.0 migration. */
import type { ServiceDefinition } from '@alpacawork/core';
import type { Installation } from '../installation/store.js';

export type MigrationPhase =
  | 'copied'
  | 'paused'
  | 'stopped'
  | 'delta_copied'
  | 'swapped'
  | 'verifying'
  | 'opened'
  | 'rolled_back';

/** Switch phases that represent an in-progress cutover eligible for `--resume`. */
export const IN_PROGRESS_SWITCH_PHASES: readonly MigrationPhase[] = [
  'paused',
  'stopped',
  'delta_copied',
  'swapped',
];

/** Phases eligible for rollback (`--rollback` or `migrate back`). */
export const ROLLBACKABLE_SWITCH_PHASES: readonly MigrationPhase[] = [
  ...IN_PROGRESS_SWITCH_PHASES,
  'verifying',
];

/** Core tables verified for exact row-count parity between backed-up 0.1.15 source and transformed 0.2.0 target. */
export const PARITY_TABLES = [
  'tasks',
  'task_log',
  'requests',
  'runs',
  'placements',
  'checklist_events',
  'automations',
] as const;

export type MigrationVerifyMarker = {
  version: 1;
  migrationId: string;
  startedAt: string;
  fromVersion: string;
  toVersion: string;
  journalPath: string;
};

export type InstallationTransition = {
  recordPath: string;
  workspaceIdentity: string | null;
  beforeRelease: string | null;
  afterRelease: string | null;
  before: Installation | null;
  after: Installation | null;
  serviceBefore: ServiceDefinition | null;
  serviceAfter: ServiceDefinition | null;
};

export type MigrationJournal = {
  version: 1;
  migrationId: string;
  workspace: string;
  nextWorkspace: string;
  oldWorkspace: string;
  fromVersion: string;
  toVersion: string;
  phase: MigrationPhase;
  startedAt: string;
  updatedAt: string;
  openedAt?: string;
  rolledBackAt?: string;
  targetRelease: string | null;
  previousRelease: string | null;
  /** Target of the `previous` release pointer before `switch` overwrote it (restored on rollback). */
  previousBeforeSwitch?: string | null;
  releasesDir: string | null;
  /** SHA-256 of the 0.1.x release switch journal recorded at switch preflight; null when none existed. */
  legacyReleaseJournalSha256?: string | null;
  /** Set once the committed 0.2.0 journal has been written for the target, so `--resume` does not repeat it. */
  releaseJournalHandedOver?: boolean;
  /** Set before the first directory rename once the pre-change release checks passed; resume then never repeats them. */
  releaseChecksPassed?: boolean;
  installationRecordPath?: string;
  /** Exact bytes of the 0.1.x installation record, base64-encoded so `migrate back` can restore them verbatim. */
  previousInstallationBytesBase64?: string | null;
  targetInstallation?: Installation | null;
  previousServiceDefinition?: ServiceDefinition | null;
  targetServiceDefinition?: ServiceDefinition | null;
  serviceName: string | null;
  serviceWasRunning: boolean;
  /** Entries planned to be moved by rename, recorded before any renameSync so rollback restores them even after a crash. */
  plannedMoveRootEntries?: string[];
  plannedMoveDataEntries?: string[];
  movedRootEntries: string[];
  movedDataEntries: string[];
  placedPriorDocs: string[];
  lastError?: string;
};

export type ControlDbVersionKind =
  | '0.1.15'
  | '0.1.older'
  | '0.2.0_or_newer'
  | 'missing'
  | 'unknown';

export type ControlDbVersionInfo = {
  kind: ControlDbVersionKind;
  userVersion: number | null;
  migrationsCount: number;
  latestMigration: string | null;
  message: string;
};

export type UnconvertedRow = {
  taskId: string;
  field: 'artifact' | 'pr';
  raw: string;
  reason: string;
};

export type MissingSourceFile = {
  taskId: string;
  path: string;
  raw: string;
};

export type FailedFileCopy = {
  taskId: string;
  path: string;
  raw: string;
  error: string;
};

export type SchemaFieldChange = {
  scope: string;
  removedFields: string[];
  note: string;
};

export type DeliverableMapping = {
  taskId: string;
  field: 'artifact' | 'pr';
  raw: string;
  outcome: 'deliverable' | 'deduplicated_pr' | 'unconverted' | 'missing_file' | 'failed_copy';
  deliverableId: string | null;
  parts: string[];
  note: string;
};

/**
 * Canonical list of columns whose 0.1.x TEXT Run IDs ('R123') are converted to
 * `INTEGER REFERENCES runs(id)` in the 0.2.0 schema.
 */
export const RUN_ID_INTEGER_COLUMNS = [
  'checklist_events.run_id',
  'check_catalog_events.run_id',
  'requests.head_run_id',
  'requests.about_run_id',
  'returns.boundary_run_id',
  'result_decisions.actor_run_id',
  'result_decisions.subject_run_id',
] as const;

export type RunIdIntegerColumn = (typeof RUN_ID_INTEGER_COLUMNS)[number];

export type DanglingRunReference = {
  table: string;
  column: string;
  columnSpec: RunIdIntegerColumn;
  count: number;
  samples: Array<{ rowId: string; rawValue: string }>;
};

export type TransformSummary = {
  deliverablesCreated: number;
  versionsCreated: number;
  partsCreated: number;
  unconvertedRows: UnconvertedRow[];
  missingSourceFiles: MissingSourceFile[];
  failedCopies: FailedFileCopy[];
  priorValueFiles: string[];
  checklistEventsUpdated: number;
  runIdColumnsConverted: Partial<Record<RunIdIntegerColumn, number>>;
  schemaChanges: SchemaFieldChange[];
  deliverableMappings: DeliverableMapping[];
};

export type TransformContext = {
  sourceWorkspace: string;
  targetWorkspace: string;
  targetDbPath: string;
  stagingPriorValuesDir: string;
};

export type TransformVerifyContext = {
  sourceDbPath: string;
  targetDbPath: string;
  sourceWorkspace: string;
  targetWorkspace: string;
  summary: TransformSummary;
};

/**
 * Pluggable hook for transforming the copied 0.1.15 SQLite database into the 0.2.0 schema.
 *
 * Contract for 0.2.0 transform implementations:
 * - Imported deliverable versions MUST set `change = NULL`; provenance (imported from 0.1 field +
 *   last-updated timestamp) belongs in `deliverables.note`.
 * - The `workspace_identity` table row MUST be preserved unchanged.
 * - All columns in `RUN_ID_INTEGER_COLUMNS` convert `'R123'` text values to `INTEGER REFERENCES runs(id)`.
 * - Prior values of `artifact`/`pr` are written as `<taskId>.md` under `stagingPriorValuesDir`
 *   (and placed into `tasks/<taskId>/migration/0.1-deliverables.md` only on `migrate open`).
 *
 * Stage 1 wires a pass-through default until the 0.2.0 store tables land.
 */
export type MigrateDataTransform = {
  readonly id: string;
  transform(context: TransformContext): Promise<TransformSummary> | TransformSummary;
  verify?(context: TransformVerifyContext): Promise<{ ok: boolean; failures: string[] }> | { ok: boolean; failures: string[] };
};

export const emptyTransformSummary = (): TransformSummary => ({
  deliverablesCreated: 0,
  versionsCreated: 0,
  partsCreated: 0,
  unconvertedRows: [],
  missingSourceFiles: [],
  failedCopies: [],
  priorValueFiles: [],
  checklistEventsUpdated: 0,
  runIdColumnsConverted: {},
  schemaChanges: [],
  deliverableMappings: [],
});

export type CopyManifest = {
  version: 1;
  createdAt: string;
  sourceWorkspace: string;
  nextWorkspace: string;
  fromVersion: string;
  toVersion: string;
  targetRelease: string | null;
  releasesDir: string | null;
  sourceDbSha256: string;
  targetDbSha256: string;
  sourceCounts: Record<string, number>;
  targetCounts: Record<string, number>;
  transformId: string;
  transformSummary: TransformSummary;
};
