import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { i18n, startI18n } from '@alpacawork/i18n';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { IndexPatchDTO, ProjectedIndexDTO } from '@alpacawork/contract/control';
import { useConnection } from '../src/data/connection';
import { useListedFiles } from '../src/data/queries';
import { observeReadProofs } from '../src/data/read-model';
import { indexKey, receiveFullIndex, receivePatch, resources } from '../src/data/resources';
import { queryClient } from '../src/data/query-client';
import { ReportBody } from '../src/features/reader/ReportBody';
import { namesOwnFiles } from '../src/domain/file-references';
import { dto, indexOf, screenData, TestWorkspace, tree } from './fixtures';

// A held files list that a live update made old says nothing of a file it lacks: its refresh failing is said as a failure.
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const emptyKeyed = { upsert: {}, remove: [] };

test('a file a held list lacks is missing only while that list is current; an old one whose refresh failed says it failed', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  observeReadProofs(client);
  receiveFullIndex(client, indexOf(tree({ tasks: [dto({ id: 'T1' })] })));
  useConnection.setState({ state: 'live', offline: false, fresh: true });
  let busy = false;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    const sourcePv = client.getQueryData<ProjectedIndexDTO>(indexKey)!.sourcePv;
    return busy ? new Response(JSON.stringify({ error: { code: 'unavailable', message: 'busy' } }), { status: 503, headers: { 'content-type': 'application/json' } })
      : new Response(JSON.stringify({ generation: 'a', sourcePv, files: [] }), { headers: { 'content-type': 'application/json' } });
  });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useListedFiles('/fixture', [{ owner: 'T1', path: 'work/new.md', enabled: true }]), { wrapper });
  await waitFor(() => expect(result.current[0]?.state).toBe('missing'));
  // The file is written: the index raises T1's files, and the list's refresh is refused.
  busy = true;
  const index = client.getQueryData<ProjectedIndexDTO>(indexKey)!, pv = index.sourcePv + 1;
  receivePatch(client, { rev: index.rev + 1, generation: index.generation, sourcePv: pv, tasks: { upsert: [], remove: [] },
    placements: { upsert: [], remove: [] }, runs: { upsert: [], remove: [] }, home: { upsert: [], remove: [] }, workingTurns: emptyKeyed,
    counts: { closed: emptyKeyed, home: emptyKeyed, tasks: emptyKeyed, children: emptyKeyed },
    requiredPv: { view: emptyKeyed, files: { upsert: { T1: pv }, remove: [] }, history: emptyKeyed, page: emptyKeyed, timeline: emptyKeyed, search: emptyKeyed },
    meta: {} } as unknown as IndexPatchDTO);
  await waitFor(() => expect(result.current[0]?.state).toBe('failed'));
  client.clear();
});

// Words whose drawing no list of T2's folder changes: a pull request's link, a bare web address, a heading of the
// same text, another Task's file.
const WITHOUT_FILES = "All checks passed. See [the pull request](https://github.com/example/repo/pull/1), "
  + "https://example.com/build/7, [the summary](#summary) and tasks/T1/work/plan.md.";

test("only words that name a file of the child's own folder are drawn by its files", () => {
  const scope = { task: 'T2', root: '/home/me/ws', origin: 'http://localhost' };
  expect(namesOwnFiles(WITHOUT_FILES, scope)).toBe(false);
  for (const text of ['Wrote `work/note.md`.', 'See [the note](work/note.md).', '![diff](diffs/x.diff)', 'Read /home/me/ws/tasks/T2/work/note.md.'])
    expect(namesOwnFiles(text, scope), text).toBe(true);
});

test("a child's report that names no file is drawn without its folder's files, read or not", async () => {
  await startI18n();
  const value = tree({ tasks: [dto({ id: 'T1' }), dto({ id: 'T2', parentId: 'T1' })] });
  const data = screenData(value);
  const seeded = { ...data, seed: () => { data.seed(); queryClient.removeQueries({ queryKey: resources.taskFiles(value.root, 'T2').queryKey }); } };
  const asked = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(JSON.stringify({ error: { code: 'unavailable', message: 'busy' } }), { status: 503, headers: { 'content-type': 'application/json' } }));
  const view = render(<I18nextProvider i18n={i18n}><TestWorkspace data={seeded}>
    <ReportBody text={WITHOUT_FILES} sourceTaskId="T2" parentTask={{ id: 'T1', title: 'Parent', files: [] }} onFollow={() => {}} />
  </TestWorkspace></I18nextProvider>);
  await waitFor(() => expect(view.getByText(/All checks passed\./)).toBeTruthy());
  expect(asked.mock.calls.filter(([url]) => String(url).includes('/api/task/files'))).toEqual([]);
  queryClient.clear();
});
