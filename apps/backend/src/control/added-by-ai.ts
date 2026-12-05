import type { Caller } from './authorize.js';

/**
 * Whether an AI added a snippet or a check on its own judgment: the caller is not a person, and the write did not say
 * that the person's words asked for it (`source: 'instruction'`). Decided once, when the entry is added, and kept with it.
 */
export const addedByAi = (caller: Caller, source: 'instruction' | undefined) => caller.kind !== 'human' && source !== 'instruction';
