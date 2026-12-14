import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { CoordinatorInput } from '../src/features/coordinator/CoordinatorInput';
import { useConversation } from '../src/features/coordinator/coordinator';
import { draftKey, useDraftStore } from '../src/features/forms/draft-store';
import { useOutbox } from '../src/features/coordinator/editor/outbox';
import { useReaderSend } from '../src/features/coordinator/reader-send';
import { useSitting } from '../src/features/reader/next-question';
import { useViewStore } from '../src/state/view-store';
import { queryClient } from '../src/data/query-client';
import { served, SERVED, setConversationState, snapshotJson } from './conversation-fixture';
import { dto, screenData, TestWorkspace, tree } from './fixtures';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
};

const gate = deferred();

vi.mock('../src/features/coordinator/editor/LabelEditor', async importOriginal => {
  await gate.promise;
  return await importOriginal<typeof import('../src/features/coordinator/editor/LabelEditor')>();
});

const root = '/fixture';
const cid = 'lazy-editor-conv';
const conv = () => served({ id: cid, nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] });

beforeAll(async () => {
  await startI18n();
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  sessionStorage.clear();
  queryClient.clear();
  useDraftStore.setState({ entries: {}, unavailable: false });
  useOutbox.setState({ live: new Set(), resend: null });
  useReaderSend.setState({ receipts: new Map() });
  useSitting.setState(useSitting.getInitialState());
  useViewStore.setState(useViewStore.getInitialState());
  setConversationState({ ...useConversation.getInitialState(), root, conversation: conv(), open: true, expanded: false, read: true });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(snapshotJson(
    url.includes('/skills') ? { status: 'ready', profile: 'claude', skills: [] } : conv(),
  ))));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('characters, Japanese IME composition, and toolbar triggers entered before LabelEditor loads survive the swap', async () => {
  const data = screenData(tree({ tasks: [dto({ id: 'T1', title: 'First task' })] }));
  render(<TestWorkspace data={data}><CoordinatorInput launch={{ next: { agent: 'claude', values: {} }, ready: true }} /></TestWorkspace>);

  const shell = document.querySelector<HTMLElement>('[data-one-input]')!;
  expect(shell).toBeTruthy();
  expect(shell.hasAttribute('data-editor-shell')).toBe(true);
  expect((shell as HTMLElement & { editor?: Editor }).editor).toBeUndefined();

  // Type an initial character before the deferred editor chunk resolves.
  fireEvent.focus(shell);
  shell.innerHTML = '<p>a</p>';
  fireEvent.input(shell);

  // Start Japanese IME composition and queue a toolbar trigger while the chunk arrives.
  fireEvent.compositionStart(shell);
  shell.innerHTML = '<p>aにほんご</p>';
  fireEvent.input(shell);
  fireEvent.click(screen.getByRole('button', { name: i18n.t('ui:input.tasks') }));

  // Resolve the editor module during active IME composition: swap must wait until compositionend.
  await act(async () => { gate.resolve(); await new Promise(r => setTimeout(r, 20)); });
  expect(document.querySelector('[data-one-input]')?.hasAttribute('data-editor-shell')).toBe(true);

  // Commit IME text: shell writes through the single canonical draft owner, swaps to LabelEditor, and runs the queued trigger.
  shell.innerHTML = '<p>a日本語</p>';
  fireEvent.compositionEnd(shell);

  await waitFor(() => {
    const field = document.querySelector<HTMLElement & { editor?: Editor }>('[data-one-input]');
    expect(field?.hasAttribute('data-editor-shell')).toBe(false);
    expect(field?.editor).toBeTruthy();
  });

  const field = document.querySelector<HTMLElement & { editor: Editor }>('[data-one-input]')!;
  expect(field.editor.getText()).toContain('a日本語');
  const saved = useDraftStore.getState().entries[draftKey(root, 'coordinator', cid)]?.values.doc ?? '';
  expect(saved).toContain('a日本語');
  expect((document.querySelector('[data-ask-send]') as HTMLButtonElement).disabled).toBe(false);
  await waitFor(() => expect(screen.getByRole('listbox').textContent).toContain('T1'));
});
