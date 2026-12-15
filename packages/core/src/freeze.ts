/**
 * Freezes a value and all own-property objects it holds, skipping objects that are already frozen.
 * Server and package code freezes objects exclusively through `deepFreeze`, so never pass an object
 * shallow-frozen with `Object.freeze` while holding unfrozen children.
 */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) deepFreeze(value[i]);
  } else {
    for (const key in value) {
      if (Object.hasOwn(value, key)) deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}
