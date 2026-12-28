import { notify } from '../src/lib/notify';
import { useDirectWriteRecovery } from '../src/features/reader/recovery';
import { Toaster } from '../src/components/ui/toaster';
import { seedPersonal } from './read-fixtures';
import { beforeAll, beforeEach, afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { defaultSettings, personalSettings } from '@alpacawork/contract';
import { GeneralSettingsTab, NotificationSettingsTab } from '../src/features/panels/PersonalSettingsTab';
import { usePersonalSettings, visibleSettingValue } from '../src/data/personal-settings';
import { intentKey, useWriteIntentStore } from '../src/data/write-intent';
import { useConnection } from '../src/data/connection';
import { queryClient } from '../src/data/query-client';
import { receiveFullIndex, resources, startRequiredReadSession } from '../src/data/resources';
import { indexOf, tree } from './fixtures';
import { TestWorkspace } from './fixtures';
import { problemResponse } from "./problem";
import { scopedServer } from "./scoped-fixture";

beforeAll(() => startI18n());
beforeEach(() => { queryClient.clear(); receiveFullIndex(queryClient, indexOf(tree())); useConnection.setState({ state: 'live', offline: false }); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); usePersonalSettings.setState(usePersonalSettings.getInitialState(), true); useWriteIntentStore.setState({ entries: {}, unavailable: false }); });

test('a personal setting uses the common durable send state while its answer is pending', async () => {
  const values = defaultSettings();
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values, revision: 'r1' });
  let answer!: (response: Response) => void;
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(resolve => { answer = resolve; }));
  const save = usePersonalSettings.getState().save('theme', 'dark');
  expect(useWriteIntentStore.getState().entries[intentKey('/fixture', 'personal-setting:theme', null)]).toMatchObject({
    status: 'pending', payload: { key: 'theme', value: 'dark', expectedRevision: 'r1' },
  });
  answer(new Response(JSON.stringify({ values: { ...values, theme: 'dark' }, revision: 'r2' })));
  expect(await save).toBe(true);
});

test('every registered label, hint and choice has English and Japanese translations', async () => {
  await i18n.loadLanguages(['en', 'ja']);
  for (const definition of personalSettings) {
    for (const key of [definition.labelKey, 'helpKey' in definition ? definition.helpKey : undefined,
      ...('options' in definition ? definition.options.map((option) => 'labelKey' in option ? option.labelKey : undefined) : [])]) {
      if (!key) continue;
      expect(i18n.exists(key, { lng: 'ja', ns: 'panels', fallbackLng: false }), key).toBe(true);
      expect(i18n.exists(key, { lng: 'en', ns: 'panels', fallbackLng: false }), key).toBe(true);
    }
  }
});

test('task notification switches show what applies to every project and save the chosen state', async () => {
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values: defaultSettings(), revision: 'r1' });
  const server = scopedServer();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => server.reply(url, init) ?? problemResponse('unavailable'));
  render(<TestWorkspace><NotificationSettingsTab /></TestWorkspace>);
  const done = await screen.findByRole('switch', { name: 'When a task is done' });
  expect(screen.getByRole('switch', { name: 'When a task is awaiting review' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('switch', { name: 'When a task asks you a question' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('switch', { name: 'When a task is stopped' }).getAttribute('aria-checked')).toBe('true');
  expect(done.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(done);
  await waitFor(() => expect(server.sets).toEqual([{ expectedRevision: 0, values: { 'push.done': true } }]));
  await waitFor(() => expect(screen.getByRole('switch', { name: 'When a task is done' }).getAttribute('aria-checked')).toBe('true'));
  // The next change is sent against the revision the first save answered.
  await waitFor(() => expect((screen.getByRole('switch', { name: 'When a task is stopped' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('switch', { name: 'When a task is stopped' }));
  await waitFor(() => expect(server.sets[1]).toEqual({ expectedRevision: 1, values: { 'push.stopped': false } }));
});

test('a different setting changed elsewhere is rebased once; the same setting is kept for review', async () => {
  const values = defaultSettings();
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values, revision: 'r1' });
  let posts = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url).endsWith('/settings/set')) {
      posts++;
      if (posts === 1) return problemResponse('conflict');
      const input = JSON.parse(String(init?.body));
      expect(input.expectedRevision).toBe('r2');
      return new Response(JSON.stringify({ values: { ...values, language: 'ja', theme: 'dark' }, revision: 'r3' }));
    }
    return new Response(JSON.stringify({ values: { ...values, language: 'ja' }, revision: 'r2' }));
  });
  expect(await usePersonalSettings.getState().save('theme', 'dark')).toBe(true);
  expect(posts).toBe(2);
  expect(usePersonalSettings.getState().values).toMatchObject({ language: 'ja', theme: 'dark' });
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values, revision: 'r1' });
  vi.restoreAllMocks();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => String(url).endsWith('/settings/set')
    ? problemResponse('conflict')
    : new Response(JSON.stringify({ values: { ...values, theme: 'light' }, revision: 'r2' })));
  expect(await usePersonalSettings.getState().save('theme', 'dark')).toBe(false);
  expect(useWriteIntentStore.getState().entries[intentKey('/fixture', 'personal-setting:theme', null)]?.status).toBe('conflict');
  expect(usePersonalSettings.getState().values.theme).toBe('light');
});

