import { afterEach, expect, test, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { analysisTasksViewSchema, type AnalysisTasksView } from '@alpacawork/contract/analysis';
import { assessRead, onReadEvent, receiveFullIndex, resources } from '../src/data/resources';
import { restoreReadPersistence, startReadPersistence } from '../src/data/read-persistence';
import { readQuery } from '../src/data/read-model';
import { useConnection } from '../src/data/connection';
import { OFFLINE_SHOWN_AFTER_MS } from '../src/data/reach';
import { ReadPart, useReadSet, type PartRead } from '../src/features/analysis/parts';
import { checkpointFixture } from './checkpoint-fixture';
import { indexOf, tree } from './fixtures';

const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).reverse().forEach(stop => stop()); vi.unstubAllGlobals(); vi.restoreAllMocks(); useConnection.setState({ offline: false }); });
const listed = indexOf(tree()), index = { ...listed, person: { ...listed.person, settings: 'stored-settings', notices: 'stored-notices' } };
const finished = { passed: 3, reworked: 1, stopped: 0, doneUnaccepted: 0, accepted: 4, finished: 4, share: null };
const judgments = { answers: 1, accepts: 4, sendBacks: 2, stops: 0 };
const waitingForUser = { review: 0, answer: 0 }, waitAges = { under1Day: 0, from1To3Days: 0, from3To7Days: 0, atLeast7Days: 0 };
const accepted = { leadMedianMs: 60_000, submits: 5, questions: 1, deliverablePrs: 2, time: { review: 1, answer: 2, ai: 3, other: 4 },
  waits: { away: 0, otherTasks: 0, thisTask: 0 }, answerItems: { total: 0, choice: 0, recommended: 0, recommendable: 0, other: 0, stop: 0, unmatched: 0 }, decisions: { total: 0, unclassifiedInstructions: 0, taken: [], causes: [], aspects: [], by: { user: { taken: [], causes: [], aspects: [] }, ai: { taken: [], causes: [], aspects: [] } } }, questionsReplaced: 0, noQuestions: 0, passedNoQuestions: 0,
  rounds: { first: { ms: 0, tokens: 0 }, later: { ms: 0, tokens: 0 } } };
const view: AnalysisTasksView = {
  head: { timeZone: 'UTC', today: '2026-11-25', firstDay: '2026-11-25', project: null, period: { from: '2026-11-25', to: '2026-11-25' }, previous: null },
  counts: { value: finished, previous: null }, accepted: { value: accepted, previous: null }, judgments: { value: judgments, previous: null },
  waitingForUser: { value: waitingForUser, previous: null }, waitAges: { value: waitAges, previous: null }, ever: null,
  series: { bucket: 'day', points: [{ from: '2026-11-25', to: '2026-11-25', complete: true, counts: finished, accepted, judgments, waitingForUser, waitAges }] },
  grass: { from: '2026-11-23', finished: [0, 0, 4] }, breakdown: null, activeWork: [], unfinished: { tasks: 0, time: { review: 0, answer: 0 }, waits: { away: 0, otherTasks: 0, thisTask: 0 } },
};
const client = () => {
  const made = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  cleanup.push(() => made.clear()); return made;
};
const head = view.head, counts = { launches: 1, runMs: 60_000, live: 0, newConversations: 1, tokens: { output: 1, input: 2, cache: 3 },
  tokensUnknown: 0, tasks: 1, wasted: { stopped: 0, stalled: 0 } };
const row = { id: 'T2', title: 'Fictional task', project: 'P1', outcome: 'passed' as const, finishedAt: '2026-11-25T01:00:00.000Z', value: null };
const listed_ = { head, total: 1, rows: [row], cursor: null };
const unit = { head, unit: { ...row, requestedAt: '2026-11-25T00:00:00.000Z', asked: 'T2' }, band: [], marks: [], time: accepted.time,
  submits: 1, questions: 0, sendBacks: 0, instructionsAtReview: 0, instructionsAfterAccept: 0, instructionsDuringWork: 0, answers: 0,
  waits: accepted.waits, answerItems: accepted.answerItems, decisions: accepted.decisions, questionsReplaced: 0,
  workers: 0, children: 0, usage: counts, rounds: [], models: [], deliverablePrs: [], skills: [], tools: [], tallied: { runs: 0, of: 0, since: '2026-11-25' } };
