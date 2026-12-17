/** Installation-wide preference. Mutations are serialized by the release decision lock. */
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hasCode } from '@alpacawork/core';
import { z } from 'zod';
import { atomicJson } from './atomic-json.js';

export const UPDATE_SETTINGS_VERSION = 1 as const;
export function updateSettingsCapabilities() {
  return { read: [UPDATE_SETTINGS_VERSION], write: UPDATE_SETTINGS_VERSION, migrate: [] };
}

const settingsSchema = z.object({
  version: z.literal(UPDATE_SETTINGS_VERSION),
  policy: z.enum(['default-on', 'default-off', 'enabled', 'disabled']),
}).strict();
export type AutomaticUpdatePolicy = z.infer<typeof settingsSchema>['policy'];
export type InstallationMethod = 'setup' | 'deploy';
const settingsPath = (releases: string) => join(releases, '.updates', 'settings.json');

export function automaticUpdatesEnabled(policy: AutomaticUpdatePolicy): boolean {
  return policy === 'default-on' || policy === 'enabled';
}

export function policyAfterInstallation(current: AutomaticUpdatePolicy, method: InstallationMethod): AutomaticUpdatePolicy {
  return method === 'deploy' && current === 'default-on' ? 'default-off' : current;
}

export function policyAfterUserChoice(enabled: boolean): AutomaticUpdatePolicy {
  return enabled ? 'enabled' : 'disabled';
}

export function readUpdatePolicy(releases: string): AutomaticUpdatePolicy {
  try {
    return settingsSchema.parse(JSON.parse(readFileSync(settingsPath(releases), 'utf8'))).policy;
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return 'default-on';
    throw new Error('Automatic update settings could not be read', { cause: error });
  }
}

export function assertUpdatePolicyReadable(releases: string): void {
  readUpdatePolicy(releases);
}

export function changeUpdatePolicyLocked(releases: string, change: (policy: AutomaticUpdatePolicy) => AutomaticUpdatePolicy): void {
  const current = readUpdatePolicy(releases);
  const policy = change(current);
  if (policy === current) return;
  const file = settingsPath(releases);
  mkdirSync(dirname(file), { recursive: true });
  atomicJson(file, settingsSchema.parse({ version: UPDATE_SETTINGS_VERSION, policy }));
}
