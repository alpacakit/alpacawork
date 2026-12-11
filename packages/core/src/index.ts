export * from './errors.js';
export * from './platform/index.js';
export { TARGETS, type HostTarget } from './platform/targets.js';
export * from './redact.js';
export type { HostFacts, HostReading, HostMeasurement, ProcessStat } from './platform/host.js';
export * from './immutable-files.js';
export * from './platform/process-identity.js';
export * from './reasons.js';
export type { CommandPlan, FolderDialog, HostAdapter, HostProcess, ProcessGroup, RunProcess } from './platform/types.js';

export { CleanupFailure, withResources, withResourcesAsync } from './resource-scope.js';
export type { ServiceDefinition, ServiceObservation } from './platform/service-definition.js';
export { validateService } from './platform/service-definition.js';
export * from './release-location.js';
export { shellQuote } from './shell.js';
export * from './executable.js';
export * from './text-excerpt.js';
export { runExternalCommand } from './platform/windows-run.js';