const listOptions = () => resources.analysisList(index.root, { project: null, period: 'today', set: 'finished', limit: '100' });
const options = () => resources.analysisView(index.root, 'tasks', { project: null, period: 'today', bucket: 'day', by: null }, analysisTasksViewSchema);

test('the analysis read once is kept for offline and drawn again at the next start, until it is read anew', async () => {
  const storage = checkpointFixture(); vi.stubGlobal('indexedDB', storage.factory);
  const asked = vi.fn(async (url: string) => {
    const path = new URL(url, 'http://fixture').pathname;
    if (path === '/api/commands/settings/get') return Response.json({ values: {}, revision: index.person.settings });
    if (path === '/api/person/notices') return Response.json({ state: null, revision: index.person.notices });
    if (path === '/api/commands/analysis/tasks') return Response.json(view);
    if (path === '/api/commands/analysis/list') return Response.json(listed_);
    throw new Error('Unexpected HTTP ' + url);
  });
  vi.stubGlobal('fetch', (url: string) => asked(String(url)));
  const first = client();
  await restoreReadPersistence(first); receiveFullIndex(first, index);
  // The person's own reads come first, as at every start.
  await first.fetchQuery(resources.personalSettings(index.root)); await first.fetchQuery(resources.notices(index.root));
  await first.fetchQuery(options());
  // A list opened once is kept as well.
  await first.fetchInfiniteQuery(listOptions());
  const stop = startReadPersistence(first, listener => onReadEvent(first, listener)); cleanup.push(stop);
  await waitFor(() => expect(storage.read().slots.filter((slot: any) => slot.key[0] === 'analysis-view').map((slot: any) => slot.key[2]).sort())
    .toEqual(['list', 'tasks']));
  stop();

  // The next start, with the network cut: what was read stands, and asking again keeps it.
  useConnection.setState({ offline: true });
  const next = client();
  await restoreReadPersistence(next);
  expect(next.getQueryData(options().queryKey)).toEqual(view);
  expect(next.getQueryData(listOptions().queryKey)).toMatchObject({ pages: [listed_] });
  const observer = new QueryObserver(next, options());
  cleanup.push(observer.subscribe(() => {}));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(observer.getCurrentResult().data).toEqual(view);
  expect(asked.mock.calls.filter(([url]) => url.includes('analysis/')).length).toBe(2);
  // Once the workspace has moved on it is still shown, and wants reading again.
  receiveFullIndex(next, { ...index, rev: index.rev + 1 });
  expect(assessRead(next, readQuery(next, options().queryKey)!)).toMatchObject({ display: true, needsRead: true });
});

/** A part over its reads, as the analysis draws one. */
function Part({ kind = 'part', reads, skeleton, children }: { kind?: string; reads: PartRead<unknown>[]; skeleton: React.ReactNode;
  children: (data: readonly unknown[]) => React.ReactNode }) {
  return <ReadPart set={useReadSet(kind, reads)} skeleton={skeleton}>{children}</ReadPart>;
}

test('a part never read stands, offline, as what the list of tasks says of what it has not read, and its failure as every read says it', async () => {
  const read = { data: undefined, isPlaceholderData: false, isError: false, error: null, refetch: () => {} };
  const offline = render(<Part reads={[read]} skeleton={<i data-skeleton />}>{() => <p>drawn</p>}</Part>);
  act(() => useConnection.setState({ offline: true, state: 'reconnecting', failures: 1 }));
  await waitFor(() => expect(offline.container.querySelector('[data-read-note="absent"]')).not.toBeNull(), { timeout: OFFLINE_SHOWN_AFTER_MS + 2000 });
  expect(offline.container.querySelector('[data-skeleton]')).toBeNull();
  offline.unmount();
  act(() => useConnection.setState({ offline: false, state: 'live', failures: 0 }));
  const retry = vi.fn();
  // A part drawn from two reads (the AI's use and its finished tasks): one that failed is said, and asked again.
  const failed = render(<Part reads={[{ ...read, data: 1 }, { ...read, isError: true, error: new Error('x'), refetch: retry }]}
    skeleton={<i data-skeleton />}>{() => <p>drawn</p>}</Part>);
  expect(failed.container.querySelector('[data-read-failure]')).not.toBeNull();
  expect(failed.queryByText('drawn')).toBeNull();
  failed.unmount();
  const waiting = render(<Part reads={[{ ...read, data: 1 }, read]} skeleton={<i data-skeleton />}>{() => <p>drawn</p>}</Part>);
  // Until both have come, its own shape: nothing drawn now to be pushed down by what comes later.
  expect(waiting.container.querySelector('[data-skeleton]')).not.toBeNull();
  expect(waiting.queryByText('drawn')).toBeNull();
  waiting.unmount();
});

