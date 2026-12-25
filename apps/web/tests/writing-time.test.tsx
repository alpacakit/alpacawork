/** When a message says the person began to write it: what they put in first, or first after a pause. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { draftKey, useDraftStore } from '../src/features/forms/draft-store';
import { changeInputDraft, currentInputDraftValues, lockInputVoice, observeInputDraft } from '../src/features/coordinator/editor/draft';
import { emptyDocument, textDocument } from '../src/features/coordinator/editor/document';
import { submitted, timed } from '../src/features/coordinator/editor/lifecycle';

const key = draftKey('/writing-time', 'coordinator', 'conversation');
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

test('what the screen puts in does not begin it; the words sent do not date the next message', () => {
  vi.setSystemTime(at('09:00:00'));
  observeInputDraft(key, { panel: { id: 'T1', title: 'List' }, project: null });
  expect(currentInputDraftValues(key).beganAt).toBeUndefined();
  expect(write('09:03:00', 'It jumped')).toBe(at('09:03:00'));
  expect(submitted(currentInputDraftValues(key), 'next').beganAt).toBeUndefined();
});

test('spoken words began when the recording did', () => {
  vi.setSystemTime(at('09:00:00')); lockInputVoice(key, true);
  expect(write('09:00:40', 'It jumped', true)).toBe(at('09:00:00'));
});

test('a file put in begins it, and its upload ending changes nothing', () => {
  const seeded = { phase: 'prepared', doc: JSON.stringify(emptyDocument()) };
  const picked = timed(seeded, { ...seeded, uploadOps: '[1]' }, Date.parse(at('09:00:00')));
  expect(picked.beganAt).toBe(at('09:00:00'));
});
