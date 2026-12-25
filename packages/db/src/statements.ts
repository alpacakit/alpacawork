/** A connection shares ordinary executions; each caller owns its configuration and active cursors. */
import type { DatabaseSync, StatementSync } from 'node:sqlite';

const unfinished = new WeakMap<DatabaseSync, Set<object>>();
/** A cursor neither exhausted nor returned keeps its statement, and so the connection's read point, open. */
export const hasUnfinishedCursor = (db: DatabaseSync): boolean => (unfinished.get(db)?.size ?? 0) > 0;
function tracked(cursors: Set<object>, cursor: NodeJS.Iterator<unknown>): NodeJS.Iterator<unknown> {
  const next = cursor.next.bind(cursor), end = cursor.return!.bind(cursor);
  cursors.add(cursor);
  cursor.next = () => { const step = next(); if (step.done) cursors.delete(cursor); return step; };
  cursor.return = value => { cursors.delete(cursor); return end(value); };
  return cursor;
}

export function reuseStatements(db: DatabaseSync): void {
  const cursors = new Set<object>();
  unfinished.set(db, cursors);
  const prepare = db.prepare.bind(db), close = db.close.bind(db);
  const statements = new Map<string, StatementSync>();
  db.prepare = sql => {
    let shared = statements.get(sql);
    if (!shared) {
      shared = prepare(sql);
      if (statements.size >= 512) statements.delete(statements.keys().next().value!);
      statements.set(sql, shared);
    }
    let dedicated: StatementSync | undefined;
    const methods = new Map<PropertyKey, unknown>();
    const target = Object.create(Object.getPrototypeOf(shared)) as StatementSync;
    return new Proxy(target, {
      get(target, key, receiver) {
        // The write guard and test spies can wrap this caller's methods independently.
        if (Object.hasOwn(target, key)) return Reflect.get(target, key, receiver);
        const statement = dedicated ?? shared!;
        const value = Reflect.get(statement, key, statement);
        if (typeof value !== 'function') return value;
        if (!methods.has(key)) methods.set(key, (...args: unknown[]) => {
          // Isolate before configuring or opening a cursor, including from holders prepared earlier.
          if (key === 'iterate' || typeof key === 'string' && key.startsWith('set')) dedicated ??= prepare(sql);
          const own = dedicated ?? shared!;
          const result = Reflect.apply(Reflect.get(own, key, own), own, args);
          return key === 'iterate' ? tracked(cursors, result as NodeJS.Iterator<unknown>) : result;
        });
        return methods.get(key);
      },
    });
  };
  db.close = () => { statements.clear(); close(); };
}
