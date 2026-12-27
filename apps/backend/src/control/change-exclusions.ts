/** What the change history leaves out: the one list of rules, and the test every read of the history puts to a file. */
import type { DatabaseSync } from 'node:sqlite';
import { CHANGE_EXCLUSIONS_LIMIT, type ChangeExclusions } from '@alpacawork/contract';
import { platform, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { isExcluded } from '../changes/exclusion-rules.js';
import { fileTest, type FileTest } from './file-tests.js';

export function readExclusions(db: DatabaseSync): ChangeExclusions {
  const row = db.prepare('SELECT revision,rules FROM change_exclusions').get()!;
  return { revision: Number(row.revision), rules: String(row.rules) };
}

type RulesChanged = (counts: { added: number; removed: number }) => void;

/** Repeating a rule after a negation can change its effect. Count occurrences, ignoring comments and blank lines. */
function ruleChanges(before: string, after: string) {
  const differences = new Map<string, number>();
  function count(text: string, step: number) {
    for (const line of text.split('\n')) {
      if (line.trim() && !line.startsWith('#')) differences.set(line, (differences.get(line) ?? 0) + step);
    }
  }
  count(before, -1);
  count(after, 1);
  let added = 0, removed = 0;
  for (const difference of differences.values()) {
    if (difference > 0) added += difference;
    else removed -= difference;
  }
  return { added, removed };
}

export function setExclusions(db: DatabaseSync, { rules, expectedRevision }: { rules: string; expectedRevision: number }, changed?: RulesChanged): ChangeExclusions {
  const before = readExclusions(db);
  if (expectedRevision !== before.revision)
    throw new Problem(PROBLEM_CODE.conflict, 'These rules changed. Read them with change-history exclusions get.',
      { expectedRevision, revision: before.revision }, { reason: { kind: 'settings_changed' } });
  if (rules === before.rules) return before;
  db.prepare('UPDATE change_exclusions SET revision=?,rules=?').run(before.revision + 1, rules);
  changed?.(ruleChanges(before.rules, rules));
  return { revision: before.revision + 1, rules };
}

/** Adds a rule at the end, where it wins over those before it, unless it already holds. */
export function addExclusion(db: DatabaseSync, rule: string, changed?: RulesChanged): ChangeExclusions {
  const { revision, rules } = readExclusions(db), lines = rules ? rules.split('\n') : [], held = lines.lastIndexOf(rule);
  if (held >= 0 && !lines.slice(held).some(line => line.startsWith('!'))) return { revision, rules };
  const next = [...lines, rule].join('\n');
  if (next.length > CHANGE_EXCLUSIONS_LIMIT)
    throw new Problem(PROBLEM_CODE.invalidInput, 'The rules are too long', { limit: CHANGE_EXCLUSIONS_LIMIT }, { reason: { kind: 'validation_error' } });
  return setExclusions(db, { rules: next, expectedRevision: revision }, changed);
}

/** Whether the rules in force leave a file out; null when there are none. */
export function excludedFiles(db: DatabaseSync): ((path: string) => boolean) | null {
  const { rules } = readExclusions(db), home = platform.user.home();
  return rules ? path => isExcluded(rules, home, path) : null;
}

/** The files the rules leave in, for a query; null when there are no rules. */
export function shownFiles(db: DatabaseSync): FileTest | null {
  const { rules } = readExclusions(db);
  return rules ? fileTest(db, 'change_shown', rules, (path, given) => !isExcluded(given, platform.user.home(), path)) : null;
}
