import { Fragment, StrictMode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Reader, type ReaderMode } from '../src/features/reader/Reader';
import { navigate } from '../src/lib/history';
import { openScreenLink, useUrlBootstrap } from '../src/state/bootstrap';
import { closeInput, openInput } from '../src/state/open-input';
import { readerStartsWithHeading, useViewStore } from '../src/state/view-store';
import { dto, historyFixture, TestWorkspace, narrowScreen, screenData, tree } from './fixtures';
import { setupForms } from './forms-fixture';
import { fakeNavigation, sessionHistory } from './navigation-fake';

setupForms();
afterEach(() => vi.unstubAllGlobals());
function Bootstrap() { useUrlBootstrap(); return null; }
function mount(mode: ReaderMode, search = '?agent=1', Wrapper: typeof StrictMode | typeof Fragment = Fragment, data = screenData(tree())) {
  localStorage.removeItem('alpacawork.navigation.v2');
  history.replaceState(null, '', `/${search}`); sessionHistory(); fakeNavigation();
  render(<Wrapper><TestWorkspace data={data}><Bootstrap />
    <input aria-label="Next task" autoFocus />
    <button onClick={() => useViewStore.getState().openReader('T1')}>Open task</button>
    <Reader mode={mode} />
  </TestWorkspace></Wrapper>);
  return screen.getByRole('textbox', { name: 'Next task' }) as HTMLInputElement;
}
const title = () => document.querySelector('h2[data-reader-title="T1"]');
const body = () => document.querySelector('[data-reading-column] [data-report-feed]');
const preserve = (input: HTMLInputElement) => {
  expect(screen.getByRole('textbox', { name: 'Next task' })).toBe(input);
  expect(input.value).toBe('Next unsent task');
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 7]);
};
const draft = (input: HTMLInputElement) => {
  input.focus(); fireEvent.change(input, { target: { value: 'Next unsent task' } }); input.setSelectionRange(2, 7);
};
const move = (step: () => void) => act(async () => {
  const arrived = new Promise<void>(resolve => addEventListener('popstate', () => resolve(), { once: true }));
  step(); await arrived;
});

for (const mode of ['embedded', 'sheet'] as const) {
  test(`${mode}: a human press focuses the Reader title`, async () => {
    const narrow = narrowScreen(mode === 'sheet');
    try {
      mount(mode);
      const opener = screen.getByRole('button', { name: 'Open task' });
      opener.focus(); fireEvent.click(opener);
      await waitFor(() => expect(title()).not.toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(title()));
    } finally { narrow.restore(); }
  });

  test(`${mode}: a URL opening uses the current active input focus rule`, async () => {
    const narrow = narrowScreen(mode === 'sheet');
    try {
      mount(mode, '?agent=1&task=T1');
      await waitFor(() => expect(title()).not.toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(title()));
    } finally { narrow.restore(); }
  });

  const openingPaint = mode === 'sheet' ? 'includes History' : 'shows the title and tabs before History';
  test(`${mode}: the initial paint of a list opening ${openingPaint}`, async () => {
    const narrow = narrowScreen(mode === 'sheet');
    try {
      mount(mode, '?agent=1', StrictMode);
      const opener = screen.getByRole('button', { name: 'Open task' });
      opener.focus(); fireEvent.click(opener);
      expect(title()).not.toBeNull();
      expect(document.querySelector('[data-reader-entries]')).not.toBeNull();
      expect(Boolean(body())).toBe(mode === 'sheet');
      await waitFor(() => expect(body()).not.toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(title()));
    } finally { narrow.restore(); }
  });
}