test('a late response cannot roll back a newer read of another setting', async () => {
  const values = defaultSettings();
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values, revision: 'r1' });
  let release!: (response: Response) => void;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => String(url).endsWith('/settings/set')
    ? new Promise<Response>((resolve) => { release = resolve; })
    : new Response(JSON.stringify({ values: { ...values, theme: 'dark', 'push.quiet': true }, revision: 'r3' })));
  const save = usePersonalSettings.getState().save('theme', 'dark');
  await usePersonalSettings.getState().load('/fixture', true);
  expect(usePersonalSettings.getState().revision).toBe('r3');
  release(new Response(JSON.stringify({ values: { ...values, theme: 'dark' }, revision: 'r2' })));
  expect(await save).toBe(true);
  expect(usePersonalSettings.getState().values).toMatchObject({ theme: 'dark', 'push.quiet': true });
  expect(usePersonalSettings.getState().revision).toBe('r3');
});

test('an uncertain response is checked against the server before claiming success', async () => {
  const values = defaultSettings();
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values, revision: 'r1' });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => String(url).endsWith('/settings/set')
    ? problemResponse('unavailable')
    : new Response(JSON.stringify({ values: { ...values, theme: 'dark' }, revision: 'r2' })));
  expect(await usePersonalSettings.getState().save('theme', 'dark')).toBe(true);
  expect(useWriteIntentStore.getState().entries[intentKey('/fixture', 'personal-setting:theme', null)]?.status).toBe('confirmed');
  expect(usePersonalSettings.getState().values.theme).toBe('dark');
  vi.restoreAllMocks();
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values, revision: 'r1' });
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
  expect(await usePersonalSettings.getState().save('theme', 'dark')).toBe(false);
  expect(useWriteIntentStore.getState().entries[intentKey('/fixture', 'personal-setting:theme', null)]?.status).toBe('unconfirmed');
});

for (const outcome of ['saved', 'changed elsewhere'] as const)
test(`an undelivered change can be checked after reopening settings: ${outcome}`, async () => {
  const values = defaultSettings();
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values, revision: 'r1' });
  let attempts = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    if (!String(url).endsWith('/settings/set')) return Response.json({ values, revision: 'r1' });
    if (++attempts === 1) return problemResponse('unavailable');
    return outcome === 'saved' ? Response.json({ values: { ...values, theme: 'dark' }, revision: 'r2' }) : problemResponse('conflict');
  });
  function Settings() {
    useDirectWriteRecovery();
    return <><GeneralSettingsTab /><Toaster /></>;
  }
  render(<TestWorkspace><Settings /></TestWorkspace>);
  const dark = () => screen.getByRole('radio', { name: 'Dark' }) as HTMLInputElement;
  const row = () => within(dark().closest('[data-slot="setting-row"]') as HTMLElement);
  fireEvent.click(dark());
  await screen.findByRole('button', { name: 'Check' });
  expect(row().queryByRole('button', { name: 'Check' })).toBeNull();
  let uncover!: () => void;
  act(() => { uncover = notify.cover(document); });
  try {
    const check = screen.getByRole('button', { name: 'Check' });
    if (outcome === 'saved') {
      fireEvent.click(check);
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'Close notification' }));
      expect(dark().disabled).toBe(true);
      fireEvent.click(row().getByRole('button', { name: 'Check' }));
    }
    expect(screen.getByText(i18n.t('forms:draft.checking'))).toBeTruthy();
  } finally { act(uncover); }
  await waitFor(() => expect(dark().disabled).toBe(false));
  expect(attempts).toBe(2);
  expect(await screen.findByText(outcome === 'saved' ? 'Theme: confirmed the operation is complete.' : i18n.t('panels:settings.personal.issue.conflict'))).toBeTruthy();
});

