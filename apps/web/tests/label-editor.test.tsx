import { freeze, outgoingKey, cancelUnsent, canTakeBack, takeBack, reconcileOutbox, refuse } from '../src/features/coordinator/editor/outbox';
import { consumeInput } from '../src/features/coordinator/editor/input-ownership';
import { serialize, draftDocument, filterDocument, parseDocument } from '../src/features/coordinator/editor/document';
import { served, snapshotJson, SERVED } from './conversation-fixture';
import { setConversationState } from './conversation-fixture';
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { startI18n, i18n } from '@alpacawork/i18n';
import { PROJECT_TASK, TestWorkspace, screenData, tree, taskFixture, dto, viewsOf } from './fixtures';
import { Reader } from '../src/features/reader/Reader';
import { beginPlaceholders } from '../src/features/coordinator/editor/snippet-placeholders';
import { LabelEditor, typeTrigger } from '../src/features/coordinator/editor/LabelEditor';
import { TestCoordinatorCard } from './coordinator-card-fixture';
import { useViewStore } from '../src/state/view-store';
import { automationInDraft, automationLeftDraft, changeInputDraft, closeInputDraft, currentInputDraftDocument, currentInputDraftValues, inputSetAside, intendInDraft, observeInputDraft, replyInDraft, requestInDraft, returnSetAside, useOpenInputDraft } from '../src/features/coordinator/editor/draft';
import { useConversation } from '../src/features/coordinator/coordinator';
import { taskLabel, textDocument, replyTo, replyIn, inlines, emptyDocument, hasContent, automationIn, aboutAutomation, type Document } from '../src/features/coordinator/editor/document';
import { useDraftStore } from '../src/features/forms/draft-store';
import { useRef } from 'react';
import { useInputPlaceholder } from '../src/features/coordinator/editor/placeholder';
const onSend = vi.fn();
type TestDraftHandle = {
  readonly key: string;
  readonly doc: Document;
  readonly entry: { values: Record<string, string> };
  change: (transform: (current: Document) => Document) => void;
  observe: (screen: Parameters<typeof observeInputDraft>[1]) => void;
  close: (task: string) => void;
  intend: (task: Parameters<typeof intendInDraft>[1], intent: Parameters<typeof intendInDraft>[2], words: string) => boolean;
};
let input: TestDraftHandle;
const catalog = { status: 'ready' as const, profile: 'claude', skills: [] };
function Harness({ disabled = false }: { disabled?: boolean }) {
  const key = useOpenInputDraft();
  const placeholder = useInputPlaceholder(key);
  input = {
    get key() { return key; },
    get doc() { return currentInputDraftDocument(key); },
    get entry() { return { values: currentInputDraftValues(key) }; },
    change: transform => { changeInputDraft(key, transform); },
    observe: screen => observeInputDraft(key, screen),
    close: task => closeInputDraft(key, task),
    intend: (task, intent, words) => intendInDraft(key, task, intent, words),
  };
  const editorRef = useRef<Editor | null>(null);
  return <LabelEditor draftKey={key} catalog={catalog} onSend={onSend} disabled={disabled} attaching tall={false} placeholder={placeholder} onLong={() => {}} editorRef={editorRef} />;
}
const current = () => (screen.getByRole('textbox') as HTMLElement & { editor: Editor }).editor;
const hintText = () => document.querySelector('[data-draft-hint]')?.getAttribute('data-draft-hint')
  ?? document.querySelector('[data-placeholder]')?.getAttribute('data-placeholder');
beforeAll(() => startI18n());
beforeEach(async () => { onSend.mockClear(); await i18n.changeLanguage('en'); setConversationState({ conversation: { id: 'editor-tests', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] } }); });
afterEach(() => { cleanup(); setConversationState({ conversation: null, open: false }); });
const mount = () => render(<TestWorkspace><Harness /></TestWorkspace>);

test.each<[string, boolean]>([
  ['T1 ', true], ['t1。', true], ['Ｔ１ ', true], ['ｔ１\n', true], ['T1\n', true],
  ['T1😀', false], ['P100 ', false], ['T1（Task one） ', false],
  ['https://example.com/T1 ', false], ['`T1 ', false], ['> T1 ', false], ['T1A', false],
])('typed suffix %j keeps the full lexer decision', async (text, converts) => {
  mount();
  act(() => {
    current().commands.setContent(textDocument(text));
    current().commands.setTextSelection(current().state.doc.content.size - 1);
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
  expect(document.querySelector('[data-label-slot=taskLabel]') !== null).toBe(converts);
});

test('task badges are nonselectable atoms; Backspace removes a whole badge and makes the draft the person\'s', async () => {
  mount();
  act(() => current().commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [taskLabel({ id: 'T1', title: 'Task one' })] }] }));
  expect(current().state.schema.nodes.taskLabel!.spec.selectable).toBe(false);
  expect(current().state.doc.firstChild!.firstChild!.nodeSize).toBe(1);
  act(() => { current().commands.setTextSelection(2); current().commands.keyboardShortcut('Backspace'); });
  expect(screen.queryByText('T1')).toBeNull();
  await waitFor(() => expect(input.entry.values.phase).toBe('composing'));
});
test('no HTML is read as a label: what it says it is is not taken (a paste is looked up, lib/clipboard.ts)', () => {
  mount();
  act(() => current().commands.setContent(`<p><span data-editor-label="taskLabel" data-label-attrs='{"id":"T1","title":"Fake"}'>T1</span></p>`));
  expect(current().state.doc.firstChild!.firstChild!.type.name).toBe('text');
  act(() => current().commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [taskLabel({ id: 'T1', title: 'Original title' })] }] }));
  expect(current().getText()).toContain('T1（Original title）');
  expect(current().getHTML()).not.toContain('data-label-attrs');
});
test('close, remount and a draft-store reload preserve document JSON and request ID', () => {
  const view = mount();
  act(() => current().commands.setContent(textDocument('Retain after reload')));
  const key = input.key, saved = input.entry.values;
  view.unmount();
  expect(JSON.parse(sessionStorage.getItem('alpacawork-input-drafts-v11')!).entries[key].values.doc).toBe(saved.doc);
  useDraftStore.setState({ entries: JSON.parse(sessionStorage.getItem('alpacawork-input-drafts-v11')!).entries });
  mount();
  expect(current().getText()).toBe('Retain after reload');
  expect(input.entry.values.requestId).toBe(saved.requestId);
});
test('a typed closed ID becomes a label without a live row and reads its actual title', async () => {
  const closed = viewsOf(tree({ tasks: [dto({ id: 'T9001', title: 'Completed task', baseState: 'done' })] })).find(view => view.task.id === 'T9001')!;
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(closed)));
  onTestFinished(() => fetcher.mockRestore());
  mount();
  act(() => { current().commands.setContent(textDocument('T9001の')); current().commands.setTextSelection(current().state.doc.content.size - 1); });
  await waitFor(() => expect(document.querySelector('[data-label=task]')?.textContent).toContain('Completed task'));
  expect(document.querySelector('[data-label-id]')?.textContent).toBe('T9001');
});

