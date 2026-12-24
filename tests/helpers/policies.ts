/** Seeds a policy straight into a synthetic workspace's control database, over whatever revision is there. */
import type { DatabaseSync } from 'node:sqlite';
import { ControlStore } from '@alpacawork/db';
import { now } from '@alpacawork/raw';
import { saveChangeReason } from '@alpacawork/backend/test-dist/control/change-history-record.js';
import { readPolicy, writePolicy } from '@alpacawork/backend/test-dist/control/policies.js';

/** Saves the policy of `project`, or the global one for null, and returns its change history entry. */
export function writePolicyText(db: DatabaseSync, project: string | null, text: string,
  { actor = { kind: 'human' }, at = now() }: { actor?: unknown; at?: string } = {}): number | null {
  return writePolicy(db, { project, text, expectedRevision: readPolicy(db, project).revision, actor, at,
    reasonId: () => saveChangeReason(db, { at: Date.parse(at), actor: 'human', kind: 'policy/set', reason: 'Seed the policy' }) });
}

export function seedPolicy(root: string, project: string | null, text: string): void {
  const store = new ControlStore(root);
  try { store.write(db => writePolicyText(db, project, text)); } finally { store.close(); }
}
