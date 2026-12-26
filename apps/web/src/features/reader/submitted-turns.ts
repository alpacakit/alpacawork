import { useShallow } from 'zustand/react/shallow';
import { awaitsReaderResult, readerTurnEntries } from '@/features/coordinator/editor/outbox';
import { useDraftStore, type DraftEntry } from '@/features/forms/draft-store';
import { intentKeyParts, useWriteIntentStore, type WriteIntent } from '@/data/write-intent';
import { useWorkspaceInfo } from '@/data/queries';
import type { Task } from '@/data/types';
import { readerOutcome, readerTurn, sameTurn } from './submission';

/**
 * Whether what was submitted on this turn still waits for its result, from each transport's fixed records. Until then the
 * card's own controls wait and the reader passes its row over; a Task still listed after that waits for the person again.
 */
export function submittedReaderTurn(drafts: Record<string, DraftEntry>, writes: Record<string, WriteIntent>, root: string,
  current: ReturnType<typeof readerTurn>) {
  return awaitsReaderResult(drafts, root, current) || directSubmittedTurn(writes, root, current);
}
export function directSubmittedTurn(writes: Record<string, WriteIntent>, root: string, current: ReturnType<typeof readerTurn>,
  answer?: NonNullable<WriteIntent['reader']>['answer']) {
  return Object.entries(writes).some(([key, entry]) => {
    const binding = entry.reader;
    return intentKeyParts(key).root === root && binding && readerOutcome(entry.status === 'waiting' ? 'pending' : entry.status) === 'kept'
      && sameTurn(binding, current) && (answer === undefined || binding.answer === answer);
  });
}
/** Stable subscription identity: unrelated direct settings writes do not repaint the reader. */
const directSubmissionVersion = (writes: Record<string, WriteIntent>, root: string) => JSON.stringify(
  Object.entries(writes).filter(([key, entry]) => intentKeyParts(key).root === root && entry.reader)
    .map(([key, entry]) => [key, entry.operationId, entry.status, entry.reader]));

/** The one subscription to what submittedReaderTurn reads: both transports' records, redrawn only when they change. */
export function useSubmittedTurns() {
  const root = useWorkspaceInfo(info => info.root), entries = useDraftStore(useShallow(state => readerTurnEntries(state.entries, root)));
  useWriteIntentStore(state => directSubmissionVersion(state.entries, root));
  const writes = useWriteIntentStore.getState().entries;
  return { root, entries, submitted: (task: Task) => submittedReaderTurn(entries, writes, root, readerTurn(task)),
    /** Done pressed on the turn the Task stands in, and kept: on its way until the Task leaves that turn. */
    finishing: (task: Task) => directSubmittedTurn(writes, root, readerTurn(task), 'done') };
}
