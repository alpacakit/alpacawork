import { beforeAll,beforeEach,afterEach,expect,test,vi } from 'vitest';
import { act,cleanup,fireEvent,render,waitFor } from '@testing-library/react';
import { startI18n } from '@alpacawork/i18n';
import { queryClient } from '../src/data/query-client';
import { useConnection } from '../src/data/connection';
import { useUrlBootstrap } from '../src/state/bootstrap';
import { useViewStore } from '../src/state/view-store';
import { ProjectMenu } from '../src/features/chrome/ProjectMenu';
import { TestWorkspace,screenData,tree,dto,homeFixture,project,viewsOf } from './fixtures';
import { useConversation } from '../src/features/coordinator/coordinator';
import { SERVED, setConversationState, snapshotJson, type FixtureTurn } from './conversation-fixture';
import { fakeNavigation,sessionHistory } from './navigation-fake';
import { jsonAnswer } from './receipt-fixture';
import { refusal } from './forms-fixture';

const storage = 'alpacawork.navigation.v2';
const source = () => tree({ tasks: [project(), project({ id: 'P200', title: 'Second project' }), dto({ id: 'T111' })] });
function Bootstrap() { useUrlBootstrap(); return <ProjectMenu />; }
function mount(value = source()) { return render(<TestWorkspace data={screenData(value)}><Bootstrap /></TestWorkspace>); }
const saved = () => JSON.parse(localStorage.getItem(storage)!);
const seed = (search: string, root = '/fixture') => localStorage.setItem(storage, JSON.stringify({ root, search }));
const selected = () => useViewStore.getState().project;
beforeAll(() => startI18n());
beforeEach(() => {
  queryClient.clear(); localStorage.clear(); history.replaceState(null, '', '/');
  useViewStore.setState(useViewStore.getInitialState());
  useConnection.setState({ state: 'live', offline: false, fresh: true, writable: true });
  sessionHistory(); fakeNavigation();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => jsonAnswer(viewsOf(source()).find(view => String(url).includes(view.task.id))));
});
afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test('menu selection and All persist through a new launch', async () => {
  const first = mount();
  fireEvent.click(document.querySelector('[data-project-trigger]')!);
  fireEvent.click(document.querySelector('[data-project-item="P200"]')!);
  expect(new URLSearchParams(saved().search).get('project')).toBe('P200');
  first.unmount(); history.replaceState(null, '', '/'); useViewStore.setState(useViewStore.getInitialState());
  const second = mount();
  await waitFor(() => expect(selected()).toBe('P200'));
  fireEvent.click(document.querySelector('[data-project-trigger]')!);
  expect(document.querySelector('[data-project-item="P200"]')?.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(document.querySelector('[data-project-item="all"]')!);
  expect(new URLSearchParams(saved().search).has('project')).toBe(false);
  second.unmount(); history.replaceState(null, '', '/'); useViewStore.setState(useViewStore.getInitialState());
  mount(); await waitFor(() => expect(selected()).toBeNull());
});

test.each(['archived', 'missing'] as const)('a %s saved project falls back to All', async lifecycle => {
  seed('project=P200');
  mount(tree({ tasks: [project(), ...(lifecycle === 'missing' ? [] : [project({ id: 'P200', lifecycle })])] }));
  await waitFor(() => expect(saved().search).toBe(''));
  expect(selected()).toBeNull();
});

test.each(['/?project=P100', '/?q=explicit', '/?task=T111'])('explicit navigation %s takes priority over the saved project', async launch => {
  seed('project=P200'); history.replaceState(null, '', launch); mount();
  await waitFor(() => expect(selected()).toBe(launch.includes('project=') ? 'P100' : null));
  expect(location.search).toContain(launch.slice(2));
});

test('an unavailable saved reader keeps its accepted active project', async () => {
  seed('project=P200&task=T999'); vi.mocked(fetch).mockImplementation(async url => String(url).includes('T999')
    ? refusal(404) : jsonAnswer(viewsOf(source()).find(view => String(url).includes(view.task.id)))); mount();
  await waitFor(() => expect(selected()).toBe('P200'));
  expect(useViewStore.getState().reader.open).toBe(false);
  expect(saved().search).toBe('project=P200');
});

test('a foreign saved project cannot enter an options-only launch', () => {
  seed('project=P200', '/other'); history.replaceState(null, '', '/?agent=1'); mount();
  expect(selected()).toBeNull(); expect(saved().root).toBe('/fixture');
});

test('a stale listed project refused by the server cannot restore', async () => {
  seed('project=P200'); history.replaceState(null, '', '/');
  vi.mocked(fetch).mockImplementation(async () => refusal(404)); mount();
  await waitFor(() => expect(saved().search).toBe(''));
  expect(selected()).toBeNull();
});

test('a reload of an existing All history entry does not adopt a different tab’s saved project', () => {
  seed('project=P200'); history.replaceState({ alpacaworkNavigation: 1 }, '', '/?agent=1'); mount();
  expect(selected()).toBeNull(); expect(saved().search).toBe('');
});

test('choosing a project while a URL task is unresolved saves the project without the unverified task', async () => {
  history.replaceState(null, '', '/?task=T999'); vi.mocked(fetch).mockImplementation(() => new Promise(() => {})); mount();
  act(() => useViewStore.getState().setProject('P200'));
  expect(saved().search).toBe('project=P200');
});

test('opening new work from In progress, while its message is still being handled, keeps the list it stands over', async () => {
  const value = tree({ tasks: [project(), dto({ id: 'T111' })], home: homeFixture([{ taskId: 'T111', section: 'todo' }]) });
  const data = screenData(value);
  for (const task of data.tasks) if (task.id === 'T111') task.createdByMessage = 'm1';
  const turn: FixtureTurn = { id: 'm1', ask: 'make it', at: '2026-11-01T00:00:00Z', status: 'running', result: null, answer: null, answeredAt: null, seen: true, error: null, waiting: false, attachments: [] };
  vi.mocked(fetch).mockImplementation(async url => String(url).includes('coordinator')
    ? new Response(snapshotJson(useConversation.getState().conversation)) : jsonAnswer(viewsOf(value).find(view => String(url).includes(view.task.id))));
  const open = async (turns: FixtureTurn[]) => {
    setConversationState({ conversation: { id: 'c1', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: turns.length > 0, turns } });
    const { unmount } = render(<TestWorkspace data={data}><Bootstrap /></TestWorkspace>);
    await waitFor(() => expect(useViewStore.getState().navigationReady).toBe(true));
    act(() => useViewStore.getState().openTask('T111', { reader: true }));
    await waitFor(() => expect(location.search).toContain('task=T111'));
    const { list } = useViewStore.getState();
    unmount(); history.replaceState(null, '', '/'); useViewStore.setState(useViewStore.getInitialState());
    return list;
  };
  expect(await open([])).toBe('other');
  expect(await open([turn])).toBe('inbox');
});
