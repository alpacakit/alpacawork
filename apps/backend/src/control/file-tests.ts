/** Conditions a query puts to the path of a file, decided by a function: a file can be asked about any number of rules or places at once. */
import type { DatabaseSync } from 'node:sqlite';

/** A condition on a file `f` of a query, and what it is asked with. */
export type FileTest = { test: string; params: string[] };
const taught = new WeakMap<DatabaseSync, Set<string>>();

/** The files for which `holds(path, given)`. `name` is the function's own in every query. */
export function fileTest(db: DatabaseSync, name: string, given: string, holds: (path: string, given: string) => boolean): FileTest {
  const names = taught.get(db) ?? new Set();
  if (!names.has(name)) {
    db.function(name, { deterministic: true }, (path, asked) => +holds(String(path), String(asked)));
    taught.set(db, names.add(name));
  }
  return { test: `${name}(f.path,?)`, params: [given] };
}
