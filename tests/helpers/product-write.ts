import { DatabaseSync } from 'node:sqlite';
import { controlDatabasePath, touch, type ChangeKey, type ControlStore } from '@alpacawork/db';

/** Execute a simulated product write inside `ControlStore.write` + `touch` so `controlTransaction` declares its `record_changes` range. */
export function productWrite<T = void>(
  store: ControlStore,
  keys: readonly ChangeKey[],
  mutate: (db: DatabaseSync) => T,
): T {
  return store.write(db => {
    const result = mutate(db);
    for (const key of keys) touch(db, key);
    return result;
  });
}

/** Execute a direct SQLite write outside `ControlStore` (simulating manual edits or outside-server writes). */
export function rawControlWrite(
  root: string,
  mutate: (db: DatabaseSync) => void,
  options: { foreignKeys?: boolean; trustedSchema?: boolean } = {},
): void {
  const db = new DatabaseSync(controlDatabasePath(root));
  try {
    db.exec('PRAGMA busy_timeout = 1000');
    db.exec(`PRAGMA foreign_keys = ${options.foreignKeys === false ? 'OFF' : 'ON'}`);
    if (options.trustedSchema === false) db.exec('PRAGMA trusted_schema = OFF');
    mutate(db);
  } finally {
    db.close();
  }
}
