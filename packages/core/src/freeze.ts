/**
 * Freezes a data value and all own-property objects it holds, skipping objects that are already frozen.
 * Never pass a shallowly `Object.freeze`d object that still holds unfrozen children into `deepFreeze`;
 * use `Object.freeze` directly only at boundaries that intentionally expose live objects (such as an
 * `AbortSignal` or third-party module namespace) that are never passed back to `deepFreeze`.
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