test('switching tasks or restoring a browser entry during the heading paint shows only the new History', async () => {
  const narrow = narrowScreen(false);
  try {
    const data = screenData(tree({
      tasks: [dto(), dto({ id: 'T2', title: 'Second task' })],
      history: {
        T1: historyFixture([{ id: 'L1', kind: 'comment', title: 'First history' }]),
        T2: historyFixture([{ id: 'L2', taskId: 'T2', kind: 'comment', title: 'Second history' }]),
      },
    }));
    const first = () => body()?.querySelector('[data-report-key="log:T1:L1"]');
    const second = () => body()?.querySelector('[data-report-key="log:T2:L2"]');
    mount('embedded', '?agent=1', Fragment, data);
    fireEvent.click(screen.getByRole('button', { name: 'Open task' }));
    expect(title()).not.toBeNull();
    expect(body()).toBeNull();
    act(() => useViewStore.getState().openReader('T2'));
    expect(document.querySelector('h2[data-reader-title="T2"]')).not.toBeNull();
    expect(second()).toBeTruthy();
    expect(first()).toBeNull();
    await move(() => history.back());
    expect(title()).not.toBeNull();
    expect(first()).toBeTruthy();
    await move(() => history.forward());
    expect(document.querySelector('h2[data-reader-title="T2"]')).not.toBeNull();
    expect(second()).toBeTruthy();
  } finally { narrow.restore(); }
});

test('Back from a closed reader brings History back with the heading', async () => {
  const narrow = narrowScreen(false);
  try {
    const data = screenData(tree({ history: {
      T1: historyFixture([{ id: 'L1', kind: 'comment', title: 'First history' }]),
    } }));
    mount('embedded', '?agent=1', Fragment, data);
    fireEvent.click(screen.getByRole('button', { name: 'Open task' }));
    expect(title()).not.toBeNull();
    expect(body()).toBeNull();
    // Keep a closed entry after the open one so Back can revisit it.
    act(() => navigate(() => useViewStore.getState().closeReader(), { write: 'step' }));
    expect(title()).toBeNull();

    await move(() => history.back());
    expect(title()).not.toBeNull();
    expect(body()?.querySelector('[data-report-key="log:T1:L1"]')).toBeTruthy();
    await move(() => history.forward());
    expect(title()).toBeNull();
  } finally { narrow.restore(); }
});

test('only a fresh, open History entry without a selected event stages its body', () => {
  const reader = { ...useViewStore.getInitialState().reader, open: true, entry: 'fresh' } as const;
  expect(readerStartsWithHeading({ reader, event: null })).toBe(true);
  expect(readerStartsWithHeading({ reader, event: 'log:T1:L1' })).toBe(false);
  expect(readerStartsWithHeading({ reader: { ...reader, pane: 'files' }, event: null })).toBe(false);
  expect(readerStartsWithHeading({ reader: { ...reader, entry: 'switch' }, event: null })).toBe(false);
  expect(readerStartsWithHeading({ reader: { ...reader, entry: 'navigation' }, event: null })).toBe(false);
  expect(readerStartsWithHeading({ reader: { ...reader, open: false }, event: null })).toBe(false);
});

test('toggling a History event after the body is shown does not redraw the surrounding reader surface', async () => {
  const data = screenData(tree({ history: {
    T1: historyFixture([{ id: 'L1', kind: 'comment', title: 'First history' }]),
  } }));
  for (const mode of ['embedded', 'sheet'] as const) {
    const narrow = narrowScreen(mode === 'sheet');
    let surfaceRenders = 0;
    const inline = { place: null, handlesUrlView: false, reading: false, foldsWhereSeen: false, render: () => { surfaceRenders++; return null; } };
    localStorage.removeItem('alpacawork.navigation.v2');
    history.replaceState(null, '', '/?agent=1'); sessionHistory(); fakeNavigation();
    const view = render(<TestWorkspace data={data}><Bootstrap />
      <button onClick={() => useViewStore.getState().openReader('T1')}>Open task</button>
      <Reader mode={mode} inline={inline} />
    </TestWorkspace>);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Open task' }));
      if (mode === 'embedded') {
        // Selecting an event during the initial heading paint reveals the body immediately.
        expect(body()).toBeNull();
        act(() => useViewStore.getState().setEvent('log:T1:L1'));
        expect(body()).not.toBeNull();
        act(() => useViewStore.getState().setEvent(null));
      } else {
        await waitFor(() => expect(body()).not.toBeNull());
      }
      surfaceRenders = 0;
      act(() => useViewStore.getState().setEvent('log:T1:L1'));
      act(() => useViewStore.getState().setEvent(null));
      expect(surfaceRenders, `${mode}: event toggle redrew ReaderSurface`).toBe(0);
    } finally {
      view.unmount();
      useViewStore.setState(useViewStore.getInitialState());
      narrow.restore();
    }
  }
});

