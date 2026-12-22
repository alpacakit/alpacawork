import { setConversationState, SERVED } from './conversation-fixture';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { CoordinatorCapsule } from '../src/features/coordinator/CoordinatorCapsule';
import { fittingLabels, previewContent } from '../src/features/coordinator/DraftPreview';
import * as labelFaceModule from '../src/features/coordinator/LabelFace';
import { emptyDocument, taskLabel, textDocument, type Document, type Inline } from '../src/features/coordinator/editor/document';
import { useConversation } from '../src/features/coordinator/coordinator';
import { focusCoordinator } from '../src/features/coordinator/editor/draft';
import { useReaderSend } from '../src/features/coordinator/reader-send';
import { useDialogStore } from '../src/state/dialog-store';
import { createWorkspaceStore, WorkspaceContext, type WorkspaceData } from '../src/data/workspace-store';
import type { ReactNode } from 'react';

const source = vi.hoisted(() => ({ value: undefined as any, listeners: new Set<() => void>() }));
vi.mock('../src/features/coordinator/editor/draft', async () => {
  const { useSyncExternalStore } = await import('react');
  const read = () => source.value;
  return {
    useInputDraftKey: () => 'capsule-test-key',
    useInputDraftSelector: (_key: string, select: (values: Record<string, string>, doc: () => Document) => unknown) => {
      const snap = useSyncExternalStore(listener => {
        source.listeners.add(listener); return () => { source.listeners.delete(listener); };
      }, read);
      return select(snap.entry.values, () => snap.doc);
    },
    currentInputDraftValues: () => source.value.entry.values,
    focusCoordinator: vi.fn(),
  };
});
const index = { byId: new Map() };
const noProjects: never[] = [];
vi.mock('../src/data/queries', () => ({ useWorkspaceWritable: () => true, useWriteDisabled: () => false, useEveryTaskIndex: () => index, taskIndex: () => index, useReferenceRow: (id: string) => ({ task: index.byId.get(id), error: null, pending: false }), useProjects: () => noProjects }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => ({
  'coordinatorCard.draft': 'Draft', 'coordinatorCard.send': 'Send', 'coordinatorCard.sendAnswer': 'Send answer',
  'coordinatorCard.checkingSetup': 'Checking…', 'coordinatorCard.ai.setUp': 'Set up AI',
  'coordinatorCard.attached': 'Attachments only', 'ui:input.placeholderFolded': 'Ask for anything here',
})[key] ?? key }) }));
// The preview reads task labels from the workspace shown; none of these tasks is in it, so labels keep their own titles.
const workspace = createWorkspaceStore({ tasks: [], info: { counts: { children: {} } } } as unknown as WorkspaceData);
const wrapper = ({ children }: { children: ReactNode }) => <WorkspaceContext value={workspace}>{children}</WorkspaceContext>;
const answer: Inline = { type: 'answerLabel', attrs: { task: 'T111', question: 'Q1', n: '1', name: 'Continue with it', answer: '1-Continue' } };
const doc = (...content: Inline[]): Document => ({ type: 'doc', content: [{ type: 'paragraph', content }] });
function draft(document: Document, attachments = '[]') {
  act(() => {
    source.value = { doc: document, entry: { values: { doc: JSON.stringify(document), attachments } } };
    source.listeners.forEach(listener => listener());
  });
}
beforeEach(() => { useReaderSend.setState({ sendDraft: null }); setConversationState({ conversation: { id: 'test', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] }, error: null, wanted: false, trying: false }); });
afterEach(() => { cleanup(); document.querySelector('meta[name="alpacawork-voice"]')?.remove(); });

test('the projection reads structured labels, keeps a choice visible and drops its duplicate task label and leaves the document intact', () => {
  const input = doc({ type: 'text', text: 'Words T999 1-pretend' }, answer, taskLabel({ id: 'T111', title: 'Task' }), taskLabel({ id: 'T112', title: 'Another task' }));
  const before = structuredClone(input), projected = previewContent(input);
  expect(projected.labels.map(label => label.type)).toEqual(['answerLabel', 'taskLabel']);
  expect(projected.labels[1]?.attrs).toMatchObject({ id: 'T112' });
  expect(projected.text).toBe('Words T999 1-pretend');
  expect(input).toEqual(before);
});

