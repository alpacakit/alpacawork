import { expect, test } from 'vitest';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { readDrafts, useDraftStore } from '../src/features/forms/draft-store';
import { useViewStore } from '../src/state/view-store';
import { useConversation } from '../src/features/coordinator/coordinator';
import { setupCoordinator, transport, mountCoordinator, openTask, field, labels, first, second, key } from './migration-b-coordinator-fixture';

setupCoordinator();

test.each([false, true])('recipients: retained draft survives panel moves, remount and sends only its label (recovered=%s)', async recovered => {
  const { posts } = transport();
  const doc = { type: 'doc', content: [{ type: 'paragraph', content: [
    { type: 'taskLabel', attrs: { ...first, auto: true } }, { type: 'text', text: ' Keep my saved draft' },
  ] }] };
  const entries = { [key]: { status: 'editing' as const, values: { doc: JSON.stringify(doc), requestId: crypto.randomUUID(),
    ...(recovered ? { phase: 'composing', readerDraftTask: first.id } : {}) } } };
  sessionStorage.setItem('alpacawork-input-drafts-v11', JSON.stringify({ version: 6, entries }));
  useDraftStore.setState(readDrafts());
  expect(useDraftStore.getState().unavailable).toBe(false);
  openTask(first.id); const view = await mountCoordinator(true);
  await waitFor(() => expect(labels()).toEqual([first.id]));
  expect(document.querySelector('[data-reader-task-id]')?.textContent).toBe(useViewStore.getState().selected);
  expect(field().textContent).toContain('Keep my saved draft');
  if (recovered) expect(JSON.parse(sessionStorage.getItem('alpacawork-input-drafts-v11')!).entries[key].values.readerDraftTask).toBe(first.id);
  act(() => useConversation.getState().setOpen(false)); openTask(second.id);
  act(() => useConversation.getState().setOpen(true));
  await waitFor(() => expect(document.querySelector('[data-reader-task-id]')?.textContent).toBe(second.id));
  await waitFor(() => expect(labels()).toEqual([first.id]));
  expect(document.querySelector('[data-reader-task-id]')?.textContent).toBe(useViewStore.getState().selected);
  expect(field().textContent).toContain('Keep my saved draft');
  const saved = JSON.parse(sessionStorage.getItem('alpacawork-input-drafts-v11')!).entries;
  expect(Object.values(saved).filter((entry: any) => entry.values.doc.includes('Keep my saved draft'))).toHaveLength(1);
  // Recreate the component and reload precisely what persisted, rather than seeding a replacement document.
  view.unmount(); useDraftStore.setState(readDrafts()); expect(useDraftStore.getState().unavailable).toBe(false); await mountCoordinator(true);
  await waitFor(() => expect(labels()).toEqual([first.id]));
  expect(document.querySelector('[data-reader-task-id]')?.textContent).toBe(useViewStore.getState().selected);
  expect(field().textContent).toContain('Keep my saved draft');
  fireEvent.click(document.querySelector('[data-ask-send]')!);
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]!.text).toContain(first.id);
  expect(posts[0]).not.toHaveProperty('context');
});
