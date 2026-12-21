import { writeFileSync, type WriteFileOptions } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { stringify, type CreateNodeOptions, type ToStringOptions } from 'yaml';
import type { AiStackPrefix } from '@alpacawork/contract';
import { ControlStore } from '@alpacawork/db';

type FixtureRoots = { tasks?: AiStackPrefix; coordinator?: AiStackPrefix };

/** Seed explicit persisted orders, including rows that may have become unavailable since they were saved. */
export function seedModelRoots(db: DatabaseSync, roots: FixtureRoots) {
  const insert = db.prepare(`INSERT INTO model_rule_versions
    (kind, coordinator, version, content, state, origin, reason, change_id, created_at)
    VALUES ('order', ?, 1 + coalesce((SELECT max(version) FROM model_rule_versions
      WHERE kind='order' AND project IS NULL AND coordinator=? AND work IS NULL), 0),
      ?, 'normal', 'user', 'Fixture AI order', 'fixture-model-rules', ?)`);
  for (const [coordinator, prefix] of [[0, roots.tasks], [1, roots.coordinator]] as const)
    if (prefix !== undefined) insert.run(coordinator, coordinator, JSON.stringify({ prefix }), new Date().toISOString());
}

export function writeFixtureModelRoots(root: string, roots: FixtureRoots) {
  const store = new ControlStore(root, { busyTimeoutMs: 1_000 }, false, true);
  try { store.write(db => seedModelRoots(db, roots)); } finally { store.close(); }
}

export function writeFixtureAgentConfig(path: string, settings: object, roots: FixtureRoots,
  yamlOptions?: ToStringOptions & CreateNodeOptions, options?: WriteFileOptions) {
  writeFileSync(path, stringify(settings, yamlOptions), options);
  writeFixtureModelRoots(dirname(path), roots);
}