test('a saved pick stays shown until a read newer than the one it was saved from arrives', () => {
  const values = { ...defaultSettings(), theme: 'light' };
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values, revision: 'r1' });
  useWriteIntentStore.setState({ entries: { [intentKey('/fixture', 'personal-setting:theme', null)]: {
    status: 'confirmed', operationId: 'op1', transport: 'receipt', payload: { key: 'theme', value: 'dark', expectedRevision: 'r1' },
    attempt: 'a1', at: new Date().toISOString() } } });
  expect(visibleSettingValue('theme', usePersonalSettings.getState())).toBe('dark');
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values, revision: 'r3' });
  expect(visibleSettingValue('theme', usePersonalSettings.getState())).toBe('light');
});

test('the theme stays choosable while its save is on the way, as in setup', () => {
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values: defaultSettings(), revision: 'r1' });
  useWriteIntentStore.setState({ entries: { [intentKey('/fixture', 'personal-setting:theme', null)]: {
    status: 'pending', operationId: 'op1', transport: 'receipt', payload: { key: 'theme', value: 'dark', expectedRevision: 'r1' },
    attempt: 'attempt1', at: new Date().toISOString(),
  } } });
  render(<TestWorkspace><GeneralSettingsTab /></TestWorkspace>);
  expect(within(screen.getByRole('radiogroup', { name: 'Theme' })).getAllByRole('radio').some(radio => (radio as HTMLInputElement).disabled)).toBe(false);
});

test('a switch shows the pick while it saves, stays usable and adds no line', () => {
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values: { ...defaultSettings(), 'push.quiet': false }, revision: 'r1' });
  useWriteIntentStore.setState({ entries: { [intentKey('/fixture', 'personal-setting:push.quiet', null)]: {
    status: 'pending', operationId: 'op1', transport: 'receipt', payload: { key: 'push.quiet', value: true, expectedRevision: 'r1' },
    attempt: 'attempt1', at: new Date().toISOString(),
  } } });
  render(<TestWorkspace><NotificationSettingsTab /></TestWorkspace>);
  const quiet = screen.getByRole('switch', { name: 'Daily quiet hours' }) as HTMLButtonElement;
  expect(quiet.getAttribute('aria-checked')).toBe('true');
  expect(quiet.disabled).toBe(false);
  expect(within(quiet.closest('[data-slot="setting-row"]') as HTMLElement).queryByRole('status')).toBeNull();
});

test('initial settings GET applies its admitted language when the Query itself advances revision', async () => {
  const language = 'pt-BR';
  await i18n.changeLanguage('ja');
  const index = indexOf(tree());
  receiveFullIndex(queryClient, { ...index, person: { ...index.person, settings: 'initial-language' } });
  const values = { ...defaultSettings(), language };
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ values, revision: 'initial-language' }));
  try {
    await usePersonalSettings.getState().load('/fixture');
    await waitFor(() => expect(i18n.language).toBe(language));
    expect(usePersonalSettings.getState().values).toEqual(values);
    expect(queryClient.getQueryData(resources.personalSettings('/fixture').queryKey)).toEqual({ values, revision: 'initial-language' });
    expect(fetcher.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
  } finally { await i18n.changeLanguage('en'); }
});

test('required-read observer applies an admitted language after proof publication without calling load', async () => {
  const language = 'ja';
  await i18n.changeLanguage('en');
  const index = indexOf(tree());
  receiveFullIndex(queryClient, { ...index, person: { ...index.person, settings: 'observer-language' } });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => Response.json(String(url).includes('settings/get')
    ? { values: { ...defaultSettings(), language }, revision: 'observer-language' }
    : { state: null, revision: index.person.notices }));
  const stop = startRequiredReadSession(queryClient);
  try {
    await waitFor(() => expect(usePersonalSettings.getState().values.language).toBe(language));
    await waitFor(() => expect(i18n.language).toBe(language));
  } finally { stop(); await i18n.changeLanguage('en'); }
});