test('undoing a typed task in the middle of a paragraph keeps the following words and stays literal', async () => {
  mount();
  // The input standing at the foot from the page's start does not take the focus by itself: the person goes into it.
  act(() => { current().commands.focus(); });
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox')));
  act(() => { current().commands.setContent(textDocument('T1の続きの文')); current().commands.setTextSelection(4); });
  await waitFor(() => expect(document.querySelector('[data-label=task]')).toBeTruthy());
  act(() => current().commands.keyboardShortcut('Backspace'));
  expect(current().getText()).toBe('T1の続きの文');
  await new Promise(resolve => setTimeout(resolve, 90));
  expect(document.querySelector('[data-label=task]')).toBeNull();
});

test('undo goes back no further than a request put in, nor than the writing given back after it', () => {
  onTestFinished(() => { inputSetAside.remove(); });
  mount();
  const write = (words: string) => act(() => { current().chain().focus('end').insertContent(words).run(); });
  const undo = () => act(() => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'z', ctrlKey: true }); });
  write('My own words');
  act(() => { requestInDraft('A whole request', 'policy'); });
  undo();
  expect(current().getText()).toBe('A whole request');
  write(' and more');
  undo(); undo();
  expect(current().getText()).toBe('A whole request');
  // Sent and taken back, it is put in once more.
  const { requestId } = input.entry.values;
  vi.useFakeTimers({ toFake: ['Date'] });
  onTestFinished(() => { vi.useRealTimers(); });
  act(() => { freeze('/fixture', { conversationId: 'editor-tests', text: 'A whole request', attachments: [] }, input.entry.values, { from: input.key }); });
  // Taken back a moment later, so that the two are not one step of the history.
  vi.setSystemTime(Date.now() + 1000);
  act(() => { expect(cancelUnsent('/fixture', requestId!)).toBe('cancelled'); });
  undo();
  expect(current().getText()).toBe('A whole request');
  act(() => { current().chain().focus().selectAll().deleteSelection().run(); });
  act(() => returnSetAside(input.key));
  undo();
  expect(current().getText()).toBe('My own words');
  expect(inputSetAside.get()).toBeNull();
});

test('choices made during conversation loading transfer to the real draft with their request identity', () => {
  setConversationState({ conversation: null }); mount();
  act(() => input.change(() => ({ type: 'doc', content: [{ type: 'paragraph', content: [taskLabel({ id: 'T1', title: 'Task one' }), { type: 'answerLabel', attrs: { question: 'Q1', task: 'T1', n: '1', name: 'Choice', answer: '1-Choice' } }] }] })));
  const requestId = input.entry.values.requestId;
  act(() => setConversationState({ conversation: { id: 'loaded-conversation', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] } }));
  expect(current().getText()).toContain('1-Choice'); expect(input.entry.values.requestId).toBe(requestId);
  expect(Object.keys(useDraftStore.getState().entries).some(key => JSON.parse(key)[2] === 'loading')).toBe(false);
});

test('a seed into the loading draft does not reach a draft the person already wrote', () => {
  mount();
  act(() => input.change(() => textDocument('Retained words')));
  act(() => setConversationState({ conversation: null }));
  act(() => input.observe({ panel: { id: 'T1', title: 'Task one' }, project: null }));
  act(() => setConversationState({ conversation: { id: 'editor-tests', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] } }));
  expect(current().getText()).toBe('Retained words'); expect(input.entry.values.phase).toBe('composing');
});
test('a selection made immediately after mount is not reset by a deferred autofocus timer', () => {
  vi.useFakeTimers();
  try {
    mount();
    act(() => { current().commands.setContent(textDocument('aXXz')); current().commands.setTextSelection({ from: 2, to: 4 }); });
    act(() => vi.advanceTimersByTime(50));
    expect(current().state.selection.from).toBe(2);
    expect(current().state.selection.to).toBe(4);
    act(() => current().commands.insertContent('voice text'));
    expect(current().getText()).toBe('avoice textz');
  } finally { vi.useRealTimers(); }
});