test("a part drawn from two reads shows one choice's set whole: the last until all of the next has come", () => {
  const answer = (data: string, placeholder = false) => ({ data, isPlaceholderData: placeholder, isError: false, error: null, refetch: () => {} });
  const draw = (reads: PartRead<unknown>[]) => <Part reads={reads} skeleton={<i data-skeleton />}>{data => <p>{data.join(' ')}</p>}</Part>;
  const view = render(draw([answer('7日のトークン'), answer('7日の終わったタスク')]));
  expect(view.getByText('7日のトークン 7日の終わったタスク')).toBeTruthy();
  // 28 days chosen: the AI's use has come, its finished tasks not yet (the 7 days' stand in for them).
  view.rerender(draw([answer('28日のトークン'), answer('7日の終わったタスク', true)]));
  expect(view.getByText('7日のトークン 7日の終わったタスク').closest('[data-answer]')!.getAttribute('data-answer')).toBe('other');
  view.rerender(draw([answer('28日のトークン'), answer('28日の終わったタスク')]));
  expect(view.getByText('28日のトークン 28日の終わったタスク').closest('[data-answer]')!.getAttribute('data-answer')).toBe('current');
  view.unmount();
});

const answer = (data: string, placeholder = false) => ({ data, isPlaceholderData: placeholder, isError: false, error: null, refetch: () => {} });
const shownAs = (view: ReturnType<typeof render>) => {
  const shown = view.container.querySelector('[data-answer]');
  return shown && { text: shown.textContent, answer: shown.getAttribute('data-answer') };
};

test('a set is whole only when every answer is for what is chosen now, wherever the person came from', () => {
  const draw = (kind: string, reads: PartRead<unknown>[]) =>
    <Part kind={kind} reads={reads} skeleton={<i data-skeleton />}>{data => <p>{data.join(' ')}</p>}</Part>;
  // The AI's use over 7 days, then the finished tasks over 28 days.
  const view = render(draw('usage', [answer('7日のトークン'), answer('7日の終わったタスク')]));
  view.rerender(draw('tasks', [answer('28日の終わったタスク')]));
  expect(shownAs(view)).toEqual({ text: '28日の終わったタスク', answer: 'current' });
  // Back to the use: its tokens for 28 days are on their way (the 7 days' stand in for them), its finished tasks have
  // come. The last whole set of the use stands, dimmed, never the 7 days' tokens beside the 28 days' tasks.
  view.rerender(draw('usage', [answer('7日のトークン', true), answer('28日の終わったタスク')]));
  expect(shownAs(view)).toEqual({ text: '7日のトークン 7日の終わったタスク', answer: 'other' });
  expect(view.queryByText(/7日のトークン 28日/)).toBeNull();
  view.rerender(draw('usage', [answer('28日のトークン'), answer('28日の終わったタスク')]));
  expect(shownAs(view)).toEqual({ text: '28日のトークン 28日の終わったタスク', answer: 'current' });
  view.unmount();
  // With no whole set of its own yet, answers for other choices are not drawn together: its shape stands.
  const fresh = render(draw('usage', [answer('7日のトークン', true), answer('28日の終わったタスク')]));
  expect(fresh.container.querySelector('[data-skeleton]')).not.toBeNull();
  expect(shownAs(fresh)).toBeNull();
  fresh.unmount();
});

