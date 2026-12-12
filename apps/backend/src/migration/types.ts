/** Types and pluggable data-transform boundary for v0.1.15 -> v0.2.0 migration. */

export type MigrationPhase =
  | 'copied'
  | 'paused'
  | 'stopped'
  | 'delta_copied'
  | 'swapped'
  | 'verifying'
  | 'opened'
  | 'rolled_back';

export type MigrationVerifyMarker = {
  version: 1;
  migrationId: string;
  startedAt: string;
  fromVersion: string;
  toVersion: string;
  journalPath: string;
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
  releasesDir: string | null;
  serviceName: string | null;
  serviceWasRunning: boolean;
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

export type TransformSummary = {
  deliverablesCreated: number;
  versionsCreated: number;
  partsCreated: number;
  unconvertedRows: UnconvertedRow[];
  missingSourceFiles: MissingSourceFile[];
  failedCopies: FailedFileCopy[];
  priorValueFiles: string[];
  checklistEventsUpdated: number;
  schemaChanges: SchemaFieldChange[];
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
 * Pluggable hook for transforming the copied 0.1.15 SQLite database into the 0.2.0 schema
 * (deliverables entities, checklist events, field removals, and staged prior-value docs).
 * Stage 1 wires a pass-through default until the 0.2.0 store tables land.
 */
export type MigrateDataTransform = {
  readonly id: string;
  readonly implemented: boolean;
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
  schemaChanges: [],
});

export const passthroughDataTransform: MigrateDataTransform = {
  id: 'passthrough',
  implemented: false,
  transform: () => emptyTransformSummary(),
  verify: () => ({ ok: true, failures: [] }),
};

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
  transformImplemented: boolean;
  transformSummary: TransformSummary;
};
