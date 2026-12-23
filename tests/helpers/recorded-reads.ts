/** Records what a rule reads of the records and aggregates it is handed. */

/** One read of the records or the aggregates: the method and its arguments. */
export type RecordedRead = { readonly from: string; readonly method: string; readonly args: readonly unknown[] };
/**
 * `target` with every method call recorded in `sink` under `from` ('records', 'aggregate'), the result unchanged. The
 * dependency test wraps the records it hands deriveTask and the view and History reads, then checks every Task read
 * against `affected`.
 */
export function recordReads<T extends object>(target: T, sink: RecordedRead[], from: string): T {
  return new Proxy(target, {
    get(object, property, receiver) {
      const value = Reflect.get(object, property, receiver);
      if (typeof value !== 'function') {
        if (typeof property === 'string') sink.push({ from, method: property, args: [] });
        return value;
      }
      return (...args: unknown[]) => {
        if (typeof property === 'string') sink.push({ from, method: property, args });
        return value.apply(object, args);
      };
    },
  });
}