test('fitting reserves the count, keeps whole answer names and gives up task titles before labels', () => {
  expect(fittingLabels(220, [60, 100], 22, 2)).toBe(2);
  expect(fittingLabels(140, [60, 100], 22, 2)).toBe(1);
  expect(fittingLabels(40, [60, 100], 22, 2)).toBe(0);
  expect(fittingLabels(220, [60, 100, 80], 22, 2)).toBe(2);
});

for (const [name, document] of [
  ['task, choice and words', doc(taskLabel({ id: 'T111', title: 'Task' }), answer, { type: 'text', text: 'My words' })],
  ['multiple labels', doc(taskLabel({ id: 'T111', title: 'One' }), taskLabel({ id: 'T112', title: 'Two' }), answer)],
  ['only words', textDocument('Only my words')],
] as const) test(`${name}: preview opens the unchanged draft, with no edit tools inside it`, () => {
  draft(document);
  const before = JSON.stringify(document), view = render(<CoordinatorCapsule />, { wrapper });
  const button = view.container.querySelector<HTMLButtonElement>('[data-coordinator-write]')!;
  expect(button.querySelector('button,[tabindex]')).toBeNull();
  expect(button.querySelector('[data-icon=edit],[data-icon=close]')).toBeNull();
  expect(button.getAttribute('aria-label')).toMatch(/^Draft /);
  fireEvent.click(button);
  expect(focusCoordinator).toHaveBeenCalled();
  expect(JSON.stringify(document)).toBe(before);
});

test('empty and attachment-only drafts keep their respective guidance', () => {
  draft(emptyDocument());
  const view = render(<CoordinatorCapsule />, { wrapper });
  expect(view.getByRole('button').textContent).toBe('Ask for anything here');
  draft(emptyDocument(), JSON.stringify([{ name: 'note.txt', path: 'attachments/note.txt', absolutePath: '/note.txt', size: 1 }]));
  // Its own draft subscription updates the memoized line.
  expect(view.container.querySelector('[data-coordinator-write]')?.textContent).toBe('Attachments only');
});

test('the folded action shares content meaning and the sender gate, including when voice is unavailable', () => {
  const meta = document.createElement('meta'); meta.name = 'alpacawork-voice'; document.head.append(meta);
  const task = taskLabel({ id: 'T112', title: 'Another task' });
  draft(doc(task));
  const view = render(<CoordinatorCapsule />, { wrapper });
  expect(view.container.querySelector('[data-coordinator-speak]')).toBeNull();
  const send = vi.fn().mockReturnValue('retained');
  act(() => { useReaderSend.setState({ sendDraft: send }); });
  for (const content of [doc(task, answer), textDocument('Words'), doc(task, answer, { ...answer, attrs: { ...answer.attrs, n: '2' } })]) {
    draft(content); view.rerender(<CoordinatorCapsule />);
    expect(view.container.querySelector('[data-coordinator-speak]')).toBeNull();
    fireEvent.click(view.container.querySelector('[data-ask-send]')!);
  }
  expect(send).toHaveBeenCalledTimes(3);
  act(() => { useReaderSend.setState({ sendDraft: null }); });
  view.rerender(<CoordinatorCapsule />);
  // Without a sender a press sends nothing; the button dims only once that lasts (steady-control).
  fireEvent.click(view.container.querySelector('[data-ask-send]')!);
  expect(send).toHaveBeenCalledTimes(3);
  draft(doc(task)); view.rerender(<CoordinatorCapsule />);
  expect(view.container.querySelector('[data-coordinator-speak]')).toBeNull();
  expect(view.container.querySelector('[data-ask-send]')).toBeNull();
  meta.remove();
  draft(emptyDocument(), JSON.stringify([{ name: 'note.txt', path: 'attachments/note.txt', absolutePath: '/note.txt', size: 1 }]));
  view.rerender(<CoordinatorCapsule />);
  expect(view.container.querySelector('[data-ask-send]')).not.toBeNull();
});

