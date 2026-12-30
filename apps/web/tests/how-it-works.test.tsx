import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { ProjectMenu } from '../src/features/chrome/ProjectMenu';
import { howItWorksShown } from '../src/features/chrome/HowItWorks';
import { GeneralSettingsTab } from '../src/features/panels/PersonalSettingsTab';
import { queryClient } from '../src/data/query-client';
import { receiveFullIndex } from '../src/data/resources';
import { SAMPLE_PROJECT_NAME } from '@alpacawork/contract';
import { GUIDES } from '../src/features/guide/guides';
import { NextSteps } from '../src/features/guide/learn';
import { guideStage } from '../src/features/guide/guide-state';
import { useDialogStore } from '../src/state/dialog-store';
import { indexOf, project, screenData, tree, TestWorkspace } from './fixtures';

beforeAll(() => startI18n());
beforeEach(() => { queryClient.clear(); receiveFullIndex(queryClient, indexOf(tree())); });
afterEach(() => { cleanup(); howItWorksShown.set(true); });

test('the card hides its own menu row, which stays hidden until settings shows it again', async () => {
  const t = i18n.getFixedT('en');
  render(<TestWorkspace><ProjectMenu /><GeneralSettingsTab /></TestWorkspace>);
  const menu = document.querySelector('[data-project-trigger]')!;
  const row = () => document.querySelector('[data-bar-menu-how-it-works]');
  fireEvent.click(menu);
  fireEvent.click(row()!);
  const card = await screen.findByRole('dialog', { name: t('chrome:howItWorks.button') });
  fireEvent.click(card.querySelector('[data-how-to-more="roles"]')!);
  expect(card.textContent).toContain(t('chrome:howItWorks.owner'));
  fireEvent.click(screen.getByRole('button', { name: t('chrome:howItWorks.back') }));
  fireEvent.click(screen.getByRole('button', { name: t('chrome:howItWorks.hide') }));
  fireEvent.click(menu);
  expect(row()).toBeNull();
  fireEvent.click(menu);
  expect(howItWorksShown.get()).toBe(false);
  const settingsSwitch = screen.getByRole('switch', { name: t('panels:settings.personal.howItWorks') });
  expect(settingsSwitch.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(settingsSwitch);
  fireEvent.click(menu);
  expect(row()).not.toBeNull();
});

test('the card leads to the same next step as the empty screen does: the one after the last cleared, not one passed over', async () => {
  const cleared = ['snippet', 'checks'].map(id => guideStage(GUIDES.find(guide => guide.id === id)!));
  for (const stage of cleared) stage.set({ stage: 'done', read: true });
  try {
    render(<TestWorkspace data={screenData(tree({ tasks: [project({ id: 'P100', title: SAMPLE_PROJECT_NAME })] }))}><ProjectMenu /><NextSteps /></TestWorkspace>);
    expect(document.querySelector('[data-next-steps] [data-next-own]')).not.toBeNull();
    fireEvent.click(document.querySelector('[data-project-trigger]')!);
    fireEvent.click(document.querySelector('[data-bar-menu-how-it-works]')!);
    const card = await screen.findByRole('dialog', { name: i18n.getFixedT('en')('chrome:howItWorks.button') });
    const offered = document.querySelector('[data-next-steps] [data-how-to-row]')!, leading = offered.querySelector('[data-how-to-action]')!.className;
    const led = [...card.querySelectorAll('[data-how-to-row]')].filter(each => each.querySelector('[data-how-to-action]')!.className === leading);
    expect([offered, ...led].map(each => each.getAttribute('data-how-to-row'))).toEqual(['model', 'model']);
  } finally { for (const stage of cleared) stage.set(null); }
});

test('taking what was tried to a project of their own asks for it, or first makes one where the sample is the only one', async () => {
  const t = i18n.getFixedT('en');
  guideStage(GUIDES.find(guide => guide.id === 'policy')!).set({ stage: 'done', read: true });
  const openProject = vi.fn();
  useDialogStore.setState({ openProject });
  const press = async (titles: string[]) => {
    const data = screenData(tree({ tasks: titles.map((title, index) => project({ id: `P${index + 1}00`, title })) }));
    const { unmount } = render(<TestWorkspace data={data}><ProjectMenu /></TestWorkspace>);
    fireEvent.click(document.querySelector('[data-project-trigger]')!);
    fireEvent.click(document.querySelector('[data-bar-menu-how-it-works]')!);
    const card = await screen.findByRole('dialog', { name: t('chrome:howItWorks.button') });
    fireEvent.click(card.querySelector('[data-how-to-more="own"]')!);
    unmount();
    return openProject.mock.calls.splice(0).length;
  };
  try {
    expect(await press([SAMPLE_PROJECT_NAME])).toBe(1);
    expect(await press([SAMPLE_PROJECT_NAME, 'Mine'])).toBe(0);
  } finally {
    guideStage(GUIDES.find(guide => guide.id === 'policy')!).set(null);
    useDialogStore.setState(useDialogStore.getInitialState());
  }
});
