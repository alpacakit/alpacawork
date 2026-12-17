import { z } from 'zod';

/** Maximum nesting depth of a JSON value; the top-level container is depth 1. */
export const JSON_VALUE_DEPTH = 64;

/** Any JSON value: string, finite number, boolean, null, array or plain object. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type JsonWalk =
  | { readonly kind: 'value'; readonly value: unknown; readonly depth: number }
  | { readonly kind: 'exit'; readonly object: object };

/**
 * Checks a JSON value without recursion and with a bound on nesting depth. A container deeper than `JSON_VALUE_DEPTH`
 * is a validation failure, not a stack overflow.
 */
function validateJsonValue(value: unknown, context: z.RefinementCtx): void {
  const stack: JsonWalk[] = [{ kind: 'value', value, depth: 1 }];
  const ancestors = new Set<object>();
  const fail = (message: string): void => {
    context.addIssue({ code: 'custom', message });
  };
  while (stack.length) {
    const item = stack.pop()!;
    if (item.kind === 'exit') { ancestors.delete(item.object); continue; }
    const current = item.value;
    if (current === null) continue;
    switch (typeof current) {
      case 'string':
      case 'boolean':
        continue;
      case 'number':
        if (Number.isFinite(current)) continue;
        fail('JSON numbers must be finite');
        return;
      case 'undefined':
        fail('JSON values cannot contain undefined');
        return;
      case 'bigint':
      case 'function':
      case 'symbol':
        fail('Expected a JSON value');
        return;
      case 'object':
        break;
    }
    const object = current as object;
    if (ancestors.has(object)) {
      fail('JSON values cannot contain circular references');
      return;
    }
    if (item.depth > JSON_VALUE_DEPTH) {
      fail(`JSON value is nested deeper than ${JSON_VALUE_DEPTH} levels`);
      return;
    }
    ancestors.add(object);
    stack.push({ kind: 'exit', object });
    if (Array.isArray(object)) {
      for (let index = object.length - 1; index >= 0; index--) {
        if (!Object.hasOwn(object, index)) {
          fail('JSON arrays cannot have missing elements');
          return;
        }
        stack.push({ kind: 'value', value: object[index], depth: item.depth + 1 });
      }
      continue;
    }
    const prototype = Object.getPrototypeOf(object) as object | null;
    if (prototype !== Object.prototype && prototype !== null || Object.getOwnPropertySymbols(object).length > 0) {
      fail('Expected a JSON value');
      return;
    }
    const keys = Object.keys(object);
    for (let index = keys.length - 1; index >= 0; index--) {
      const key = keys[index]!;
      stack.push({ kind: 'value', value: (object as Record<string, unknown>)[key], depth: item.depth + 1 });
    }
  }
}

const base = z.lazy(() => z.unknown()).superRefine(validateJsonValue);

/** The one definition of a JSON value for contract inputs and outputs. */
export const automationJson = base.describe('Any JSON value.') as unknown as z.ZodType<JsonValue>;
