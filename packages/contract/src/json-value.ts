import { z } from 'zod';

/** Maximum nesting depth of a JSON value; the top-level container is depth 1. */
export const JSON_VALUE_DEPTH = 64;

/** Maximum nesting depth of a JSON value received inside an external input container. */
export const JSON_INPUT_DEPTH = JSON_VALUE_DEPTH * 2;

/** Any JSON value: string, finite number, boolean, null, array or plain object. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type JsonWalk =
  | { readonly kind: 'value'; readonly value: unknown; readonly depth: number }
  | { readonly kind: 'exit'; readonly object: object };

/**
 * Checks a JSON value without recursion. When `maxDepth` is given, containers deeper than it are a validation failure;
 * without it, only JSON representability is checked.
 */
function validateJsonValue(value: unknown, context: z.RefinementCtx, maxDepth: number | undefined): void {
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
    if (maxDepth !== undefined && item.depth > maxDepth) {
      fail(`JSON value is nested deeper than ${maxDepth} levels`);
      return;
    }
    if (Object.getOwnPropertySymbols(object).length > 0) {
      fail('Expected a JSON value');
      return;
    }
    ancestors.add(object);
    stack.push({ kind: 'exit', object });
    if (Array.isArray(object)) {
      for (const key of Object.keys(object)) {
        const index = Number(key);
        if (!Number.isInteger(index) || index < 0 || index >= object.length || String(index) !== key) {
          fail('JSON arrays cannot have extra properties');
          return;
        }
      }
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
    if (prototype !== Object.prototype && prototype !== null) {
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

function jsonSchema(maxDepth: number | undefined): z.ZodType<JsonValue> {
  const base = z.lazy(() => z.unknown()).superRefine((value, context) => validateJsonValue(value, context, maxDepth));
  return base.describe('Any JSON value.') as unknown as z.ZodType<JsonValue>;
}

/** A JSON value supplied by a user. Containers deeper than `JSON_VALUE_DEPTH` are rejected. */
export const jsonValue = jsonSchema(JSON_VALUE_DEPTH);

/** A JSON value in an external input container. Containers deeper than `JSON_INPUT_DEPTH` are rejected. */
export const jsonInput = jsonSchema(JSON_INPUT_DEPTH);

/** A JSON value inside a saved record or output. Only JSON representability is checked. */
export const jsonRecord = jsonSchema(undefined);
