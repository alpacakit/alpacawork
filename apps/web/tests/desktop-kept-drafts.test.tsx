import { afterEach, beforeEach, expect, test } from 'vitest';
import { draftKey, isOutgoing, outgoingSlot, readDrafts, useDraftStore, writeDrafts, type DraftEntry } from '../src/features/forms/draft-store';
import { claimInput } from '../src/features/coordinator/editor/input-ownership';
import { desktopWorkAtRisk } from '../src/features/update/update-state';
import { desktopBridge } from './desktop-shell-fixture';

const input = draftKey('/fixture', 'coordinator', 'conversation-1');
const sent = draftKey('/fixture', 'coordinator', outgoingSlot('request-1'));
const doc = (text: string) => JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }] });
const written = (text: string, requestId = 'request-2'): DraftEntry =>
  ({ status: 'editing', revision: 'r1', values: { doc: doc(text), requestId, phase: 'composing' } });
/** The app closed its window: the page's session went with it. */
const nextWindow = () => { sessionStorage.clear(); return readDrafts(); };

beforeEach(() => { sessionStorage.clear(); localStorage.clear(); useDraftStore.setState({ entries: {}, unavailable: false }); });
afterEach(() => { delete window.alpacaworkDesktop; sessionStorage.clear(); localStorage.clear(); });

test('the app gives the words being written to its next window, and a browser tab does not', () => {
  writeDrafts({ [input]: written('unfinished') });
  expect(nextWindow().entries).toEqual({});
  window.alpacaworkDesktop = desktopBridge();
  writeDrafts({ [input]: written('unfinished') });
  expect(desktopWorkAtRisk('switch')).toBe(false);
  expect(nextWindow().entries[input]?.values.doc).toBe(doc('unfinished'));
  writeDrafts({});
  expect(nextWindow().entries).toEqual({});
});

test('words already sent do not come back in the next window', () => {
  window.alpacaworkDesktop = desktopBridge();
  const entries = { [input]: written('sent words') };
  const portion = claimInput(entries, input);
  writeDrafts({ ...entries, [sent]: { status: 'editing', values: { ...written('sent words', 'request-1').values, from: input, fresh: 'request-2', stage: 'posted', inputPortion: portion } } });
  const next = nextWindow().entries;
  expect(Object.keys(next).some(isOutgoing)).toBe(false);
  expect(next[input]?.values.doc ?? '').not.toContain('sent words');
});

test('a kept copy that cannot be read leaves the input usable', () => {
  window.alpacaworkDesktop = desktopBridge();
  localStorage.setItem('alpacawork-input-drafts-kept', JSON.stringify({ version: 0, entries: {} }));
  expect(nextWindow()).toEqual({ entries: {}, unavailable: false });
});
