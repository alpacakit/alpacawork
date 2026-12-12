/**
 * Lists that are each latest first, as one list latest first: what waits for the person stands in one group whatever
 * it waits for, read from the newest down like a mailbox. Rows of the same time keep the order they were given in.
 */
export function latestFirst<R>(lists: readonly (readonly R[])[], at: (row: R) => number): R[] {
  return lists.flat().sort((a, b) => at(b) - at(a));
}
