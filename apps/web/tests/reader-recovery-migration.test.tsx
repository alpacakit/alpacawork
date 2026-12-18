import { readConversationThroughOwner, SERVED } from './conversation-fixture';
import { snapshotJson } from './conversation-fixture';
import { setConversationState } from './conversation-fixture';
/** Keyboard → actual reader send → rendered recovery toast, without replacing recovery rules. */
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { TestCoordinatorCard } from './coordinator-card-fixture';
import { Reader } from '../src/features/reader/Reader';
import { Toaster } from '../src/components/ui/toaster';
import { notify, useToasts } from '../src/lib/notify';
import { useViewStore } from '../src/state/view-store';
import { useSitting } from '../src/features/reader/next-question';
import { useReaderSend } from '../src/features/coordinator/reader-send';
import { useConversation } from '../src/features/coordinator/coordinator';
import { useDraftStore } from '../src/features/forms/draft-store';
import { freeze, sendNoticeTarget, useOutbox } from '../src/features/coordinator/editor/outbox';
import { textDocument } from '../src/features/coordinator/editor/document';
import { useTaskActionSlot } from '../src/features/coordinator/task-action-slot';
import { dismissRecovery, useDirectWriteRecovery } from '../src/features/reader/recovery';
import { intentKeyParts, useWriteIntentStore } from '../src/data/write-intent';
import { directNoticeTarget } from '../src/data/task-notice-order';
import { openInput } from '../src/state/open-input';
import { useDialogStore } from '../src/state/dialog-store';
import { queryClient } from '../src/data/query-client';
import { at, homeFixture, logEntry, decideItem, questionFixture, screenData, taskFixture, TestWorkspace, tree, userBall } from './fixtures';
const cid = 'reader-recovery-migration';
const conversation = { id: cid, nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] };
const refusal = () => new Response(snapshotJson({ error: { code: 'conflict', message: 'Refused', retry: 'reread' } }), { status: 409 });
const data = () => screenData(tree({ tasks: ['T1', 'T2'].map((id, i) => taskFixture({ id, title: `Review card ${i + 1}`, state: 'doing',
  log: [logEntry({ id: `Q${i + 1}`, kind: 'asked', title: 'Please review', description: 'This is a report', askedTo: null, actor: { kind: 'placement', placementId: `P${i + 1}` } })],
  ball: userBall('question', `Q${i + 1}`, at, { questionId: `Q${i + 1}` }) })),
  home: homeFixture([{ taskId: 'T1', section: 'review' }, { taskId: 'T2', section: 'review' }]),
  questions: ['T1', 'T2'].map((taskId, i) => questionFixture({ id: `Q${i + 1}`, taskId, decide: [decideItem('Choose', [['Option1 Proceed', 'Select it']])] })) }));
beforeAll(async () => { await startI18n(); await i18n.changeLanguage('en'); });
beforeEach(() => {
  sessionStorage.clear(); localStorage.clear(); useDraftStore.setState({ entries: {}, unavailable: false }); useOutbox.setState({ live: new Set(), resend: null });
  useReaderSend.setState({ receipts: new Map() }); useTaskActionSlot.setState({ element: null, inThread: false, page: null });
  useViewStore.setState(useViewStore.getInitialState()); useSitting.setState(useSitting.getInitialState());
  useDialogStore.setState({ dialog: null }); queryClient.clear();
  useConversation.setState({ root: '/fixture', open: false, expanded: false, engaged: false, error: null, wanted: false, focusRequested: false });
});
afterEach(() => { cleanup(); vi.restoreAllMocks();
  for (const [key, entry] of Object.entries(useWriteIntentStore.getState().entries)) if (entry.reader) dismissRecovery(directNoticeTarget(intentKeyParts(key).root, entry.reader.taskId, entry.operationId));
  for (const receipt of useReaderSend.getState().receipts.values()) dismissRecovery(sendNoticeTarget(receipt.root, receipt.conversationId, receipt.id, receipt.task.id));
  for (const toast of useToasts.getState().toasts) notify.dismiss(toast.id); useToasts.setState({ hidden: new Set() });
});
function Recovery() { useDirectWriteRecovery(); return <Toaster />; }
async function mount(deliver: (input: any, opId: string | null) => Response | Promise<Response>) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url) === '/api/commands/task/report') return deliver(JSON.parse(String(init?.body)), new Headers(init?.headers).get('X-Alpacawork-Op-Id'));
    if (String(url) === '/api/coordinator') return new Response(snapshotJson(conversation));
    return new Response(snapshotJson({ status: 'unavailable', profile: 'claude', skills: [], reason: 'unavailable' }));
  });
  data(); await readConversationThroughOwner(conversation);
  act(() => useViewStore.getState().openTask('T1', { reader: true }));
  render(<TestWorkspace data={data()}><Reader mode="embedded" /><TestCoordinatorCard /><Recovery /></TestWorkspace>);
  expect(document.querySelector('[data-reader-task-id]')?.textContent).toBe('T1');
}
const hold = () => fireEvent.keyDown(document.body, { key: 'h' });
const toast = () => document.querySelector<HTMLElement>('[data-toast]')!;
const action = (name: string) => within(toast()).getByRole('button', { name });
const shown = () => document.querySelector('[data-reader-task-id]')?.textContent;

