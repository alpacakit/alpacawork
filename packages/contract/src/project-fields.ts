import type { z } from 'zod';

/** Project already-typed values using the same field list that defines their wire schema. */
export function selectFields<K extends string>(shape: Record<K, z.ZodType>) {
  const keys = Object.keys(shape) as K[];
  return <T extends Partial<Record<K, unknown>>>(record: T): Pick<T, Extract<K, keyof T>> => {
    const selected = {} as Pick<T, Extract<K, keyof T>>;
    for (const key of keys as Extract<K, keyof T>[]) if (Object.hasOwn(record, key)) selected[key] = record[key];
    return selected;
  };
}
