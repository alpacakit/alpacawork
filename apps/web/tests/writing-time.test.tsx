/** When a message says the person began to write it: what they put in first, or first after a pause. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useConnection } from '../src/data/connection';
import { queryClient } from '../src/data/query-client';
import { receiveFullIndex } from '../src/data/resources';
import { indexOf, tree } from './fixtures';
import { draftKey, useDraftStore } from '../src/features/forms/draft-store';
import { changeInputDraft, currentInputDraftValues, lockInputVoice, observeInputDraft } from '../src/features/coordinator/editor/draft';
import { emptyDocument, textDocument } from '../src/features/coordinator/editor/document';
import { wrote } from '../src/features/coordinator/editor/lifecycle';
import { cancelUnsent, freeze } from '../src/features/coordinator/editor/outbox';
import { receiveCoordinatorConversation } from '../src/features/coordinator/editor/coordinator-draft';

const root = '/writing-time', key = draftKey(root, 'coordinator', 'conversation');
const at = (clock: string) => `2026-01-01T${clock}.000Z`;
const write = (clock: string, words: string, voice = false) => {
  vi.setSystemTime(at(clock));
  changeInputDraft(key, () => words ? textDocument(words) : emptyDocument(), voice);
  return currentInputDraftValues(key).beganAt;
};
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); useDraftStore.setState({ unavailable: false, entries: {} }); });
afterEach(() => { lockInputVoice(key, false); vi.useRealTimers(); });

test('writing begins with the first words and goes on through short pauses; words left for 5 minutes do not date the next ones', () => {
  expect(write('09:00:00', 'The list')).toBe(at('09:00:00'));
  expect(write('09:04:59', 'The list jumped')).toBe(at('09:00:00'));
  expect(write('09:09:59', 'The list jumped again')).toBe(at('09:09:59'));
  write('09:10:10', '');
  expect(write('09:10:20', 'Another thing')).toBe(at('09:10:20'));
});

test('what the screen puts in does not date it, beside a file of theirs too', () => {
  const opens = (clock: string, id: string) => { vi.setSystemTime(at(clock)); observeInputDraft(key, { panel: { id, title: 'List' }, project: null }); };
  opens('09:00:00', 'T1');
  expect(currentInputDraftValues(key).beganAt).toBeUndefined();
  vi.setSystemTime(at('09:01:00'));
  const entry = useDraftStore.getState().entries[key]!;
  useDraftStore.setState({ entries: { [key]: { ...entry, values: wrote(entry.values, { ...entry.values, uploadOps: '[1]' }) } } });
  opens('09:03:00', 'T2'); opens('09:30:00', 'T3');
  expect(currentInputDraftValues(key)).toMatchObject({ beganAt: at('09:01:00'), wroteAt: at('09:01:00') });
});

test('words sent do not date the next message, and come back with their own time', () => {
  receiveFullIndex(queryClient, { ...indexOf(tree({ root })), restoreId: 'initial' }); useConnection.setState({ state: 'live', offline: false });
  write('09:00:00', 'It jumped');
  vi.setSystemTime(at('09:01:00'));
  const values = currentInputDraftValues(key), id = values.requestId!;
  expect(freeze(root, { conversationId: 'conversation', text: 'It jumped', attachments: [], beganAt: values.beganAt }, values, { from: key })).toBe(id);
  expect(write('09:01:10', 'And then')).toBe(at('09:01:10'));
  expect(cancelUnsent(root, id)).toBe('cancelled');
  expect(currentInputDraftValues(key).beganAt).toBe(at('09:00:00'));
  expect(write('09:01:30', 'It jumped twice')).toBe(at('09:00:00'));
});

test('words written while the conversation loads keep their time when they join its draft', () => {
  const loading = draftKey(root, 'coordinator', 'loading');
  write('08:00:00', 'Left earlier');
  vi.setSystemTime(at('09:00:00')); changeInputDraft(loading, () => textDocument('It jumped'));
  vi.setSystemTime(at('09:00:20')); receiveCoordinatorConversation(root, 'conversation');
  expect(currentInputDraftValues(key).beganAt).toBe(at('09:00:00'));
});

test('spoken words began when the recording did', () => {
  vi.setSystemTime(at('09:00:00')); lockInputVoice(key, true);
  expect(write('09:00:40', 'It jumped', true)).toBe(at('09:00:00'));
});
