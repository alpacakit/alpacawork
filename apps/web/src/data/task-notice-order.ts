import { z } from 'zod';

export const writeIntentStorage = 'alpacawork-write-intents-v5';
export const draftStorage = 'alpacawork-input-drafts-v11';
const stores = [writeIntentStorage, draftStorage] as const;
type StorageKey = typeof stores[number];

export type TaskOperation = { root: string; taskId: string; operationId: string };
export const taskNoticeSlot = ({ root, taskId }: TaskOperation) => JSON.stringify([root, taskId]);
export const directNoticeTarget = (root: string, taskId: string, operationId: string): TaskOperation =>
  ({ root, taskId, operationId: JSON.stringify([root, operationId]) });

export const taskNoticeHeadsSchema = z.record(z.string(), z.object({ operationId: z.string(), order: z.int().positive() }));
type Heads = z.infer<typeof taskNoticeHeadsSchema>;
const cache = new Map<StorageKey, { raw: string | null; heads: Heads }>();
const listeners = new Set<(operations: readonly TaskOperation[]) => void>();

function readHeads(key: StorageKey): Heads {
  const raw = sessionStorage.getItem(key), saved = cache.get(key);
  if (saved && saved.raw === raw) return saved.heads;
  const heads = taskNoticeHeadsSchema.parse((raw === null ? null : JSON.parse(raw))?.taskNoticeHeads ?? {});
  cache.set(key, { raw, heads });
  return heads;
}

function latest(direct: Heads, sends: Heads, slot: string) {
  const write = direct[slot], send = sends[slot];
  return !send || write && write.order > send.order ? write : send;
}

export function ownsTaskNotice(operation: TaskOperation): boolean {
  try {
    return latest(readHeads(writeIntentStorage), readHeads(draftStorage), taskNoticeSlot(operation))?.operationId === operation.operationId;
  } catch {
    return false;
  }
}

export function onTaskOperationAdmission(listener: (operations: readonly TaskOperation[]) => void) {
  listeners.add(listener);
}

/**
 * Each store keeps its last admission for a task, even after the operation itself is compacted or removed. The two
 * stores share an order for that slot. One storage write commits both the operation and its place in that order.
 */
export function saveOperationRecords(key: StorageKey, records: { version: number; entries: unknown }, admission: readonly TaskOperation[] = []): boolean {
  try {
    let heads = readHeads(key);
    if (admission.length) {
      const direct = readHeads(writeIntentStorage), sends = readHeads(draftStorage);
      const order = admission.reduce((max, operation) => Math.max(max, latest(direct, sends, taskNoticeSlot(operation))?.order ?? 0), 0) + 1;
      heads = { ...heads };
      for (const operation of admission) heads[taskNoticeSlot(operation)] = { operationId: operation.operationId, order };
    }
    const raw = JSON.stringify({ ...records, taskNoticeHeads: heads });
    sessionStorage.setItem(key, raw);
    cache.set(key, { raw, heads });
  } catch {
    return false;
  }
  if (admission.length) for (const listener of listeners) listener(admission);
  return true;
}
