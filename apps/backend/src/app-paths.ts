import { backendEntryPath, WINDOWS_RUN_ENTRY } from '../../../scripts/app-root.mjs';
import { appRoot } from '../../../scripts/app-root.mjs';
export { appRoot };
export { externalGroupEntry } from '../../../scripts/app-root.mjs';
export const BACKEND_ENTRIES = {
  backend: 'backend-entry',
  maintenance: 'maintenance-entry',
  'installation/skills-update': 'installation/skills-update',
  'installation/local-cli': 'installation/local-cli',
  [WINDOWS_RUN_ENTRY]: 'windows-run-entry',
  'run-manager': 'run-manager',
  'automation-bundle': 'automations/bundle-entry',
  'agents/probe-process': 'agents/probe-process',
  'receiver/read-thread-worker': 'receiver/read-thread-worker',
  'control/long-read-worker': 'control/long-read-worker',
  'analysis/rebuild-worker': 'analysis/rebuild-worker',
  'analysis/tally-worker': 'analysis/tally-worker',
  'runs/run-git-worker': 'runs/run-git-worker',
  'changes/watch-worker': 'changes/watch-worker',
  'analysis/failure-diagnostics-worker': 'analysis/failure-diagnostics-worker',
  'receiver/workspace-file-worker': 'receiver/workspace-file-worker',
  'storage-format': 'storage-format',
  'schema-manifest': 'schema-manifest',
  'host-target': 'host-target',
  'release/npm-fetch': 'release/npm-fetch-entry',
  'package-version': 'package-version',
  'release/distribution': 'release/distribution-entry',
  'release/npm-validate': 'release/npm-validate',
  'release/update-controller': 'release/update-controller-entry',
  'release/update-capabilities': 'release/update-capabilities-entry',
} as const;
export const backendEntry = (name: keyof typeof BACKEND_ENTRIES, root = appRoot(import.meta.url)) =>
  backendEntryPath(root, name);
