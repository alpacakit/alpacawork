import { automationShapes } from './contract.generated.ts';
import { AlpacaworkError } from './errors.ts';

type Shape =
  | true
  | { readonly ref: string }
  | { readonly type: 'string' | 'number' | 'boolean' | 'null' }
  | { readonly type: 'array'; readonly items: Shape }
  | { readonly type: 'record'; readonly values: Shape }
  | { readonly type: 'object'; readonly required: readonly string[]; readonly properties: Readonly<Record<string, Shape>> }
  | { readonly type: 'union'; readonly options: readonly Shape[] }
  | { readonly type: 'enum'; readonly values: readonly unknown[] }
  | { readonly type: 'const'; readonly value: unknown }
  | { readonly type: 'never' };

const shapes = automationShapes as unknown as Record<string, Shape>;

function invalid(operation: string): never {
  throw new AlpacaworkError('temporary', operation,
    'The answer did not have the fields this call returns.', null, { reason: 'invalid_answer' });
}

function matches(shape: Shape, value: unknown): boolean {
  if (shape === true) return true;
  if ('ref' in shape) {
    const target = shapes[shape.ref];
    if (!target) throw new Error('Missing generated answer shape: ' + shape.ref);
    return matches(target, value);
  }
  switch (shape.type) {
    case 'never': return false;
    case 'null': return value === null;
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number';
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value) && value.every(item => matches(shape.items, item));
    case 'record': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
      return Object.values(value as Record<string, unknown>).every(entry => matches(shape.values, entry));
    }
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
      const record = value as Record<string, unknown>;
      if (shape.required.some(key => !Object.hasOwn(record, key))) return false;
      return Object.entries(shape.properties).every(([key, child]) => !Object.hasOwn(record, key) || matches(child, record[key]));
    }
    case 'union': return shape.options.some(option => matches(option, value));
    case 'enum': return shape.values.some(candidate => Object.is(candidate, value));
    case 'const': return Object.is(shape.value, value);
  }
}

/** Whether a successful answer has the required fields and nullability of its generated type. */
export function hasAnswerShape(shapeName: string, value: unknown): boolean {
  const shape = shapes[shapeName];
  if (!shape) throw new Error('Missing generated answer shape: ' + shapeName);
  return matches(shape, value);
}

function projectValue(shape: Shape, value: unknown, operation: string): unknown {
  if (shape === true) return value;
  if ('ref' in shape) {
    const target = shapes[shape.ref];
    if (!target) throw new Error('Missing generated answer shape: ' + shape.ref);
    return projectValue(target, value, operation);
  }
  switch (shape.type) {
    case 'never': return invalid(operation);
    case 'null': return value === null ? null : invalid(operation);
    case 'string': return typeof value === 'string' ? value : invalid(operation);
    case 'number': return typeof value === 'number' ? value : invalid(operation);
    case 'boolean': return typeof value === 'boolean' ? value : invalid(operation);
    case 'array':
      if (!Array.isArray(value)) return invalid(operation);
      return value.map(item => projectValue(shape.items, item, operation));
    case 'record': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid(operation);
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        result[key] = projectValue(shape.values, entry, operation);
      }
      return result;
    }
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid(operation);
      const source = value as Record<string, unknown>;
      const result: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(shape.properties)) {
        if (Object.hasOwn(source, key)) result[key] = projectValue(child, source[key], operation);
        else if (shape.required.includes(key)) invalid(operation);
      }
      return result;
    }
    case 'union': {
      const option = shape.options.find(candidate => matches(candidate, value));
      if (!option) return invalid(operation);
      return projectValue(option, value, operation);
    }
    case 'enum': return shape.values.some(candidate => Object.is(candidate, value)) ? value : invalid(operation);
    case 'const': return Object.is(shape.value, value) ? value : invalid(operation);
  }
}

/**
 * Keeps only the fields the generated type declares. The type's answer shape is the one selection table, so a field
 * that the contract allows to be omitted is also allowed to be absent here.
 */
export function project<T>(shapeName: string, value: unknown, operation: string): T {
  const shape = shapes[shapeName];
  if (!shape) throw new Error('Missing generated answer shape: ' + shapeName);
  return projectValue(shape, value, operation) as T;
}
