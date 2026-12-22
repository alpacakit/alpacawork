import { useRef, type RefObject } from 'react';
import { I18nextProvider } from 'react-i18next';
import { i18n, startI18n } from '@alpacawork/i18n';
import { ReadFailure, ReadRetryContext } from '../src/components/ui/loadable';
import { PreservedSurface } from '../src/components/ui/preserved-surface';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { useReaderReportPosition } from '../src/features/reader/reading-position';
import { useReaderRestoration } from '../src/features/reader/reading-restoration';
import { useViewStore } from '../src/state/view-store';
import { noteReaderPosition, noteReaderScroll, readerHistoryPosition, showingNavigation } from '../src/state/reader-position';

vi.mock('../src/state/reader-position', () => ({
  noteReaderPlace: vi.fn(), noteReaderScroll: vi.fn(), noteReaderPosition: vi.fn(), showingNavigation: vi.fn(() => false),
  readerHistoryPosition: vi.fn(() => ({ task: 'T1', pane: 'task', path: null, scroll: 500 })),
}));
beforeAll(() => startI18n());
const original = { task: 'T1', pane: 'task' as const, path: null, scroll: 500 };
const reset = vi.fn(), start = vi.fn();
function Reading({ acquired, header = false, hidden = false, report = false }: {
  acquired: boolean; header?: boolean; hidden?: boolean; report?: boolean;
}) {
  const area = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
  const { retry, noteScroll } = useReaderRestoration(area, true, 'T1', 'task', null, 'T1', true, reset, start, placing);
  useReaderReportPosition(area, report ? 'T1/task' : null, placing, reset);
  const failure = <ReadFailure retry={() => {}} />;
  return <I18nextProvider i18n={i18n}><ReadRetryContext value={retry}><div data-reader-content ref={area} onScroll={event => noteScroll(event.currentTarget.scrollTop)}>
    <div data-held-hidden={hidden || undefined}>
    <div data-report-feed data-history-ready={acquired} data-history-exhausted={acquired} aria-busy="false">
      {acquired && <li data-report-key="request:original"><button aria-expanded="true">Original instruction</button>
        {report && <div data-turn-whole><button data-task-reference="T2">Referenced task</button></div>}
      </li>}
      {!header && failure}
    </div></div>
  </div>{header && failure}</ReadRetryContext></I18nextProvider>;
}