test('the workspace-wide automation review asks for a reason before it is saved, and a limit is saved as its box is left', async () => {
  seedPersonal({ root: '/fixture', status: 'ready', fresh: true, values: defaultSettings(), revision: 'r1' });
  const server = scopedServer();
  let releaseGet!: () => void, refuseSet = false;
  const getGate = new Promise<void>(resolve => { releaseGet = resolve; });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url).includes('/api/commands/scoped-settings/get')) await getGate;
    if (refuseSet && String(url).includes('/api/commands/scoped-settings/set')) return problemResponse('conflict');
    return server.reply(url, init) ?? problemResponse('unavailable');
  });
  render(<TestWorkspace><GeneralSettingsTab /></TestWorkspace>);
  expect(document.querySelector('[data-global-automation-approval]')).toBeNull();
  releaseGet();
  const control = await waitFor(() => {
    const toggle = document.querySelector<HTMLButtonElement>('[data-global-automation-approval="auto"] [role="switch"]');
    expect(toggle?.disabled).toBe(false);
    expect(toggle?.getAttribute('aria-checked')).toBe('false');
    return toggle!;
  });
  fireEvent.click(control);
  const dialog = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-global-automation-approval-confirm="manual"]');
    expect(el).not.toBeNull();
    return el!;
  });
  expect(server.sets).toHaveLength(0);
  fireEvent.change(dialog.querySelector<HTMLInputElement>('input[data-change-reason-input]')!, { target: { value: '  Check every edit  ' } });
  fireEvent.click(dialog.querySelector<HTMLButtonElement>('[data-global-automation-approval-confirm-yes]')!);
  await waitFor(() => expect(document.querySelector('[data-global-automation-approval="manual"]')).not.toBeNull());
  expect(server.sets).toEqual([{ expectedRevision: 0, values: { 'automations.edit_approval': 'manual' }, reason: 'Check every edit' }]);

  const limit = () => document.querySelector<HTMLInputElement>('[data-workspace-limit="limits.automatic_per_placement"]')!;
  await waitFor(() => expect(limit().disabled).toBe(false));
  expect(limit().value).toBe('20');
  // What cannot be read is not sent, and the row says so.
  fireEvent.change(limit(), { target: { value: '1.5' } });
  fireEvent.blur(limit());
  expect(await screen.findByText('Enter a whole number of at least 0 (not saved)')).toBeTruthy();
  expect(server.sets).toHaveLength(1);
  fireEvent.change(limit(), { target: { value: '0' } });
  fireEvent.blur(limit());
  await waitFor(() => expect(server.sets[1]).toEqual({ expectedRevision: 1, values: { 'limits.automatic_per_placement': 0 } }));
  await waitFor(() => expect(limit().value).toBe('0'));
  // A refused save keeps the box, what was typed in it and the focus, and the row says it is not saved.
  const box = limit();
  box.focus();
  refuseSet = true;
  fireEvent.change(box, { target: { value: '7' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(await screen.findByText(/\(not saved\)/)).toBeTruthy();
  expect(limit()).toBe(box);
  expect(box.value).toBe('7');
  expect(document.activeElement).toBe(box);
  refuseSet = false;
  fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(server.sets[2]).toEqual({ expectedRevision: 2, values: { 'limits.automatic_per_placement': 7 } }));
  // A value changed elsewhere meanwhile is never replaced unseen: leaving the box sends nothing until it is read.
  await waitFor(() => expect(box.readOnly).toBe(false));
  server.reply('/api/commands/scoped-settings/set', { body: JSON.stringify({ expectedRevision: 3, values: { 'limits.automatic_per_placement': 5 } }) });
  fireEvent.change(box, { target: { value: '9' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(await screen.findByText(/changed to "5 requests" while you were editing/)).toBeTruthy();
  fireEvent.blur(box);
  expect([box.value, server.sets.length]).toEqual(['9', 4]);
  fireEvent.click(screen.getByRole('button', { name: 'Load the latest' }));
  expect([box.value, document.activeElement === box]).toEqual(['5', true]);
  fireEvent.change(box, { target: { value: '9' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(server.sets[4]).toEqual({ expectedRevision: 4, values: { 'limits.automatic_per_placement': 9 } }));
});
