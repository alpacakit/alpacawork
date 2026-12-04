import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { HowItWorksButton, howItWorksShown } from '../src/features/chrome/HowItWorks';
import { GeneralSettingsTab } from '../src/features/panels/PersonalSettingsTab';
import { queryClient } from '../src/data/query-client';
import { receiveFullIndex } from '../src/data/resources';
import { indexOf, tree, TestWorkspace } from './fixtures';

beforeAll(() => startI18n());
beforeEach(() => { queryClient.clear(); receiveFullIndex(queryClient, indexOf(tree())); });
afterEach(() => { cleanup(); howItWorksShown.set(true); });

test('the card hides its own button, which stays hidden until settings shows it again', () => {
  const t = i18n.getFixedT('en');
  render(<TestWorkspace><HowItWorksButton /><GeneralSettingsTab /></TestWorkspace>);
  fireEvent.click(screen.getByRole('button', { name: t('chrome:howItWorks.button') }));
  const card = screen.getByRole('dialog', { name: t('chrome:howItWorks.title') });
  expect(card.textContent).toContain(t('chrome:howItWorks.owner'));
  fireEvent.click(screen.getByRole('button', { name: t('chrome:howItWorks.hide') }));
  expect(screen.queryByRole('button', { name: t('chrome:howItWorks.button') })).toBeNull();
  expect(howItWorksShown.get()).toBe(false);
  const settingsSwitch = screen.getByRole('switch', { name: t('panels:settings.personal.howItWorks') });
  expect(settingsSwitch.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(settingsSwitch);
  screen.getByRole('button', { name: t('chrome:howItWorks.button') });
});