for (const admission of ['rejected', 'retained', 'retired'] as const) test(`folded send ${admission}: only a refusal opens the existing input`, () => {
  draft(textDocument('Keep these words'));
  vi.mocked(focusCoordinator).mockClear();
  const send = vi.fn().mockReturnValue(admission); act(() => { useReaderSend.setState({ sendDraft: send }); });
  const view = render(<CoordinatorCapsule />, { wrapper });
  fireEvent.click(view.container.querySelector('[data-ask-send]')!);
  expect(send).toHaveBeenCalledOnce();
  expect(focusCoordinator).toHaveBeenCalledTimes(admission === 'rejected' ? 1 : 0);
  expect(source.value.doc).toEqual(textDocument('Keep these words'));
});

test('the folded answer keeps its draft while AI setup is checked, offered, and ready', () => {
  const conversation = useConversation.getState().conversation!;
  setConversationState({ conversation: null });
  draft(doc(answer));
  const view = render(<CoordinatorCapsule />, { wrapper });
  expect((view.getByRole('button', { name: 'Checking…' }) as HTMLButtonElement).disabled).toBe(true);
  expect(view.queryByRole('button', { name: 'Set up AI' })).toBeNull();
  try {
    act(() => setConversationState({ conversation: { ...conversation, nextLaunch: null } }));
    expect(view.getByText('Draft')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Set up AI' }));
    expect(useDialogStore.getState().dialog).toMatchObject({ kind: 'settings', tab: 'models', focus: 'coordinatorAi' });
  } finally {
    useDialogStore.setState({ dialog: null });
  }
  act(() => {
    setConversationState({ conversation });
    useReaderSend.setState({ sendDraft: vi.fn().mockReturnValue('retained') });
  });
  expect((view.getByRole('button', { name: 'Send answer' }) as HTMLButtonElement).disabled).toBe(false);
  expect(source.value.doc).toEqual(doc(answer));
  draft(textDocument('A regular message'));
  expect(view.getByRole('button', { name: 'Send' })).toBeTruthy();
});

test('draft preview avoids extra LabelFace commits when ResizeObserver measures fitting or overflowing labels', () => {
  const observers: ResizeObserverCallback[] = [];
  const origRO = globalThis.ResizeObserver;
  class FakeRO implements ResizeObserver {
    constructor(cb: ResizeObserverCallback) { observers.push(cb); }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver;
  let containerWidth = 300;
  const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    let width = 0;
    if (this.hasAttribute('data-capsule-draft')) width = containerWidth;
    else if (this.hasAttribute('data-preview-measure')) width = 80;
    else if (this.hasAttribute('data-label-title')) width = 30;
    else if (this.hasAttribute('data-preview-counter')) width = 20;
    return { width, height: 20, top: 0, left: 0, right: width, bottom: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
  const labelFace = vi.spyOn(labelFaceModule, 'LabelFace');
  try {
    draft(doc(taskLabel({ id: 'T111', title: 'One' }), taskLabel({ id: 'T112', title: 'Two' })));
    const view = render(<CoordinatorCapsule />, { wrapper });
    const initialCalls = labelFace.mock.calls.length;
    expect(initialCalls).toBeGreaterThan(0);

    // Firing ResizeObserver when all labels fit applies minWidth directly without redrawing LabelFace.
    act(() => { for (const cb of observers) cb([], {} as ResizeObserver); });
    expect(labelFace).toHaveBeenCalledTimes(initialCalls);
    expect(view.container.querySelector<HTMLElement>('[data-capsule-label="taskLabel"]')?.style.minWidth).toBe('50px');
    expect(view.container.querySelector('[data-capsule-more]')).toBeNull();

    // Narrowing to fit only 1 label updates the overflow counter while reusing memoized LabelFace elements.
    containerWidth = 90;
    act(() => { for (const cb of observers) cb([], {} as ResizeObserver); });
    expect(view.container.querySelector('[data-capsule-more]')?.textContent).toBe('+1');
    expect(labelFace).toHaveBeenCalledTimes(initialCalls);
  } finally {
    rectSpy.mockRestore();
    labelFace.mockRestore();
    globalThis.ResizeObserver = origRO;
  }
});