test.each([{}, { ctrlKey: true }])('Enter sends once without adding a line: %j', modifiers => {
  mount(); const field = screen.getByRole('textbox');
  act(() => current().commands.setContent(textDocument('Text to send')));
  fireEvent.keyDown(field, { key: 'Enter', ...modifiers });
  expect(onSend).toHaveBeenCalledOnce();
  expect(current().getText()).toBe('Text to send');
  expect(current().state.doc.childCount).toBe(1);
});
test('Shift+Enter inserts a line break without sending', () => {
  mount();
  act(() => { current().commands.setContent(textDocument('az')); current().commands.setTextSelection(2); });
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', shiftKey: true });
  expect(onSend).not.toHaveBeenCalled();
  expect(current().getJSON().content?.[0]?.content?.map(node => node.type)).toEqual(['text', 'hardBreak', 'text']);
});
test('disabled Enter neither sends nor changes the draft', () => {
  render(<TestWorkspace><Harness disabled /></TestWorkspace>);
  const before = current().getJSON();
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  expect(onSend).not.toHaveBeenCalled(); expect(current().getJSON()).toEqual(before);
});
test.each(['chrome', 'safari'])('%s IME confirming Enter never sends; a later Enter does', async browser => {
  mount(); const field = screen.getByRole('textbox');
  fireEvent.compositionStart(field);
  fireEvent.keyDown(field, { key: 'Enter', keyCode: 229, isComposing: true });
  fireEvent.compositionEnd(field);
  // Safari can finish composition before delivering its confirming keydown.
  if (browser === 'safari') await new Promise(resolve => setTimeout(resolve, 65));
  fireEvent.keyDown(field, { key: 'Enter', keyCode: browser === 'safari' ? 229 : 13, isComposing: false });
  expect(onSend).not.toHaveBeenCalled();
  await new Promise(resolve => setTimeout(resolve, 65));
  fireEvent.keyDown(field, { key: 'Enter' }); expect(onSend).toHaveBeenCalledOnce();
});
test('coarse devices keep Enter as a paragraph and retain explicit send shortcuts', () => {
  const original = window.matchMedia;
  const media = vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ ...original(query), matches: query === '(pointer: coarse)' }));
  try {
    mount(); act(() => current().commands.setContent(textDocument('Onscreen keyboard')));
    const field = screen.getByRole('textbox');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled(); expect(current().state.doc.childCount).toBe(2);
    fireEvent.keyDown(field, { key: 'Enter', metaKey: true }); expect(onSend).toHaveBeenCalledOnce();
  } finally { media.mockRestore(); }
});
test.each(['#T1', '/alpacawork'])('Enter selects %s without sending or adding a line', async trigger => {
  const skills = [{ name: 'alpacawork', description: 'Management', invocation: '/' }];
  catalog.skills = skills as typeof catalog.skills;
  try {
    mount(); act(() => { current().commands.focus(); current().commands.insertContent(trigger); });
    await screen.findByRole('listbox');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(current().state.doc.childCount).toBe(1);
    await waitFor(() => expect(document.querySelector(trigger[0] === '#' ? '[data-label=task]' : '[data-label=skill]')).toBeTruthy());
  } finally { catalog.skills = []; }
});
test('the / list keeps the skill chosen with the arrows while more is typed', async () => {
  catalog.skills = [
    { name: 'alpha', description: 'First', invocation: '/' },
    { name: 'alpine', description: 'Second', invocation: '/' },
  ] as typeof catalog.skills;
  try {
    mount(); act(() => { current().commands.focus(); current().commands.insertContent('/a'); });
    await screen.findByRole('listbox');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowDown' });
    await waitFor(() => expect(screen.getByRole('option', { selected: true }).textContent).toContain('alpine'));
    act(() => { current().commands.insertContent('l'); });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    expect(screen.getByRole('option', { selected: true }).textContent).toContain('alpine');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(document.querySelector('[data-label=skill]')?.textContent).toContain('alpine'));
  } finally { catalog.skills = []; }
});
test('the / list matches skill names, not their descriptions', async () => {
  catalog.skills = [
    { name: 'alpacamemo', description: 'Use this skill whenever a request depends on earlier work', invocation: '/' },
    { name: 'what-just-happened', description: 'Fetch the screen', invocation: '/' },
  ] as typeof catalog.skills;
  try {
    mount(); act(() => { current().commands.focus(); current().commands.insertContent('/Wha'); });
    await screen.findByRole('listbox');
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([expect.stringContaining('what-just-happened')]);
  } finally { catalog.skills = []; }
});
test('Enter with no matching candidates is consumed without sending', async () => {
  mount(); act(() => { current().commands.focus(); current().commands.insertContent('#zzzznomatch'); });
  await screen.findByRole('listbox');
  expect(fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })).toBe(false);
  expect(onSend).not.toHaveBeenCalled(); expect(current().getText()).toBe('#zzzznomatch');
});

test.each(['#T', '/al'])('a press outside the %s list closes it and leaves the words as written', async trigger => {
  mount(); act(() => { current().commands.focus(); current().commands.insertContent(`Words ${trigger}`); });
  await screen.findByRole('listbox');
  // A press inside the list or the words keeps it.
  fireEvent.pointerDown(screen.getByRole('textbox'));
  expect(screen.queryByRole('listbox')).not.toBeNull();
  // Nor does a press that opens a Task in the panel: the list follows the panel.
  const row = document.body.appendChild(Object.assign(document.createElement('button'), { textContent: 'T2' }));
  row.dataset.read = 'T2';
  fireEvent.pointerDown(row);
  expect(screen.queryByRole('listbox')).not.toBeNull();
  row.remove();
  fireEvent.pointerDown(document.body);
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  expect(current().getText()).toBe(`Words ${trigger}`);
  // Closed, it does not come back by itself on the next change elsewhere in the draft.
  act(() => { current().commands.focus('start'); current().commands.insertContent('More '); });
  expect(screen.queryByRole('listbox')).toBeNull();
});

test('the project Task the screen is narrowed to seeds a task badge, removable like any, and no project badge', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(snapshotJson(url.startsWith('/api/coordinator/skills')
    ? { status: 'unavailable', profile: 'claude', skills: [], reason: 'test' }
    : { id: 'editor-tests', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] }))));
  onTestFinished(() => { vi.unstubAllGlobals(); useViewStore.setState(useViewStore.getInitialState()); });
  useViewStore.setState({ project: PROJECT_TASK, selected: null, navigationReady: true });
  setConversationState({ open: true, read: true, error: null });
  render(<TestWorkspace><TestCoordinatorCard /></TestWorkspace>);
  const badge = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-label=task]');
    expect(found).not.toBeNull();
    return found!;
  });
  // A project's label says the project, not a task: its square and its name, no ID and no state.
  expect(badge.hasAttribute('data-label-project')).toBe(true);
  expect(badge.textContent).toBe('default');
  expect(badge.querySelector('[data-project-tile]')).not.toBeNull();
  expect(badge.querySelector(`[aria-label="Remove ${PROJECT_TASK}"]`)).not.toBeNull();
  expect(document.querySelector('[data-label=project]')).toBeNull();
});

