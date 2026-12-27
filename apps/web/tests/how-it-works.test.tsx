import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { ProjectMenu } from '../src/features/chrome/ProjectMenu';
import { howItWorksShown } from '../src/features/chrome/HowItWorks';
import { GeneralSettingsTab } from '../src/features/panels/PersonalSettingsTab';
import { queryClient } from '../src/data/query-client';
import { receiveFullIndex } from '../src/data/resources';
import { indexOf, tree, TestWorkspace } from './fixtures';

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
  fireEvent.click(card.querySelector('[data-how-to-row="roles"] button')!);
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