test('a read that fails after a new choice is said in its place with a way to ask again, though the last set stood', async () => {
  const retry = vi.fn(), waiting = vi.fn();
  const draw = (reads: PartRead<unknown>[]) => <Part kind="usage" reads={reads} skeleton={<i data-skeleton />}>{data => <p>{data.join(' ')}</p>}</Part>;
  const view = render(draw([answer('7日のトークン'), answer('7日の終わったタスク')]));
  // 28 days chosen: the finished tasks could not be read, the tokens are still on their way.
  view.rerender(draw([{ ...answer('7日のトークン', true), refetch: waiting },
    { data: undefined, isPlaceholderData: false, isError: true, error: new Error('x'), refetch: retry }]));
  expect(view.container.querySelector('[data-read-failure]')).not.toBeNull();
  expect(shownAs(view)).toBeNull();
  act(() => { (view.getByRole('button') as HTMLButtonElement).click(); });
  expect(retry).toHaveBeenCalledTimes(1);
  // Asked again: the one on its way is asked too (its stand-in is not its answer).
  expect(waiting).toHaveBeenCalledTimes(1);
  view.rerender(draw([answer('28日のトークン'), answer('28日の終わったタスク')]));
  expect(shownAs(view)).toEqual({ text: '28日のトークン 28日の終わったタスク', answer: 'current' });
  view.unmount();
});

test('analysis queries reuse cache at the same revision, refetch immediately on remount after an away revision bump, and defer active bursts', async () => {
  const changesPayload = { head, runs: { launched: 0, recorded: 0 }, changes: [], total: 0, cursor: null };
  let taskVersion = 0;
  const asked = vi.fn(async (url: string) => {
    const path = new URL(url, 'http://fixture').pathname;
    if (path === '/api/commands/analysis/tasks') {
      taskVersion++;
      return Response.json({ ...view, counts: { value: { ...finished, finished: finished.finished + taskVersion - 1 }, previous: null } });
    }
    if (path === '/api/commands/analysis/list') return Response.json(listed_);
    if (path === '/api/commands/analysis/changes') return Response.json(changesPayload);
    throw new Error('Unexpected HTTP ' + url);
  });
  vi.stubGlobal('fetch', (url: string) => asked(String(url)));
  const qc = client();
  receiveFullIndex(qc, index);
  const changesOpts = resources.analysisChanges(index.root, { project: null, period: 'today' });

  await qc.fetchQuery(options());
  await qc.fetchInfiniteQuery(listOptions());
  await qc.fetchQuery(changesOpts);
  expect(asked).toHaveBeenCalledTimes(3);

  // 1. Same index.rev: remounting (tab/period/screen return) reuses cached data with zero extra HTTP requests.
  const obsView1 = new QueryObserver(qc, options());
  const obsChanges1 = new QueryObserver(qc, changesOpts);
  const stopView1 = obsView1.subscribe(() => {});
  const stopChanges1 = obsChanges1.subscribe(() => {});
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(obsView1.getCurrentResult().data?.counts.value.finished).toBe(4);
  expect(obsChanges1.getCurrentResult().data).toEqual(changesPayload);
  expect(asked).toHaveBeenCalledTimes(3);

  // 2. While away (unmounted), workspace index.rev advances (e.g., task approved on another screen).
  //    No background HTTP fires while inactive, and returning immediately refetches without waiting on any wall-clock timer.
  stopView1();
  stopChanges1();
  receiveFullIndex(qc, { ...index, rev: index.rev + 1 });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(asked).toHaveBeenCalledTimes(3);

  const obsView2 = new QueryObserver(qc, options());
  const stopView2 = obsView2.subscribe(() => {});
  cleanup.push(stopView2);
  await waitFor(() => expect(obsView2.getCurrentResult().data?.counts.value.finished).toBe(5));
  expect(asked).toHaveBeenCalledTimes(4);

  // 3. While active, workspace index.rev bursts mark the query invalidated without firing immediate HTTP floods
  //    (active bursts wait for useAnalysisFreshness); if the user leaves before the debounce and returns, remount refetches immediately.
  receiveFullIndex(qc, { ...index, rev: index.rev + 2 });
  receiveFullIndex(qc, { ...index, rev: index.rev + 3 });
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(asked).toHaveBeenCalledTimes(4);

  stopView2();
  const obsView3 = new QueryObserver(qc, options());
  cleanup.push(obsView3.subscribe(() => {}));
  await waitFor(() => expect(obsView3.getCurrentResult().data?.counts.value.finished).toBe(6));
  expect(asked).toHaveBeenCalledTimes(5);
});