test('a task-only draft shows its recipient after the label without writing to the draft', async () => {
  const view = mount();
  const doc: Document = { type: 'doc', content: [{ type: 'paragraph', content: [taskLabel({ id: 'T1', title: 'Task one' })] }] };
  act(() => current().commands.setContent(doc));
  const saved = input.entry.values, key = input.key;
  await waitFor(() => expect(document.querySelector('[data-one-input] [data-draft-hint]')?.getAttribute('data-draft-hint')).toBe('Instructions or questions about T1'));
  const slot = document.querySelector('[data-label-slot=taskLabel]')!;
  expect(slot.getAttribute('data-draft-hint')).toBe('Instructions or questions about T1');
  expect(slot.childNodes).toHaveLength(0);
  expect(current().getJSON()).toEqual(doc);
  expect(current().getText()).not.toContain('Instructions or questions about');
  act(() => current().commands.insertContent(' My words'));
  expect(document.querySelector('[data-draft-hint], [data-placeholder]')).toBeNull();
  expect(current().getText()).toContain('My words');
  // Repeated renders and a language change only change the decoration, never retained words or request identity.
  const written = input.entry.values.doc;
  await act(() => i18n.changeLanguage('ja'));
  view.rerender(<TestWorkspace><Harness /></TestWorkspace>);
  expect(input.entry.values.doc).toBe(written);
  expect(input.entry.values.requestId).toBe(saved.requestId);
  expect(input.key).toBe(key);
});

test('whitespace and breaks keep the hint, while a skill or answer hides it', async () => {
  mount();
  const blank: Document = { type: 'doc', content: [{ type: 'paragraph', content: [
    { type: 'text', text: ' \t' }, { type: 'hardBreak' },
  ] }, { type: 'paragraph' }] };
  act(() => current().commands.setContent(blank));
  expect(hasContent(blank)).toBe(false);
  await waitFor(() => expect(hintText()).toBeTruthy());
  const contents: Document[] = [
    { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'skillLabel', attrs: { name: 'alpacawork', invocation: '/' } }] }] },
    { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'answerLabel', attrs: { task: 'T1', question: 'Q1', n: '1', name: 'Yes', answer: 'Yes' } }] }] },
  ];
  for (const content of contents) {
    act(() => current().commands.setContent(content));
    expect(hasContent(content)).toBe(true);
    await waitFor(() => expect(hintText()).toBeUndefined());
  }
});

test('the recipient hint follows the first distinct draft label and its language, rather than the viewed task', async () => {
  mount();
  act(() => useViewStore.setState({ selected: 'T9', reader: { ...useViewStore.getState().reader, open: true } }));
  const one = taskLabel({ id: 'T1', title: 'Task one' });
  const other = taskLabel({ id: 'T2', title: 'Task two' });
  const doc: Document = { type: 'doc', content: [{ type: 'paragraph', content: [one, one] }, { type: 'paragraph', content: [other] }] };
  act(() => current().commands.setContent(doc));
  await waitFor(() => expect(hintText()).toBe('Instructions or questions about T1 and others'));
  const saved = input.entry.values.doc;
  await act(() => i18n.changeLanguage('ja'));
  await waitFor(() => expect(hintText()).toBe('T1 ほか 関連の指示・質問'));
  expect(input.entry.values.doc).toBe(saved);
  expect(current().getJSON()).toEqual(doc);
  act(() => current().commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [other] }] }));
  await waitFor(() => expect(hintText()).toBe('T2 関連の指示・質問'));
  act(() => current().commands.clearContent());
  await waitFor(() => expect(hintText()).toBe('作業の依頼も設定の変更も、すべてここで'));
});


test('the hint says what sending does for a finished Task, an unfinished one, a project and several', async () => {
  render(<TestWorkspace data={screenData(tree({ tasks: [dto({ id: 'T3', state: 'doing' }), dto({ id: 'T5', state: 'done' })] }))}><Harness /></TestWorkspace>);
  for (const [ids, hint] of [
    [['T5'], i18n.t('ui:input.placeholderContinue')],
    [['T3'], i18n.t('ui:input.placeholderTask', { id: 'T3' })],
    [[PROJECT_TASK], i18n.t('ui:input.placeholderProject')],
    [['T5', 'T3'], i18n.t('ui:input.placeholderTasks', { id: 'T5' })],
  ] as const) {
    act(() => current().commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: ids.map(id => taskLabel({ id, title: id })) }] }));
    await waitFor(() => expect(hintText()).toBe(hint));
  }
});

test('loading draft merge keeps one reply reference and one automation badge, and the retained ones win', async () => {
  const retained = { id: 'retained-reply', answeredAt: '2026-10-22T11:00:00Z' };
  const incoming = { id: 'incoming-reply', answeredAt: '2026-10-22T11:01:00Z' };
  mount();
  act(() => input.change(() => aboutAutomation(replyTo(textDocument('Retained words'), retained), { id: 'A1', name: 'Retained' })));
  act(() => setConversationState({ conversation: null }));
  // QueryCache delivers removals through its scheduled subscription; edit only once the loading draft is actually shown.
  await waitFor(() => expect(JSON.parse(input.key)[2]).toBe('loading'));
  act(() => input.change(() => aboutAutomation(replyTo(textDocument('Loading words'), incoming), { id: 'A2', name: 'Loading' })));
  act(() => setConversationState({ conversation: { id: 'editor-tests', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] } }));
  expect(replyIn(input.doc)).toEqual(retained);
  expect(inlines(input.doc).filter(node => node.type === 'replyLabel')).toHaveLength(1);
  expect(inlines(input.doc).filter(node => node.type === 'automationLabel').map(node => node.type === 'automationLabel' && node.attrs.id)).toEqual(['A1']);
  expect(current().getText()).toContain('Retained words'); expect(current().getText()).toContain('Loading words');
});

