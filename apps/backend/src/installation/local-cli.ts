/** Read the existing installation facts for the public local command. No second record or saved endpoint. */
import { hasCode, platform } from '@alpacawork/core';
import { installationPath } from '@alpacawork/core/installation-path';
import { appRoot } from '../app-paths.js';
import { loadJournal, stoppedContinuationTarget } from '../release/journal.js';
import { linkTarget } from '../release/layout.js';
import { InstallationStore } from './store.js';

export function localCli(env: Readonly<Record<string, string | undefined>> = process.env, intent: 'client' | 'deploy' = 'client'): { release: string; server?: string } {
  const record = new InstallationStore(installationPath(env)).read();
  let release = appRoot(import.meta.url);
  if (record?.releases) {
    try {
      const selected = linkTarget(record.releases, 'current');
      if (selected) release = platform.paths.normalize(selected);
    } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
  }
  if (intent==='deploy' && record && record.releases) {
    const continuation=stoppedContinuationTarget(loadJournal({releases:record.releases,workspace:record.workspace}));
    if (continuation) release=platform.paths.normalize(continuation);
  }
  return {
    release,
    ...record && record.service ? { server: `http://127.0.0.1:${record.service.port}` } : {},
  };
}
