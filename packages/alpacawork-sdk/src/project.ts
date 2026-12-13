import { AlpacaworkConnectionError } from './errors.ts';

/** A selected object field (`true` copies the value), a nested object, or an array of one element selection. */
export type Projection = true | { readonly [key: string]: Projection } | readonly [Projection];

function invalid(): never {
  throw new AlpacaworkConnectionError('invalid_answer', 'later', null,
    'The answer did not have the fields this call returns.');
}

function projectValue(table: Projection, value: unknown): unknown {
  if (table === true) return value;
  if (Array.isArray(table)) {
    if (!Array.isArray(value)) return invalid();
    return value.map(item => projectValue(table[0]!, item));
  }

  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return invalid();
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(table)) {
    if (!Object.hasOwn(source, key)) invalid();
    result[key] = projectValue(child, source[key]);
  }
  return result;
}

/** Keeps only the fields the generated type declares. */
export function project<T>(table: Projection, value: unknown): T {
  return projectValue(table, value) as T;
}