test('the reply icon takes the draft\'s Task labels off for good: the Task in view does not seed them back, and a remount keeps it', async () => {
  const reply = { id: 'reply-press', answeredAt: '2026-10-22T11:00:00Z' };
  mount();
  act(() => input.observe({ panel: { id: 'T315', title: 'In view' }, project: null }));
  await waitFor(() => expect(document.querySelector('[data-label=task]')).toBeTruthy());
  act(() => replyInDraft(reply));
  await waitFor(() => expect(document.querySelector('[data-label=reply]')).toBeTruthy());
  expect(inlines(input.doc).map(node => node.type)).toEqual(['replyLabel']);
  expect(document.querySelector('[data-label=task]')).toBeNull();
  act(() => { input.observe({ panel: { id: 'T315', title: 'In view' }, project: null }); input.observe({ panel: { id: 'T400', title: 'Opened next' }, project: null }); });
  expect(inlines(input.doc).map(node => node.type)).toEqual(['replyLabel']);
  act(() => input.change(doc => ({ ...doc, content: [...doc.content, { type: 'paragraph', content: [taskLabel({ id: 'T7', title: 'Put in' }), { type: 'text', text: ' about T8' }] }] })));
  act(() => replyInDraft(reply));
  expect(inlines(input.doc).map(node => node.type === 'text' ? node.text : node.type)).toEqual(['replyLabel', ' about T8']);
  const saved = input.entry.values.doc;
  cleanup(); mount();
  expect(input.entry.values.doc).toBe(saved);
  await waitFor(() => expect(document.querySelector('[data-label=reply]')).toBeTruthy());
  expect(document.querySelector('[data-label=task]')).toBeNull();
});

test('a reply-only label keeps the hint after it and Backspace removes it as an ordinary atom', async () => {
  mount();
  act(() => input.change(() => replyTo(emptyDocument(), { id: 'reply-only', answeredAt: '2026-10-22T11:00:00Z' })));
  await waitFor(() => expect(document.querySelector('[data-label-slot=replyLabel][data-draft-hint]')).toBeTruthy());
  await waitFor(() => expect(document.querySelector('[data-label-layer] [data-label=reply]')).toBeTruthy());
  act(() => { current().commands.setTextSelection(2); current().commands.keyboardShortcut('Backspace'); });
  expect(replyIn(input.doc)).toBeUndefined(); expect(document.querySelector('[data-label=reply]')).toBeNull();
});

test.each(['「', '```'])('typed IDs inside %s begun in an earlier paragraph stay words', async marker => {
  mount();
  act(() => { current().commands.setContent(textDocument(marker + '\nT1 ')); current().commands.setTextSelection(current().state.doc.content.size - 1); });
  await new Promise(resolve => setTimeout(resolve, 120));
  expect(current().state.doc.childCount).toBe(2);
  expect(document.querySelector('[data-label=task]')).toBeNull();
});

test('a typed target in a later paragraph converts and Backspace restores its spelling once', async () => {
  mount();
  act(() => { current().commands.setContent(textDocument('Earlier paragraph\nT1 ')); current().commands.setTextSelection(current().state.doc.content.size - 1); });
  await waitFor(() => expect(document.querySelector('[data-label=task]')).toBeTruthy());
  act(() => current().commands.keyboardShortcut('Backspace'));
  expect(current().getText()).toBe('Earlier paragraph\n\nT1 ');
  await new Promise(resolve => setTimeout(resolve, 120));
  expect(document.querySelector('[data-label=task]')).toBeNull();
});


test('# list marks the viewed task first, filters it, follows another panel and resets keyboard selection', async () => {
  const tasks = [
    taskFixture({ id: 'T11', title: 'September monthly close', log: [] }),
    taskFixture({ id: 'T113', title: 'Another task', log: [] }),
    ...Array.from({ length: 14 }, (_, n) => taskFixture({ id: `T${200 + n}`, title: `List extension item ${n + 1}`,
      log: [{ id: `L${n}`, kind: 'created', at: `2026-10-01T00:${String(n).padStart(2, '0')}:00Z`, title: null,
        description: null, fromState: null, toState: null, actor: { kind: 'human' }, userRequested: false }] })),
  ];
  useViewStore.getState().openTask('T11', { reader: true });
  render(<TestWorkspace data={screenData(tree({ tasks }))}><Reader mode="embedded" /><Harness /></TestWorkspace>);
  const enter = (text: string) => act(() => { current().commands.setContent(textDocument(text)); current().commands.focus('end'); });
  const options = () => screen.getAllByRole('option');
  const ids = () => options().map(row => row.children[1]!.textContent);
  const viewing = () => options().filter(row => row.querySelector('[data-viewing]'));
  enter('#');
  await waitFor(() => expect(options()).toHaveLength(12));
  expect(options()[0]!.textContent).toContain('T11'); expect(options()[0]!.getAttribute('aria-selected')).toBe('true');
  expect(options()[0]!.querySelector('[data-viewing]')!.textContent).toBe('Viewing'); expect(viewing()).toHaveLength(1);
  expect(options().filter(row => row.textContent!.includes('September monthly close'))).toHaveLength(1);
  expect(document.querySelector('[data-reader-task-id]')!.textContent).toBe('T11');
  const shownFirst = ids();
  enter('#List');
  await waitFor(() => expect(options()[0]!.textContent).toContain('List extension item 14'));
  expect(viewing()).toHaveLength(0);
  enter('#September');
  await waitFor(() => expect(options()[0]!.textContent).toContain('T11')); expect(viewing()).toHaveLength(1);
  enter('#'); await waitFor(() => expect(options()).toHaveLength(12));
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowDown' }); fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowDown' });
  expect(options()[2]!.getAttribute('aria-selected')).toBe('true');
  act(() => useViewStore.getState().openTask('T113', { reader: true }));
  await waitFor(() => expect(viewing()[0]!.textContent).toContain('T113'));
  expect(document.querySelector('[data-reader-task-id]')!.textContent).toBe('T113');
  expect(options()[0]!.textContent).toContain('T113'); expect(options()[0]!.getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  expect(document.querySelector('[data-label=task]')!.textContent).toContain('T113');
  act(() => useViewStore.getState().closeReader()); enter('#');
  await waitFor(() => expect(options()).toHaveLength(12)); expect(viewing()).toHaveLength(0);
  expect(document.querySelector('aside[data-reader-mode]')).toBeNull();
  expect(options().filter(row => row.textContent!.includes('September monthly close'))).toHaveLength(0);
  expect(shownFirst.slice(1)).toEqual(ids().slice(0, 11)); expect(new Set(shownFirst).size).toBe(12);
});


