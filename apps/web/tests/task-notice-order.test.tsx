import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { ApiError } from '../src/data/client';
import { checkWriteIntent, intentKey, readWriteIntents, submitWriteIntent, useCheckedHere, useWriteIntentStore } from '../src/data/write-intent';
import { draftStorage, writeIntentStorage } from '../src/data/task-notice-order';
import { useDirectWriteRecovery } from '../src/features/reader/recovery';
import { closeReaderConversation, failReaderSend, reconcileReaderSends, useReaderSend } from '../src/features/coordinator/reader-send';
import { draftKey, openStoredDraft, readDrafts, useDraftStore } from '../src/features/forms/draft-store';
import { begin, freeze, observeReaderTurns, outgoingItem, outgoingKey, reconcileOutbox } from '../src/features/coordinator/editor/outbox';
import { deliverOutgoing } from '../src/features/coordinator/deliver';
import { deliveryNoticeId } from '../src/features/coordinator/delivery-notice';
import { queryClient } from '../src/data/query-client';
import { useDialogStore } from '../src/state/dialog-store';
import { notify, useToasts } from '../src/lib/notify';
import { labelled, screenData, TestWorkspace, tree } from './fixtures';
import { served, serving, SERVED, setConversationState } from './conversation-fixture';
import { draftDocument, emptyDocument, textDocument } from '../src/features/coordinator/editor/document';

const root = '/fixture', conversationId = 'c', requestId = 'message';
const scope = { root, conversationId };
const key = intentKey(root, 'task/report', 'T1');
const refused = new ApiError('Conflicting operation', 'conflict', 'reread');
const reportReader = { taskId: 'T1', title: 'First task', turn: 'before', phase: 'report', answer: 'done', recovery: 'done' } as const;
const binding = { taskId: 'T1', title: 'First task', turn: 'after', phase: 'next', kind: 'intent', answer: 'send', expectedWrites: [{ kind: 'request_accepted' }] } as const;
const reportDraft = { choice: 'approve', description: 'Report words' };
const fixed = { conversationId, text: 'Send words', attachments: [], intent: { action: 'continue' as const, task: 'T1', expectedTaskHash: 'a'.repeat(64) } };
const report = (transport: () => Promise<unknown>, id = 'report') => submitWriteIntent(key, () => ({ task: 'T1' }), transport, id, undefined, undefined, { reader: reportReader, draft: reportDraft });
const saveSend = () => freeze(root, fixed, { requestId, doc: JSON.stringify(textDocument(fixed.text)) }, undefined, [{ ...binding, expectedWrites: [...binding.expectedWrites] }]);
const snapshot = served({ id: conversationId, nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, turns: [] });
const sendId = (taskId = 'T1') => `reader-operation:${JSON.stringify([root, conversationId, requestId, taskId])}`;
const reportId = (id = 'report') => `reader-operation:${JSON.stringify([root, id])}`;
const toast = (id: string) => useToasts.getState().toasts.find(each => each.id === id);
const mount = () => renderHook(useDirectWriteRecovery, { wrapper: ({ children }) => <TestWorkspace>{children}</TestWorkspace> });
function reload() {
  useReaderSend.setState({ receipts: new Map() });
  useDraftStore.setState(readDrafts());
  useWriteIntentStore.setState(readWriteIntents());
}
beforeAll(() => startI18n());
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  useDialogStore.getState().close();
  useCheckedHere.setState({}, true);
  for (const each of useToasts.getState().toasts) notify.dismiss(each.id);
  useToasts.setState({ hidden: new Set() });
  setConversationState({ conversation: null });
});

test.each([
  { latest: 'report', sendRestoredFirst: false, clockBack: false },
  { latest: 'report', sendRestoredFirst: true, clockBack: true },
  { latest: 'send', sendRestoredFirst: false, clockBack: true },
  { latest: 'send', sendRestoredFirst: true, clockBack: false },
])('the last $latest owns the task after reload (send read first $sendRestoredFirst, clock moved back $clockBack)', async ({ latest, sendRestoredFirst, clockBack }) => {
  screenData();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-11-01T12:00:00Z');
  const moveClock = () => { if (clockBack) vi.setSystemTime('2026-11-01T11:00:00Z'); };
  if (latest === 'report') {
    expect(saveSend()).toBe(requestId);
    moveClock();
  }
  await expect(report(async () => { throw refused; })).rejects.toBe(refused);
  if (latest === 'send') {
    moveClock();
    expect(saveSend()).toBe(requestId);
  }
  vi.useRealTimers();
  reload();
  if (sendRestoredFirst) reconcileReaderSends(snapshot, root);
  const say = vi.spyOn(notify, 'error');
  const view = mount();
  if (!sendRestoredFirst) act(() => reconcileReaderSends(snapshot, root));
  expect(!!toast(reportId())).toBe(latest === 'report');
  // Ending the old conversation must still return its words, regardless of its right to the task notice.
  act(() => closeReaderConversation(scope));
  expect(outgoingItem(useDraftStore.getState().entries, root, requestId)?.stage).toBe('refused');
  expect(!!toast(sendId())).toBe(latest === 'send');
  expect(!!toast(reportId())).toBe(latest === 'report');
  expect(say.mock.calls.map(([, options]) => options?.id)).toEqual([latest === 'report' ? reportId() : sendId()]);
  expect(useWriteIntentStore.getState().entries[key]?.seen).toBeUndefined();
  view.unmount();
});