test('Back and Forward preserve input DOM, value and selection while using the active input focus rule', async () => {
  const narrow = narrowScreen(false);
  try {
    const input = mount('embedded', '?agent=1&task=T1');
    await waitFor(() => expect(title()).not.toBeNull());
    act(() => openScreenLink('/?agent=1'));
    await waitFor(() => expect(title()).toBeNull());
    draft(input);
    await move(() => history.back());
    await waitFor(() => expect(title()).not.toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(title()));
    preserve(input);
    await move(() => history.forward());
    await waitFor(() => expect(title()).toBeNull());
    const opener = screen.getByRole('button', { name: 'Open task' });
    opener.focus(); fireEvent.click(opener);
    await waitFor(() => expect(document.activeElement).toBe(title()));
    await move(() => history.back());
    await waitFor(() => expect(title()).toBeNull());
    draft(input);
    await move(() => history.forward());
    await waitFor(() => expect(title()).not.toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(title()));
    preserve(input);
  } finally { narrow.restore(); }
});

for (const active of ['body', 'svg', 'result'] as const) {
  test(`a press with ${active} active preserves the current main focus boundary`, async () => {
    const narrow = narrowScreen(false);
    try {
      const input = mount('embedded');
      const opener = screen.getByRole('button', { name: 'Open task' });
      let previous: Element;
      if (active === 'svg') {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('tabindex', '0'); opener.append(svg);
        (svg as SVGElement & { focus: () => void }).focus(); previous = svg;
      } else if (active === 'result') {
        opener.setAttribute('data-result', ''); opener.focus(); previous = opener;
      } else {
        input.blur(); previous = document.body;
      }
      expect(document.activeElement).toBe(previous);
      fireEvent.click(opener);
      await waitFor(() => expect(title()).not.toBeNull());
      await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
      expect(document.activeElement).toBe(previous);
    } finally { narrow.restore(); }
  });
}

const frame = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });
const moveField = () => document.querySelector('[data-inline-form] select');
for (const strict of [false, true]) test(`an input ending in the open reader begins nothing; a real next opening does, StrictMode=${strict}`, async () => {
  const narrow = narrowScreen(false);
  try {
    const input = mount('embedded', '?agent=1', strict ? StrictMode : Fragment);
    const opener = screen.getByRole('button', { name: 'Open task' });
    opener.focus(); fireEvent.click(opener);
    await waitFor(() => expect(document.activeElement).toBe(title()));

    act(() => openInput({ form: 'move', taskId: 'T1' }));
    await waitFor(() => expect(document.activeElement).toBe(moveField()));
    draft(input);
    act(closeInput);
    await frame();
    expect(moveField()).toBeNull();
    expect(document.activeElement).toBe(input);
    preserve(input);

    // The next input of the same reader is a new intention.
    act(() => openInput({ form: 'move', taskId: 'T1' }));
    await waitFor(() => expect(document.activeElement).toBe(moveField()));
    act(closeInput);
    await frame();
    expect(document.activeElement).toBe(document.body);

    // So is the next opening of the reader, after it closed.
    act(() => useViewStore.getState().closeReader());
    await waitFor(() => expect(title()).toBeNull());
    await frame();
    opener.focus(); fireEvent.click(opener);
    await waitFor(() => expect(document.activeElement).toBe(title()));
  } finally { closeInput(); narrow.restore(); }
});