test('a project is chosen by its P ID and never by stripping the T prefix', async () => {
  mount();
  act(() => { current().commands.focus(); current().commands.insertContent('#' + PROJECT_TASK); });
  await screen.findByRole('listbox');
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  await waitFor(() => expect(current().getText()).toContain(PROJECT_TASK + '（default）'));
  act(() => { current().commands.setContent(textDocument('')); current().commands.focus(); current().commands.insertContent('#T' + PROJECT_TASK.slice(1)); });
  await screen.findByRole('listbox');
  expect(screen.getByText('No matching items')).toBeTruthy();
});

test('pending words leave the editor immediately; editing identical next words preserves the retained original through admission', () => {
  mount();
  act(() => { current().commands.setContent(textDocument('same')); });
  const id = input.entry.values.requestId!, key = input.key;
  act(() => { freeze('/fixture', { conversationId: 'editor-tests', text: 'same', attachments: [] }, input.entry.values, { from: key }); });
  expect(current().getText()).toBe('');
  expect(useDraftStore.getState().entries[key]!.values.doc).toContain('same');
  act(() => {
    current().commands.insertContent('same same');
    current().commands.deleteRange({ from: 1, to: 6 });
  });
  expect(current().getText()).toBe('same');
  const entries = { ...useDraftStore.getState().entries };
  expect(consumeInput(entries, entries[outgoingKey('/fixture', id)]!)).toBe(true);
  expect(serialize(draftDocument(entries[key]!.values))).toBe('same');
});


test.each([
  ['A2106', null, 'A2106'],
  // A badge put in for the next message while the last is still on its way stays when that one is admitted.
  ['A2106', 'A7', 'A7'],
] as const)('sending with the %s badge, the next badge %s, leaves %s in the input', (sent, next, left) => {
  mount();
  act(() => { automationInDraft({ id: sent, name: 'Morning digest' }); });
  act(() => { current().commands.focus('end'); current().commands.insertContent('make it 8:30'); });
  expect(automationIn(input.doc)?.id).toBe(sent);
  const key = input.key, requestId = input.entry.values.requestId!;
  act(() => { freeze('/fixture', { conversationId: 'editor-tests', text: serialize(input.doc), automation: sent, attachments: [] }, input.entry.values, { from: key }); });
  if (next) act(() => { automationInDraft({ id: next, name: 'Other digest' }, { pressed: true }); });
  const entries = { ...useDraftStore.getState().entries };
  expect(consumeInput(entries, entries[outgoingKey('/fixture', requestId)]!)).toBe(true);
  expect(automationIn(draftDocument(entries[key]!.values))?.id).toBe(left);
  expect(serialize(draftDocument(entries[key]!.values))).not.toContain('make it 8:30');
});

test('a message sent with a badge comes back into its words under the badge put in since, one badge only', () => {
  mount();
  act(() => { automationInDraft({ id: 'A2106', name: 'Morning digest' }); });
  act(() => { current().commands.focus('end'); current().commands.insertContent('every morning at 9'); });
  const id = input.entry.values.requestId!, key = input.key;
  act(() => { freeze('/fixture', { conversationId: 'editor-tests', text: serialize(input.doc), automation: 'A2106', attachments: [] }, input.entry.values, { from: key }); });
  act(() => { automationInDraft({ id: 'A7', name: 'Other digest' }, { pressed: true }); });
  // Withdrawn before it went, its words come back into the input, which holds only the next badge.
  act(() => { expect(cancelUnsent('/fixture', id)).toBe('cancelled'); });
  if (canTakeBack(useDraftStore.getState().entries, '/fixture', id, key)) act(() => { expect(takeBack('/fixture', id, key)).toBe(true); });
  expect(serialize(input.doc)).toContain('every morning at 9');
  expect(inlines(input.doc).filter(node => node.type === 'automationLabel')).toHaveLength(1);
});

test('a refused message sent with one automation badge comes back under the badge put in since', () => {
  mount();
  act(() => { automationInDraft({ id: 'A2106', name: 'Morning digest' }); });
  act(() => { current().commands.focus('end'); current().commands.insertContent('words'); });
  const id = input.entry.values.requestId!, key = input.key;
  act(() => { freeze('/fixture', { conversationId: 'editor-tests', text: serialize(input.doc), automation: 'A2106', attachments: [] }, input.entry.values, { from: key }); });
  act(() => { automationInDraft({ id: 'A7', name: 'Other digest' }, { pressed: true }); });
  act(() => { refuse('/fixture', id, 'refused'); });
  if (canTakeBack(useDraftStore.getState().entries, '/fixture', id, key)) act(() => { expect(takeBack('/fixture', id, key)).toBe(true); });
  expect(serialize(input.doc)).toContain('words');
  expect(automationIn(input.doc)?.id).toBe('A7');
});

test('the automation shown in the panel is the badge of an input with nothing written, and leaves with it', () => {
  mount();
  act(() => input.observe({ panel: { kind: 'automation', id: 'A2106', title: 'Morning digest' }, project: null }));
  expect(automationIn(input.doc)?.id).toBe('A2106');
  act(() => input.observe({ panel: { kind: 'automation', id: 'A7', title: 'Other' }, project: null }));
  expect(automationIn(input.doc)?.id).toBe('A7');
  act(() => input.close('A7'));
  expect(automationIn(input.doc)).toBeUndefined();
});

test('away from the automations, a badge left from before (a reload) comes off an input with nothing written, and stays beside words', () => {
  mount();
  // Put in by a page before this one: nothing here pointed the input at it.
  act(() => { automationInDraft({ id: 'A15', name: 'Every minute' }); });
  act(() => automationLeftDraft(null));
  expect(automationIn(input.doc)).toBeUndefined();
  act(() => { automationInDraft({ id: 'A15', name: 'Every minute' }); });
  act(() => { current().commands.focus('end'); current().commands.insertContent('make it 8:30'); });
  act(() => automationLeftDraft(null));
  expect(automationIn(input.doc)?.id).toBe('A15');
});