test('a late refusal does not return after the newer successful send leaves the outbox', async () => {
  screenData();
  const view = mount();
  let reject!: (error: Error) => void;
  let result!: Promise<unknown>;
  act(() => { result = report(() => new Promise((_, failure) => { reject = failure; }))!; });
  const done = served({ ...snapshot, turns: [{ id: requestId, at: '', ask: fixed.text, intent: fixed.intent, attachments: [], status: 'succeeded',
    waiting: false, answer: null, seen: false, answeredAt: null, error: null,
    result: { writes: [{ kind: 'request_accepted', task: 'T1', record: 'accepted', toState: null }], refused: [], automations: [] } }] });
  act(() => {
    expect(saveSend()).toBe(requestId);
    reconcileReaderSends(done, root);
    reconcileOutbox(done, root, null);
    expect(useDraftStore.getState().entries[outgoingKey(root, requestId)]?.values.stage).toBe('settled');
    observeReaderTurns(root, [{ ...screenData().tasks[0]!, id: 'T1', ball: null }]);
  });
  expect(useDraftStore.getState().entries[outgoingKey(root, requestId)]).toBeUndefined();
  const say = vi.spyOn(notify, 'error');
  await act(async () => {
    reject(refused);
    await expect(result).rejects.toBe(refused);
  });
  view.unmount();
  reload();
  mount();
  expect(say.mock.calls.some(([, options]) => options?.id === reportId())).toBe(false);
  expect(useWriteIntentStore.getState().entries[key]).toMatchObject({ status: 'conflict', draft: reportDraft });
});

test('a refusal received while away is said when its workspace returns', async () => {
  let data = screenData(), reject!: (error: Error) => void, result!: Promise<unknown>;
  const view = renderHook(useDirectWriteRecovery, { wrapper: ({ children }) => <TestWorkspace data={data}>{children}</TestWorkspace> });
  act(() => { result = report(() => new Promise((_, failure) => { reject = failure; }))!; });
  data = screenData(tree({ root: '/other' }));
  view.rerender();
  await act(async () => {
    reject(refused);
    await expect(result).rejects.toBe(refused);
  });
  expect(toast(reportId())).toBeUndefined();
  data = screenData();
  view.rerender();
  expect(toast(reportId())?.action).toBeDefined();
  expect(useWriteIntentStore.getState().entries[key]?.draft).toEqual(reportDraft);
});

test('a check keeps its admission, and closing an unknown result does not close a later refusal', async () => {
  screenData();
  const view = mount(), lost = new ApiError('Response lost', 'network_error', 'check');
  await act(async () => { await expect(report(async () => { throw lost; })).rejects.toBe(lost); });
  act(() => {
    notify.hide(reportId());
    useCheckedHere.setState({ [key]: 1 }, true);
    useCheckedHere.setState({}, true);
  });
  expect(toast(reportId())).toBeUndefined();
  await act(async () => { await expect(checkWriteIntent(key, async () => { throw refused; })).rejects.toBe(refused); });
  expect(toast(reportId())?.kind).toBe('error');
  expect(useWriteIntentStore.getState().entries[key]?.seen).toBeUndefined();

  await act(async () => { await expect(report(async () => { throw lost; }, 'next-report')).rejects.toBe(lost); });
  expect(toast(reportId('next-report'))).toBeDefined();
  act(() => {
    expect(saveSend()).toBe(requestId);
    useCheckedHere.setState({ [key]: 1 }, true);
  });
  const attempt = useWriteIntentStore.getState().entries[key]?.attempt;
  await act(async () => { await expect(checkWriteIntent(key, async () => { throw refused; })).rejects.toBe(refused); });
  act(() => { useCheckedHere.setState({}, true); closeReaderConversation(scope); });
  expect(useWriteIntentStore.getState().entries[key]).toMatchObject({ status: 'conflict', operationId: 'next-report' });
  expect(useWriteIntentStore.getState().entries[key]?.attempt).not.toBe(attempt);
  expect(toast(reportId('next-report'))).toBeUndefined();
  expect(toast(sendId())).toBeDefined();
  view.unmount();
});