test('opening a refused card consumes its recovery entrance; another actual hold failure shows it again', async () => {
  await mount(() => refusal()); hold();
  await waitFor(() => expect(action('Open')).toBeTruthy());
  const old = useToasts.getState().toasts[0]!;
  act(() => {
    openInput({ form: 'report', taskId: 'T2', answerCard: null });
    old.action!.run();
  });
  expect(useDialogStore.getState().dialog).toMatchObject({ kind: 'input', taskId: 'T2' });
  expect(Object.values(useWriteIntentStore.getState().entries)[0]?.seen).toBeUndefined();
  act(() => useDialogStore.getState().close());
  fireEvent.click(action('Open'));
  await waitFor(() => expect(shown()).toBe('T1')); expect(toast()).toBeNull();
  expect(Object.values(useWriteIntentStore.getState().entries)[0]?.seen).toBe(true);
  expect(screen.getByRole('dialog', { name: 'Change the state of T1' })).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Change the state of T1' })).toBeNull()); hold();
  await waitFor(() => expect(action('Open')).toBeTruthy()); expect(shown()).toBe('T2');
});

test('the report form answers an explicit Check even after a later send takes the task notice', async () => {
  let requests = 0;
  await mount(() => { if (++requests === 1) throw new Error('connection lost'); return refusal(); });
  hold();
  await waitFor(() => expect(action('Check')).toBeTruthy());
  const id = toast().dataset.toastId;
  const openReport = () => {
    useViewStore.getState().openTask('T1', { reader: true });
    openInput({ form: 'report', taskId: 'T1', answerCard: null });
  };
  act(openReport);
  expect(toast()).toBeNull();
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(toast()?.dataset.toastId).toBe(id));
  act(() => {
    openReport();
    window.__ALPACAWORK_WRITE_GRACE_MS__ = 60_000;
    expect(freeze('/fixture', { conversationId: cid, text: 'Follow-up', attachments: [] },
      { requestId: 'follow-up', doc: JSON.stringify(textDocument('Follow-up')) }, undefined,
      [{ taskId: 'T1', title: 'Review card 1', kind: 'answer', turn: 'Q1', phase: 'report', answer: 'send', expectedWrites: null }])).toBe('follow-up');
  });
  const form = screen.getByRole('dialog', { name: 'Change the state of T1' });
  fireEvent.click(within(form).getByRole('button', { name: 'Check' }));
  await waitFor(() => expect(form.textContent).toContain(i18n.t('problem.code.conflict')));
  expect(requests).toBe(2);
  expect(useToasts.getState().toasts.some(each => each.id === id)).toBe(false);
});

test('a refused Check replaces the same rendered unknown toast with Open', async () => {
  let requests = 0; await mount(() => { if (++requests === 1) throw new Error('connection lost'); return refusal(); }); hold();
  await waitFor(() => expect(action('Check')).toBeTruthy()); expect(shown()).toBe('T2'); const original = toast();
  fireEvent.click(action('Check')); await waitFor(() => expect(action('Open')).toBeTruthy());
  expect(toast()?.textContent).toContain('Review card 1');
  expect(within(toast()).queryByRole('button', { name: 'Check' })).toBeNull(); expect(toast()).toBe(original); expect(original.isConnected).toBe(true);
});

for (const next of ['Check', 'Open']) test(`hiding a previous hold permits the next operation's ${next} with a new request and toast ID`, async () => {
  const bodies: any[] = [];
  const opIds: (string | null)[] = [];
  await mount((input, opId) => { bodies.push(input); opIds.push(opId); if (bodies.length > 1 && next === 'Check') throw new Error('connection lost'); return refusal(); });
  hold(); await waitFor(() => expect(action('Open')).toBeTruthy()); const firstId = toast().getAttribute('data-toast-id');
  fireEvent.click(action('Close notification')); expect(toast()).toBeNull();
  data(); await readConversationThroughOwner(conversation);
  act(() => useViewStore.getState().openTask('T1', { reader: true })); expect(shown()).toBe('T1'); hold();
  await waitFor(() => expect(action(next)).toBeTruthy()); expect(bodies).toHaveLength(2); expect(opIds[1]).not.toBe(opIds[0]);
  expect(bodies[0]).toMatchObject({ task: 'T1', state: 'held' });
  expect(bodies[1]).toMatchObject({ task: 'T1', state: 'held' });
  expect(toast().getAttribute('data-toast-id')).not.toBe(firstId);
});