const flush = async () => act(async () => { await vi.advanceTimersByTimeAsync(20); });
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks();
  vi.mocked(readerHistoryPosition).mockReturnValue(original);
  useViewStore.setState({ ...useViewStore.getInitialState(), selected: 'T1', event: 'request:original',
    reader: { ...useViewStore.getInitialState().reader, open: true, pane: 'task' } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

// These are request lifetime checks without layout claims; real wheel/touch geometry lives in history-position E2E.
test('the 30-second cap ends the attempt, while explicit Retry still chooses the original request', async () => {
  const view = render(<Reading acquired={false} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(35_000); });
  fireEvent.click(view.getByRole('button', { name: 'Retry' }));
  expect(noteReaderPosition).toHaveBeenCalledWith(original);
  view.rerender(<Reading acquired />); await flush();
  expect(view.container.firstElementChild!.scrollTop).toBe(500);
});

test('late successful acquisition retires the canceled request before a later failure is retried', async () => {
  const view = render(<Reading acquired={false} />);
  const area = view.container.firstElementChild as HTMLElement;
  fireEvent.wheel(area, { deltaY: 100 }); area.scrollTop = 100;
  view.rerender(<Reading acquired />); await flush();
  expect(area.scrollTop).toBe(100);
  view.rerender(<Reading acquired={false} />); await flush();
  fireEvent.click(view.getByRole('button', { name: 'Retry' }));
  view.rerender(<Reading acquired />); await flush();
  expect(area.scrollTop).toBe(100);
  expect(noteReaderPosition).not.toHaveBeenCalledWith(original);
});

for (const destination of ['event', 'task', 'pane'] as const)
  test(`leaving the ${destination} and immediately returning cannot resurrect the former request`, async () => {
    const view = render(<Reading acquired={false} />);
    const area = view.container.firstElementChild as HTMLElement;
    fireEvent.wheel(area, { deltaY: 100 }); area.scrollTop = 100;
    act(() => {
      const before = useViewStore.getState();
      if (destination === 'event') useViewStore.setState({ event: 'request:other' });
      else if (destination === 'task') useViewStore.setState({ selected: 'T2' });
      else useViewStore.setState({ reader: { ...before.reader, pane: 'files' } });
      useViewStore.setState(before);
    });
    fireEvent.click(view.getByRole('button', { name: 'Retry' }));
    view.rerender(<Reading acquired />); await flush();
    expect(area.scrollTop).toBe(100);
    expect(noteReaderPosition).not.toHaveBeenCalledWith(original);
  });

test('taking over a retried attempt at a scroll boundary saves the place even without a scroll event', () => {
  const view = render(<Reading acquired={false} />);
  const area = view.container.firstElementChild as HTMLElement;
  fireEvent.wheel(area, { deltaY: 100 }); area.scrollTop = 100;
  fireEvent.click(view.getByRole('button', { name: 'Retry' }));
  expect(noteReaderPosition).toHaveBeenLastCalledWith(original);
  // The browser can consume a vertical move at its boundary without emitting a scroll event.
  fireEvent.wheel(area, { deltaY: -100 });
  expect(noteReaderScroll).toHaveBeenLastCalledWith('T1', 'task', null, 100);
});

test('another row chosen in the same place keeps where the reader actually stands, with no scroll event', () => {
  const view = render(<Reading acquired={false} />);
  const area = view.container.firstElementChild as HTMLElement;
  // Not yet put back (the saved 500 not reached): the person reads on at 240, then opens another row without scrolling.
  fireEvent.wheel(area, { deltaY: 100 }); area.scrollTop = 240;
  vi.mocked(noteReaderScroll).mockClear();
  act(() => useViewStore.getState().setEvent('request:other'));
  expect(noteReaderScroll).toHaveBeenLastCalledWith('T1', 'task', null, 240);
  // A browser entry shown in the same place (Back/Forward) brings its own position: the one left is not chosen for it.
  vi.mocked(noteReaderScroll).mockClear();
  vi.mocked(showingNavigation).mockReturnValueOnce(true);
  act(() => useViewStore.getState().setEvent('request:original'));
  expect(noteReaderScroll).not.toHaveBeenCalled();
  // A move to another place is not this either: nothing is chosen for the place left.
  act(() => useViewStore.setState({ selected: 'T2' }));
  expect(noteReaderScroll).not.toHaveBeenCalled();
});

test('Retry chooses the whole original position again, keeping the reference followed from it', async () => {
  vi.mocked(readerHistoryPosition).mockReturnValueOnce({ ...original, pane: 'task', referenceId: 'T2', occurrence: 1 });
  const view = render(<Reading acquired={false} />);
  const area = view.container.firstElementChild as HTMLElement;
  area.scrollTop = 100; fireEvent.wheel(area, { deltaY: 100 });
  // The person's own move chooses a plain position.
  expect(noteReaderScroll).toHaveBeenLastCalledWith('T1', 'task', null, 100);
  fireEvent.click(view.getByRole('button', { name: 'Retry' }));
  expect(noteReaderPosition).toHaveBeenLastCalledWith({ ...original, referenceId: 'T2', occurrence: 1 });
});


test('a hidden retained floor does not finish acquisition; header Retry reselects the whole original position', async () => {
  const view = render(<Reading acquired header hidden />);
  const area = view.container.firstElementChild as HTMLElement;
  await flush();
  expect(noteReaderPosition).not.toHaveBeenCalled();
  area.scrollTop = 100; fireEvent.wheel(area, { deltaY: 100 });
  fireEvent.click(view.getByRole('button', { name: 'Retry' }));
  expect(noteReaderPosition).toHaveBeenCalledWith(original);
  view.rerender(<Reading acquired header />); await flush();
  expect(area.scrollTop).toBe(500);
});

test('after the cap native focus scroll does not replace an unfinished request; vertical intent still chooses a new position', async () => {
  const view = render(<Reading acquired={false} />);
  const area = view.container.firstElementChild as HTMLElement;
  await act(async () => { await vi.advanceTimersByTimeAsync(35_000); });
  area.scrollTop = 100; fireEvent.scroll(area);
  expect(noteReaderScroll).not.toHaveBeenCalled();
  fireEvent.wheel(area, { deltaY: 100 }); area.scrollTop = 120; fireEvent.scroll(area);
  expect(noteReaderScroll).toHaveBeenLastCalledWith('T1', 'task', null, 120);
  fireEvent.click(view.getByRole('button', { name: 'Retry' }));
  vi.mocked(noteReaderScroll).mockClear(); area.scrollTop = 140; fireEvent.scroll(area);
  expect(noteReaderScroll).not.toHaveBeenCalled();
  expect(noteReaderPosition).toHaveBeenLastCalledWith(original);
});


test('Back restores an acquired report and its inner reading position at a held scroll limit', async () => {
  vi.mocked(readerHistoryPosition).mockReturnValueOnce({
    ...original, pane: 'task', heldRange: true, referenceId: 'T2', occurrence: 0, referenceScroll: 180,
  });
  const view = render(<Reading acquired={false} report />);
  const area = view.container.querySelector<HTMLElement>('[data-reader-content]')!;
  const limit = () => Math.max(450, parseFloat(area.style.getPropertyValue('--reader-scroll-floor')) || 0);
  let scroll = 0;
  Object.defineProperties(area, {
    clientHeight: { get: () => 400 },
    scrollHeight: { get: () => limit() + 400 },
    scrollTop: { get: () => scroll, set: value => { scroll = Math.min(value, limit()); } },
  });

  await flush();
  expect(area.scrollTop).toBe(0);
  expect(limit()).toBe(450);

  view.rerender(<Reading acquired report />);
  await flush();
  expect(area.scrollTop).toBe(500);
  expect(view.container.querySelector<HTMLElement>('[data-turn-whole]')?.scrollTop).toBe(180);
  expect(noteReaderPosition).toHaveBeenCalledWith({
    ...original, heldRange: true, referenceId: 'T2', occurrence: 0, referenceScroll: 180,
  });
  fireEvent.scroll(area);
  expect(noteReaderScroll).not.toHaveBeenCalled();
});

test('switching panes returns a scrolled column to the top, while a human move before the frame keeps the person’s scroll', async () => {
  vi.mocked(readerHistoryPosition).mockReturnValue(null);
  function Switchable({ pane }: { pane: 'task' | 'files' }) {
    const area = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderRestoration(area, true, 'T1', pane, null, 'T1', true, reset, start, placing);
    useReaderReportPosition(area, `T1/${pane}/`, placing, reset);
    return <div data-reader-content ref={area} />;
  }
  const view = render(<Switchable pane="task" />);
  const area = view.container.firstElementChild as HTMLElement;
  area.scrollTo = ((_x: number, y: number) => { area.scrollTop = y; }) as typeof area.scrollTo;
  await flush();

  // Scrolled down in History, switching to Files returns the column to the top.
  area.scrollTop = 320;
  fireEvent.scroll(area);
  await flush();
  start.mockClear();
  view.rerender(<Switchable pane="files" />);
  expect(start).toHaveBeenLastCalledWith(false);
  await flush();
  expect(area.scrollTop).toBe(0);

  // If the person scrolls immediately on the new pane before the frame runs, their move wins over the reset.
  area.scrollTop = 180;
  fireEvent.scroll(area);
  await flush();
  view.rerender(<Switchable pane="task" />);
  fireEvent.wheel(area, { deltaY: 60 });
  area.scrollTop = 240;
  await flush();
  expect(area.scrollTop).toBe(240);
});

test('returning to the same hidden PreservedSurface keeps live scroll once settled, but restarts an unfinished restoration', async () => {
  function Column({ acquired, area }: { acquired: boolean; area: RefObject<HTMLDivElement | null> }) {
    const column = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderRestoration(area, true, 'T1', 'task', null, 'T1', true, reset, start, placing);
    useReaderReportPosition(column, 'T1/task/', placing, reset);
    return (
      <div ref={column} data-reading-column="">
        <div data-report-feed data-history-ready={acquired} data-history-exhausted={acquired} aria-busy="false">
          {acquired && <li data-report-key="request:original"><button aria-expanded="true">Original</button></li>}
        </div>
      </div>
    );
  }
  function Harness({ shown, acquired }: { shown: boolean; acquired: boolean }) {
    const area = useRef<HTMLDivElement>(null);
    return (
      <div ref={area} data-reader-content="">
        <PreservedSurface shown={shown}>
          <Column acquired={acquired} area={area} />
        </PreservedSurface>
      </div>
    );
  }

  const view = render(<Harness shown={true} acquired={false} />);
  const area = view.container.querySelector<HTMLElement>('[data-reader-content]')!;
  let top = 0;
  Object.defineProperty(area, 'scrollTop', { configurable: true, get: () => top, set: value => { top = value; } });
  area.scrollTo = vi.fn((_x: number, y?: number) => { top = y ?? 0; }) as typeof area.scrollTo;
  area.getClientRects = (() => [{}]) as unknown as typeof area.getClientRects;

  // Hide before the initial restoration finishes, then reveal: restoration still runs and lands at 500.
  view.rerender(<Harness shown={false} acquired={false} />);
  view.rerender(<Harness shown={true} acquired={true} />);
  await flush();
  expect(top).toBe(500);

  // Move to 320, hide while another tab resets the shared scrollport to 0, then reveal: keeps 320 without re-running restoration.
  top = 320;
  fireEvent.scroll(area);
  await flush();
  vi.mocked(readerHistoryPosition).mockClear();
  view.rerender(<Harness shown={false} acquired={true} />);
  top = 0;
  view.rerender(<Harness shown={true} acquired={true} />);
  await flush();
  expect(top).toBe(320);
  expect(readerHistoryPosition).not.toHaveBeenCalled();
});

test('held scroll restoration clamps to keep the last live row visible below sticky day headers and settles', async () => {
  vi.mocked(readerHistoryPosition).mockReturnValueOnce({
    ...original, pane: 'task', scroll: 1800, heldRange: true,
  });
  function ReadingWithRow({ acquired }: { acquired: boolean }) {
    const content = useRef<HTMLDivElement>(null);
    const placing = useRef<string | null>(null);
    useReaderRestoration(content, true, 'T1', 'task', null, 'T1', acquired, reset, start, placing);
    useReaderReportPosition(content, 'T1/task', placing, reset);
    const defineRow = (el: HTMLLIElement | null) => {
      if (!el) return;
      Object.defineProperty(el, 'offsetTop', { configurable: true, get: () => 920 });
      Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => 77 });
    };
    return <div data-reader-content ref={content}>
      <div data-report-feed data-history-ready={acquired} data-history-exhausted={acquired}>
        <div className="day-head" />
        <ol>
          {acquired && <li ref={defineRow} data-report-key="request:original"><button aria-expanded="true">Original instruction</button></li>}
        </ol>
      </div>
    </div>;
  }
  const view = render(<ReadingWithRow acquired={false} />);
  const area = view.container.querySelector<HTMLElement>('[data-reader-content]')!;
  const dayHead = view.container.querySelector<HTMLElement>('.day-head')!;
  Object.defineProperty(area, 'offsetTop', { configurable: true, get: () => 0 });
  Object.defineProperty(dayHead, 'offsetHeight', { configurable: true, get: () => 24 });
  const limit = () => Math.max(500, parseFloat(area.style.getPropertyValue('--reader-scroll-floor')) || 0);
  let scroll = 0;
  Object.defineProperties(area, {
    clientHeight: { configurable: true, get: () => 400 },
    // Simulate trailing feed padding past the last row (bottom 1021 vs last row bottom 997).
    scrollHeight: { configurable: true, get: () => Math.max(1021, limit() + 400) },
    scrollTop: { configurable: true, get: () => scroll, set: value => { scroll = Math.min(value, limit()); } },
  });

  await flush();
  view.rerender(<ReadingWithRow acquired />);
  const lastRow = view.container.querySelector<HTMLElement>('[data-report-key="request:original"]')!;
  await flush();
  // The last live row must still have visible content below the sticky day header, and the restoration must settle.
  expect(area.style.getPropertyValue('--reader-scroll-floor')).toBe('925px');
  expect(area.scrollTop).toBe(925);
  const visibleRowHeight = (lastRow.offsetTop + lastRow.offsetHeight) - (area.scrollTop + dayHead.offsetHeight);
  expect(visibleRowHeight).toBeGreaterThanOrEqual(48);
  expect(area.hasAttribute('data-placing')).toBe(false);
});