test.each([writeIntentStorage, draftStorage])('a failed admission into %s leaves the visible refusal and the draft', async storage => {
  screenData();
  const view = mount();
  await act(async () => { await expect(report(async () => { throw refused; })).rejects.toBe(refused); });
  const input = draftKey(root, 'coordinator', conversationId), words = JSON.stringify(textDocument('Unsent input'));
  expect(openStoredDraft(input, () => ({ values: { doc: words, requestId } }))).toBe(true);
  const original = Storage.prototype.setItem, send = vi.fn();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
    if (name === storage) throw new DOMException('full', 'QuotaExceededError');
    original.call(this, name, value);
  });
  act(() => {
    if (storage === writeIntentStorage) expect(report(send, 'rejected-admission')).toBeUndefined();
    else expect(freeze(root, fixed, useDraftStore.getState().entries[input]!.values, { from: input },
      [{ ...binding, expectedWrites: [...binding.expectedWrites] }])).toBeNull();
  });
  expect(send).not.toHaveBeenCalled();
  expect(toast(reportId())).toBeDefined();
  expect(useDraftStore.getState().entries[input]?.values).toMatchObject({ doc: words, requestId });
  expect(useWriteIntentStore.getState().entries[key]?.draft).toEqual(reportDraft);
  expect(useDraftStore.getState().entries[outgoingKey(root, requestId)]).toBeUndefined();
  view.unmount();
});

test('opening one returned task leaves the other task’s notice and submitted words intact', () => {
  screenData();
  setConversationState({ root, conversation: snapshot });
  const view = mount(), sent = draftKey(root, 'coordinator', conversationId);
  const first = labelled(textDocument('First words'), { id: 'T1', title: 'First' });
  const second = labelled(textDocument('Second words'), { id: 'T2', title: 'Second' });
  const doc = { ...emptyDocument(), content: [...first.content, ...second.content] };
  const bindings = ['T1', 'T2'].map(taskId => ({ ...binding, taskId, title: taskId, kind: 'answer' as const, expectedWrites: null }));
  act(() => {
    expect(freeze(root, { conversationId, text: 'Two replies', attachments: [] }, { requestId, doc: JSON.stringify(doc) },
      undefined, bindings)).toBe(requestId);
    failReaderSend(requestId, scope, refused);
  });
  expect(toast(sendId('T2'))?.action).toBeDefined();
  act(() => { toast(sendId())!.action!.run(); });
  expect(toast(sendId())).toBeUndefined();
  expect(toast(sendId('T2'))).toBeDefined();
  expect(JSON.stringify(draftDocument(useDraftStore.getState().entries[sent]!.values))).toContain('First words');
  const kept = outgoingItem(useDraftStore.getState().entries, root, requestId);
  expect(kept?.reader?.map(each => each.taskId)).toEqual(['T2']);
  expect(JSON.stringify(kept?.doc)).toContain('Second words');
  view.unmount();
});

test('checking an older send reports a proven refusal with its delivery and leaves the current task notice', async () => {
  screenData();
  setConversationState({ root, conversation: snapshot });
  expect(saveSend()).toBe(requestId);
  reconcileReaderSends(snapshot, root);
  const first = begin(root, requestId)!;
  expect(first.check()).toBe('posted');
  first.finish();
  mount();
  await act(async () => { await expect(report(async () => { throw refused; })).rejects.toBe(refused); });
  const conflicting = served({ ...snapshot, turns: [{ id: requestId, at: '', ask: 'Different input', attachments: [], status: 'succeeded',
    waiting: false, answer: null, seen: false, answeredAt: null, error: null, result: null }] });
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => serving(conflicting)(String(url), init));
  await act(async () => {
    expect(await deliverOutgoing({ root, client: queryClient, surface: document, draw: (_turn, work) => work() },
      requestId, { checking: true })).toBe('rejected');
  });
  expect(network.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  expect(toast(deliveryNoticeId(root, requestId))?.text).toBe(i18n.t('ui:coordinatorCard.refused', { reason: i18n.t('ui:coordinatorCard.conflict') }));
  expect(toast(sendId())).toBeUndefined();
  expect(toast(reportId())).toBeDefined();
});
