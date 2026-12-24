import { beforeAll, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { CrashBoundary } from '../src/features/shell/CrashBoundary';

beforeAll(async () => { startI18n(); await i18n.changeLanguage('en'); });

test('an error while drawing leaves a reload and the error, not a blank page', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const Broken = () => { throw new TypeError('cannot draw this'); };
  render(<CrashBoundary><Broken /></CrashBoundary>);
  expect(screen.getByRole('button', { name: i18n.t('lazy.reloadAction') })).toBeTruthy();
  expect(screen.getByText(/TypeError: cannot draw this/)).toBeTruthy();
});
