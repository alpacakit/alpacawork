import type { ReadRunRecord } from '@alpacawork/contract';
import { recordVersionOf, type RecordsReader } from './projection-contract.js';

export type ObservedRead = { method: keyof RecordsReader | 'runVersion'; args: unknown[]; value: unknown };

export const sameRead = (left: unknown, right: unknown) => Object.is(left, right) ||
  Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));

/**
 * Record the `RecordsReader` calls made during a derived read so callers (History, turn indexes) can verify
 * whether their inputs still match on a later publication without retaining closures or proxies.
 * Request bodies never change, so `requestBodies` is omitted from the dependency list.
 */
export function observeRecords(records: RecordsReader, previous: readonly ObservedRead[] = []) {
  const reads = [...previous];
  const seen = new Set(previous.map(read => JSON.stringify([read.method, read.args])));
  let released = false;
  const remember = (method: ObservedRead['method'], args: unknown[], value: unknown) => {
    const key = JSON.stringify([method, args]);
    if (!seen.has(key)) { reads.push({ method, args, value }); seen.add(key); }
  };
  const reader = new Proxy(records, { get(target, property) {
    const value = Reflect.get(target, property);
    if (typeof value !== 'function') return value;
    if (property === 'requestBodies') return (...args: unknown[]) => Reflect.apply(value, target, args);
    return (...args: unknown[]) => {
      const result = Reflect.apply(value, target, args);
      if (property === 'recordParts' || property === 'bundle') {
        const id = args[0] as string;
        // A version covers every partial selection of this Task, including two disjoint sets in the same operation.
        remember('recordVersion', [id], target.recordVersion(id));
        released ||= target.frozenVersion(id) !== undefined;
      } else if (property === 'run') {
        const id = args[0] as Parameters<RecordsReader['run']>[0];
        const stamp = recordVersionOf(result as ReadRunRecord | undefined);
        remember('runVersion', [id], stamp);
      } else remember(property as keyof RecordsReader, args, result);
      return result;
    };
  } });
  return { reader, reads, remember, get released() { return released; } };
}

export function readsUnchanged(records: RecordsReader, reads: readonly ObservedRead[]): boolean {
  return reads.every(read => {
    if (read.method === 'runVersion') return read.value === recordVersionOf(records.run(read.args[0] as Parameters<RecordsReader['run']>[0]));
    const method = records[read.method];
    return typeof method === 'function' && sameRead(read.value, Reflect.apply(method, records, read.args));
  });
}