test('a badge chosen while the conversation loads, before any words, stays when it arrives', async () => {
  mount();
  act(() => setConversationState({ conversation: null }));
  await waitFor(() => expect(JSON.parse(input.key)[2]).toBe('loading'));
  act(() => { automationInDraft({ id: 'A2106', name: 'Morning digest' }); });
  act(() => setConversationState({ conversation: { id: 'editor-tests', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] } }));
  expect(automationIn(input.doc)?.id).toBe('A2106');
});

test.each(['reply', 'change', 'intend'] as const)('programmatic %s edits only the visible input while the earlier reply/body stay retained', kind => {
  mount();
  act(() => current().commands.setContent(replyTo(textDocument('original message'), { id: 'answer-one', answeredAt: '2026-11-05T00:00:00Z' })));
  const id = input.entry.values.requestId!, key = input.key;
  act(() => { freeze('/fixture', { conversationId: 'editor-tests', text: 'original message', replyTo: 'answer-one', attachments: [] }, input.entry.values, { from: key }); });
  const fixed = useDraftStore.getState().entries[outgoingKey('/fixture', id)]!.values.submitted;
  expect(serialize(input.doc)).toBe('');
  act(() => {
    if (kind === 'reply') replyInDraft({ id: 'answer-two', answeredAt: '2026-11-05T00:01:00Z' });
    else if (kind === 'change') input.change(() => textDocument('new words'));
    else {
      const task = screenData(tree()).tasks.find(task => task.id === 'T1')!;
      input.intend(task, { task: task.id, action: 'sendback', expectedTaskHash: task.hash }, 'new words');
    }
  });
  expect(serialize(input.doc)).not.toContain('original message');
  if (kind === 'reply') expect(replyIn(input.doc)?.id).toBe('answer-two');
  else expect(serialize(input.doc)).toContain('new words');
  const visible = input.doc, entries = { ...useDraftStore.getState().entries };
  expect(serialize(draftDocument(entries[key]!.values))).toContain('original message');
  expect(entries[outgoingKey('/fixture', id)]!.values.submitted).toBe(fixed);
  expect(consumeInput(entries, entries[outgoingKey('/fixture', id)]!)).toBe(true);
  expect(draftDocument(entries[key]!.values)).toEqual(visible);
});


test.each(['delete text', 'delete paragraphs and reply', 'delete empty paragraph', 'replace all', 'replace document'] as const)('a retained send survives native whole-input editing: %s', edit => {
  mount();
  const original = replyTo(textDocument('retained words\n\n😀'), { id: 'original-answer', answeredAt: '2026-11-05T00:00:00Z' });
  act(() => current().commands.setContent(original));
  const id = input.entry.values.requestId!, key = input.key;
  act(() => { freeze('/fixture', { conversationId: 'editor-tests', text: serialize(original), replyTo: 'original-answer', attachments: [] }, input.entry.values, { from: key }); });
  const fixed = useDraftStore.getState().entries[outgoingKey('/fixture', id)]!.values.submitted;
  act(() => input.change(() => edit === 'delete empty paragraph' ? textDocument('\n') : edit === 'delete paragraphs and reply'
    ? replyTo(textDocument('next\n\nwords'), { id: 'next-answer', answeredAt: '2026-11-05T00:01:00Z' }) : textDocument('next words')));
  act(() => {
    if (edit === 'replace document') current().commands.setContent(textDocument('replacement\n\nwords'));
    else {
      current().commands.selectAll();
      if (edit === 'replace all') current().commands.insertContent(textDocument('replacement\n\nwords'));
      else current().commands.keyboardShortcut('Backspace');
    }
  });
  expect(input.doc).toEqual(parseDocument(current().getJSON()));
  expect(serialize(input.doc)).toBe(edit.startsWith('replace') ? 'replacement\n\nwords' : '');
  act(() => { current().commands.setTextSelection(current().state.doc.content.size - 1); current().commands.insertContent('after'); });
  const visible = input.doc, entries = { ...useDraftStore.getState().entries };
  expect(serialize(visible)).not.toContain('retained words');
  expect(serialize(visible)).toContain('after');
  expect(serialize(draftDocument(entries[key]!.values))).toContain('retained words');
  expect(entries[outgoingKey('/fixture', id)]!.values.submitted).toBe(fixed);
  expect(consumeInput(entries, entries[outgoingKey('/fixture', id)]!)).toBe(true);
  expect(draftDocument(entries[key]!.values)).toEqual(visible);
});

test.each(['clear before cancelling', 'keep until manual recovery', 'send newer reply before recovery'] as const)('cancelled reply recovers its complete context: %s', recovery => {
  mount();
  const reply = { id: 'answer-one', answeredAt: '2026-11-05T00:00:00Z' };
  act(() => current().commands.setContent(replyTo(textDocument('original message'), reply)));
  const id = input.entry.values.requestId!, key = input.key;
  act(() => { freeze('/fixture', { conversationId: 'editor-tests', text: 'original message', replyTo: reply.id, attachments: [] }, input.entry.values, { from: key }); });
  const fixed = useDraftStore.getState().entries[outgoingKey('/fixture', id)]!.values.submitted;
  act(() => replyInDraft({ id: 'answer-two', answeredAt: '2026-11-05T00:01:00Z' }));
  const clearReply = () => input.change(doc => filterDocument(doc, node => node.type !== 'replyLabel'));
  if (recovery === 'clear before cancelling') act(clearReply);
  act(() => { expect(cancelUnsent('/fixture', id)).toBe('cancelled'); });
  if (recovery !== 'clear before cancelling') {
    expect(replyIn(input.doc)?.id).toBe('answer-two');
    expect(serialize(input.doc)).toBe('');
    expect(useDraftStore.getState().entries[outgoingKey('/fixture', id)]!.values.taken).toBeUndefined();
    expect(canTakeBack(useDraftStore.getState().entries, '/fixture', id, key)).toBe(false);
    if (recovery === 'send newer reply before recovery') {
      act(() => input.change(doc => ({ ...doc, content: [...doc.content, ...textDocument('next words').content] })));
      const nextId = input.entry.values.requestId!;
      act(() => {
        expect(freeze('/fixture', { conversationId: 'editor-tests', text: 'next words', replyTo: 'answer-two', attachments: [] }, input.entry.values, { from: key })).toBe(nextId);
        reconcileOutbox(served({ id: 'editor-tests', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: true, admitted: {}, cancelled: [], turns: [{ id: nextId, at: '', ask: 'next words', replyTo: { id: 'answer-two', answeredAt: '2026-11-05T00:01:00Z', head: '' }, attachments: [], status: 'queued', waiting: true, answer: null, answeredAt: null, seen: false, error: null, result: null }] }), '/fixture', key);
      });
    } else act(clearReply);
    expect(serialize(input.doc)).toBe('');
    expect(canTakeBack(useDraftStore.getState().entries, '/fixture', id, key)).toBe(true);
    act(() => { expect(takeBack('/fixture', id, key)).toBe(true); });
  }
  expect(serialize(input.doc)).toBe('original message');
  expect(replyIn(input.doc)).toEqual(reply);
  expect(useDraftStore.getState().entries[outgoingKey('/fixture', id)]!.values.submitted).toBe(fixed);
  expect(canTakeBack(useDraftStore.getState().entries, '/fixture', id, key)).toBe(false);
});

