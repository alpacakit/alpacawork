import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { RailSettingsControl } from '../src/features/inbox/TenantRail';
import { howItWorksShown } from '../src/features/chrome/HowItWorks';
import { GeneralSettingsTab } from '../src/features/panels/PersonalSettingsTab';
import { queryClient } from '../src/data/query-client';
import { receiveFullIndex } from '../src/data/resources';
import { indexOf, tree, TestWorkspace } from './fixtures';

beforeAll(() => startI18n());
beforeEach(() => { queryClient.clear(); receiveFullIndex(queryClient, indexOf(tree())); });
afterEach(() => { cleanup(); howItWorksShown.set(true); });

test('the card hides its own button, which stays hidden until settings shows it again', async () => {
  const t = i18n.getFixedT('en');
  render(<TestWorkspace><RailSettingsControl /><GeneralSettingsTab /></TestWorkspace>);
  const gear = document.querySelector('[data-inbox-settings]')!;
  fireEvent.click(gear);
  fireEvent.click(screen.getByText(t('ui:inbox.howItWorks')));
  const card = await screen.findByRole('dialog', { name: t('chrome:howItWorks.title') });
  expect(card.textContent).toContain(t('chrome:howItWorks.owner'));
  fireEvent.click(screen.getByRole('button', { name: t('chrome:howItWorks.hide') }));
  fireEvent.click(gear);
  expect(screen.queryByText(t('ui:inbox.howItWorks'))).toBeNull();
  fireEvent.click(gear);
  expect(howItWorksShown.get()).toBe(false);
  const settingsSwitch = screen.getByRole('switch', { name: t('panels:settings.personal.howItWorks') });
  expect(settingsSwitch.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(settingsSwitch);
  fireEvent.click(gear);
  screen.getByText(t('ui:inbox.howItWorks'));
});
