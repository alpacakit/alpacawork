export * from './errors.js';
export { platform } from './platform/index.js';
export * from './posix.js';
export * from './redact.js';
export type { HostFacts, HostReading, HostMeasurement, ProcessStat } from './platform/host.js';
export * from './immutable-files.js';
export * from './platform/process-identity.js';
export * from './reasons.js';
export * from './platform/targets.js';
export type {
  ClaimedLock, FileNameIssue, FolderDialog, HostAdapter, HostProcess, LaunchPlan, LockHandoff,
  PrivateFileStatus, ProcessGroupHandle, ReplaceFileOptions, RunProcess, TelemetryOs,
} from './platform/types.js';

export { processRows, isLiveProcess } from './platform/posix-process.js';
export { CleanupFailure, withResources, withResourcesAsync } from './resource-scope.js';
export type { ServiceDefinition, ServiceObservation } from './platform/service-definition.js';
export { validateService } from './platform/service-definition.js';
export * from './release-location.js';
export { shellQuote } from './shell.js';
export * from './executable.js';
export * from './text-excerpt.js';
