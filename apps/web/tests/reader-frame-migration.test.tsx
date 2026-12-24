/** DOM ownership of reader controls; real sizing, touch and History remain in E2E. */
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { Reader } from '../src/features/reader/Reader';
import { useViewStore } from '../src/state/view-store';
import { queryClient } from '../src/data/query-client';
import { TestWorkspace, narrowScreen } from './fixtures';

beforeAll(async () => { await startI18n(); await i18n.changeLanguage('en'); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); queryClient.clear(); useViewStore.setState(useViewStore.getInitialState()); });
for (const mode of ['embedded', 'sheet'] as const) test(`a ${mode} reader waiting for its task keeps its frame controls`, () => {
  const narrow = narrowScreen(mode === 'sheet');
  try {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    useViewStore.setState({ selected: null, reader: { ...useViewStore.getInitialState().reader, open: true, address: 'T999' } });
    render(<TestWorkspace><Reader mode={mode} /></TestWorkspace>);
    expect(document.querySelector('[data-reader-awaiting="T999"]')).toBeTruthy();
    expect(document.querySelectorAll('[data-reader-grow]')).toHaveLength(mode === 'sheet' ? 1 : 0);
  } finally { narrow.restore(); }
});
