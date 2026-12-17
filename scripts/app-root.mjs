import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Find the installation root from any chunk below apps/<app>/{dist,test-dist}. */
export function appRoot(moduleUrl) {
  for (let at = dirname(fileURLToPath(moduleUrl));; at = dirname(at)) {
    if (['dist', 'test-dist'].includes(basename(at)) && basename(dirname(dirname(at))) === 'apps')
      return resolve(at, '../../..');
    if (dirname(at) === at) throw new Error(`Expected an application output path: ${moduleUrl}`);
  }
}

export const WINDOWS_RUN_ENTRY = 'windows-run';
export const backendEntryPath = (root, name) => join(root, 'apps/backend/dist', name + '.js');
export const externalGroupEntry = moduleUrl => ({ kind: 'external', bootstrap: backendEntryPath(appRoot(moduleUrl), WINDOWS_RUN_ENTRY) });
