/** What the change history leaves out: the one list of rules, and the test every read of the history puts to a file. */
import type { DatabaseSync } from 'node:sqlite';
import { CHANGE_EXCLUSIONS_LIMIT, type ChangeExclusions } from '@alpacawork/contract';
import { platform, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { isExcluded } from '../changes/exclusion-rules.js';

export function readExclusions(db: DatabaseSync): ChangeExclusions {
  const row = db.prepare('SELECT revision,rules FROM change_exclusions').get()!;
  return { revision: Number(row.revision), rules: String(row.rules) };
}

export function setExclusions(db: DatabaseSync, { rules, expectedRevision }: { rules: string; expectedRevision: number }): ChangeExclusions {
  const before = readExclusions(db);
  if (expectedRevision !== before.revision)
    throw new Problem(PROBLEM_CODE.conflict, 'These rules changed. Read them with change-history exclusions get.',
      { expectedRevision, revision: before.revision }, { reason: { kind: 'settings_changed' } });
  if (rules === before.rules) return before;
  db.prepare('UPDATE change_exclusions SET revision=?,rules=?').run(before.revision + 1, rules);
  return { revision: before.revision + 1, rules };
}

/** Adds a rule at the end, where it wins over those before it, unless it already holds. */
export function addExclusion(db: DatabaseSync, rule: string): ChangeExclusions {
  const { revision, rules } = readExclusions(db), lines = rules ? rules.split('\n') : [], held = lines.lastIndexOf(rule);
  if (held >= 0 && !lines.slice(held).some(line => line.startsWith('!'))) return { revision, rules };
  const next = [...lines, rule].join('\n');
  if (next.length > CHANGE_EXCLUSIONS_LIMIT)
    throw new Problem(PROBLEM_CODE.invalidInput, 'The rules are too long', { limit: CHANGE_EXCLUSIONS_LIMIT }, { reason: { kind: 'validation_error' } });
  return setExclusions(db, { rules: next, expectedRevision: revision });
}

/** Whether the rules in force leave a file out; null when there are none. */
export function excludedFiles(db: DatabaseSync): ((path: string) => boolean) | null {
  const { rules } = readExclusions(db), home = platform.user.home();
  return rules ? path => isExcluded(rules, home, path) : null;
}

/** A condition on a file `f` of a query, and what it is asked with. */
export type FileTest = { test: string; params: string[] };
const taught = new WeakSet<DatabaseSync>();
/** The files the rules leave in, for a query; null when there are no rules. */
export function shownFiles(db: DatabaseSync): FileTest | null {
  const { rules } = readExclusions(db);
  if (!rules) return null;
  if (!taught.has(db)) {
    db.function('change_excluded', { deterministic: true }, (path, given) => +isExcluded(String(given), platform.user.home(), String(path)));
    taught.add(db);
  }
  return { test: 'NOT change_excluded(f.path,?)', params: [rules] };
}