test('Tab goes between the placeholders written in the input, then leaves it', () => {
  mount();
  const tab = (shiftKey = false) => { let kept = true; act(() => { kept = fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Tab', shiftKey }); }); return kept; };
  const selected = () => { const { from, to } = current().state.selection; return current().state.doc.textBetween(from, to); };
  act(() => { current().commands.setContent(textDocument('Check {{what}}\nand ｛｛誰｝｝ then {{}} end')); current().commands.setTextSelection(1); });
  expect(document.querySelectorAll('[data-snippet-placeholder]')).toHaveLength(2);
  expect(tab()).toBe(false); expect(selected()).toBe('{{what}}');
  act(() => { current().commands.insertContent('it'); });
  expect(tab()).toBe(false); expect(selected()).toBe('｛｛誰｝｝');
  expect(tab(true)).toBe(true);
  expect(tab()).toBe(true); expect(current().getText()).toContain('Check it');
});
test('the end of a snippet filled in is no stop once its words are gone, or the caret is elsewhere', () => {
  mount();
  const tab = () => { let kept = true; act(() => { kept = fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Tab' }); }); return kept; };
  const put = () => act(() => {
    current().commands.setContent(textDocument('Check {{what}} now'));
    current().commands.command(({ tr }) => { beginPlaceholders(tr, { from: 1, to: tr.doc.content.size - 1 }); return true; });
    current().commands.insertContent('it');
  });
  put(); expect(tab()).toBe(false); expect(current().state.selection.from).toBe(current().state.doc.content.size - 1);
  expect(tab()).toBe(true);
  put(); act(() => { current().commands.clearContent(); current().commands.insertContent('New words'); });
  expect(tab()).toBe(true);
  put(); act(() => { current().commands.insertContentAt(current().state.doc.content.size - 1, ' and more'); current().commands.setTextSelection(current().state.doc.content.size - 1); });
  act(() => { current().commands.setTextSelection(2); });
  expect(tab()).toBe(true);
});

test('retains an unsent draft when conversation loads and becomes editable while a task is open', () => {
  const savedDoc = { type: 'doc', content: [{ type: 'paragraph', content: [taskLabel({ id: 'T1', title: 'Task one' }), { type: 'text', text: ' Keep this unsent message.' }] }] };
  const convKey = JSON.stringify(['/fixture', 'coordinator', 'editor-tests']);
  useDraftStore.setState({
    entries: { [convKey]: { status: 'editing', values: { doc: JSON.stringify(savedDoc), requestId: 'retained-req' } } },
    unavailable: false,
  });
  setConversationState({ conversation: null, open: false });
  function LoadingHarness() {
    const conversation = useConversation(state => state.conversation);
    const key = useOpenInputDraft();
    const editorRef = useRef<Editor | null>(null);
    return <LabelEditor draftKey={key} catalog={catalog} onSend={onSend} disabled={!conversation} attaching tall={false} placeholder="" onLong={() => {}} editorRef={editorRef} />;
  }
  const detached = document.createElement('div');
  const view = render(<TestWorkspace><LoadingHarness /></TestWorkspace>, { container: detached });
  act(() => {
    setConversationState({ conversation: { id: 'editor-tests', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] } });
  });
  act(() => {
    observeInputDraft(convKey, { panel: { id: 'T2', title: 'Opened task' }, project: null });
  });
  expect(serialize(currentInputDraftDocument(convKey))).toContain('Keep this unsent message.');
  document.body.appendChild(detached);
  view.rerender(<TestWorkspace><LoadingHarness /></TestWorkspace>);
  expect(detached.querySelector('[data-one-input]')?.textContent).toContain('Keep this unsent message.');
  view.unmount();
  detached.remove();
});

test('pressing a mark button again takes back the mark it typed; one typed by hand or left by another close stays', async () => {
  mount();
  const words = () => current().getText();
  const press = () => act(async () => { typeTrigger(current(), '#'); });
  const closed = () => waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  await press();
  await screen.findByRole('listbox');
  await press();
  await closed();
  await waitFor(() => expect(words()).toBe(''));
  await press();
  await screen.findByRole('listbox');
  act(() => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' }); });
  await closed();
  await act(async () => {});
  expect(words()).toBe('#');
  act(() => { current().commands.clearContent(); });
  act(() => { current().commands.focus('end'); current().commands.insertContent('#'); });
  await screen.findByRole('listbox');
  await press();
  await closed();
  await act(async () => {});
  expect(words()).toBe('#');
  // Another button's press is not one away from the list: its click takes the first button's mark back.
  act(() => { current().commands.clearContent(); });
  await press();
  await screen.findByRole('listbox');
  const other = document.body.appendChild(Object.assign(document.createElement('button'), { type: 'button' }));
  other.dataset.inputTrigger = '/';
  fireEvent.pointerDown(other);
  await act(async () => { typeTrigger(current(), '/'); });
  await waitFor(() => expect(words()).toBe('/'));
  other.remove();
});
