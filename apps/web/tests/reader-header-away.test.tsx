import { useLayoutEffect, useRef, useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { i18n, startI18n } from '@alpacawork/i18n';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { DayHead } from '../src/features/reader/DayHead';
import { openingHeaderRoom, useReaderHeaderAway } from '../src/features/reader/reader-header-away';
import { useStickyHeads } from '../src/features/reader/sticky-heads';
import { subscribeScroll } from '../src/lib/scroll-hub';

beforeAll(() => startI18n());
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
function Reading({ bind }: { bind: (tracking: ReturnType<typeof useReaderHeaderAway>) => void }) {
  const header = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
  bind(useReaderHeaderAway(header, content, true, 'fixture', placing));
  return <div><div ref={header} data-head /><div ref={content} data-content /></div>;
}

test('scrolling uses the same measured fractional header room as the content, including after resize', () => {
  const observed: { callback: ResizeObserverCallback; targets: Element[] }[] = [];
  vi.spyOn(globalThis, 'ResizeObserver').mockImplementation(function(callback) {
    const row = { callback, targets: [] as Element[] }; observed.push(row);
    return { observe: (element: Element) => row.targets.push(element), unobserve() {}, disconnect() {} } as ResizeObserver;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 60.5));
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(61);
  let tracking: ReturnType<typeof useReaderHeaderAway>;
  const view = render(<Reading bind={value => { tracking = value; }} />), head = view.container.querySelector<HTMLElement>('[data-head]')!, area = view.container.querySelector<HTMLElement>('[data-content]')!;
  Object.defineProperties(area, { clientHeight: { value: 800 }, scrollHeight: { value: 2000 } });
  const scroll = (top: number) => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { frames.push(cb); return frames.length; });
    try {
      act(() => { area.scrollTop = top; area.dispatchEvent(new Event('scroll')); while (frames.length) frames.shift()!(0); });
    } finally { raf.mockRestore(); }
  };
  scroll(300); scroll(320); expect(head.dataset.readerHeader).toBe('hidden');
  area.scrollTop = 60.75; act(() => tracking!.reset()); head.dataset.readerHeader = 'hidden';
  scroll(60.75); expect(head.dataset.readerHeader).toBe('hidden');
  scroll(60.5); expect(head.dataset.readerHeader).toBe('shown');
  expect(area.parentElement!.style.getPropertyValue('--reader-header-h')).toBe('60.5px');
  const resize = observed.find(row => row.targets.includes(head))!;
  act(() => resize.callback([{ target: head, borderBoxSize: [{ blockSize: 100.75 }] } as unknown as ResizeObserverEntry], {} as ResizeObserver));
  scroll(300); scroll(320); expect(head.dataset.readerHeader).toBe('hidden');
  scroll(100.75); expect(head.dataset.readerHeader).toBe('shown');
  expect(area.parentElement!.style.getPropertyValue('--reader-header-h')).toBe('100.75px');
  expect(offset).not.toHaveBeenCalled();
});

test('a phone reader is drawn with the room the last header opened with, and writes it only for a header of another height', () => {
  const ROOM = '--reader-header-h', grow = new Map<Element, ResizeObserverCallback>();
  vi.spyOn(globalThis, 'ResizeObserver').mockImplementation(function(callback) {
    return { observe: (element: Element) => grow.set(element, callback), unobserve() {}, disconnect() {} } as ResizeObserver;
  });
  let written: string[] = [];
  function Opening() {
    const header = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    const [room] = useState(openingHeaderRoom);
    // Runs before the header is measured: from here on, every write restyles what is laid out.
    useLayoutEffect(() => {
      const style = content.current!.parentElement!.style, set = style.setProperty.bind(style);
      written = [style.getPropertyValue(ROOM)];
      style.setProperty = (name, value) => { if (name === ROOM) written.push(value!); set(name, value); };
    }, []);
    useReaderHeaderAway(header, content, true, 'fixture', placing);
    return <div style={room}><div ref={header} data-head /><div ref={content} /></div>;
  }
  const open = (height: number, grown: number) => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, height));
    const view = render(<Opening />), head = view.container.querySelector('[data-head]')!;
    act(() => grow.get(head)!([{ target: head, borderBoxSize: [{ blockSize: grown }] }] as unknown as ResizeObserverEntry[], {} as ResizeObserver));
    view.unmount();
    return written;
  };
  open(60.5, 100.75);
  expect(open(60.5, 100.75)).toEqual(['60.5px', '100.75px']);
  expect(open(80, 80)).toEqual(['60.5px', '80px']);
});

test('phone History keeps the day heading stuck under a shown header while scrolling back through the header band, and coalesces scrollTop reads', () => {
  vi.spyOn(globalThis, 'ResizeObserver').mockImplementation(function() {
    return { observe() {}, unobserve() {}, disconnect() {} } as ResizeObserver;
  });
  type MockIO = { callback: IntersectionObserverCallback; rootMargin: string; targets: Set<Element> };
  const observers: MockIO[] = [];
  vi.spyOn(globalThis, 'IntersectionObserver').mockImplementation(function(callback, options) {
    const entry: MockIO = { callback, rootMargin: options?.rootMargin ?? '0px', targets: new Set() };
    observers.push(entry);
    return {
      observe: (element: Element) => { entry.targets.add(element); },
      unobserve: (element: Element) => { entry.targets.delete(element); },
      disconnect: () => { entry.targets.clear(); },
      takeRecords: () => [],
      root: options?.root ?? null,
      rootMargin: entry.rootMargin,
      thresholds: [0],
    } as IntersectionObserver;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 57));

  const seenTops: number[] = [];
  function HistoryReading() {
    const header = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null), placing = useRef<string | null>(null);
    useReaderHeaderAway(header, content, true, 'fixture', placing);
    useStickyHeads(content, true);
    const today = Date.UTC(2026, 8, 26, 12);
    const yesterday = Date.UTC(2026, 8, 25, 12);
    return <I18nextProvider i18n={i18n}>
      <div data-reading-header="shown" className="reader-reading">
        <div ref={header} data-reader-header="shown" className="reader-heading" />
        <div>
          <div ref={content} data-reader-content>
            <div data-report-feed>
              <li data-day="2026-09-25"><DayHead at={yesterday} today={today} /></li>
            </div>
          </div>
        </div>
      </div>
    </I18nextProvider>;
  }

  const view = render(<HistoryReading />);
  const reading = view.container.querySelector<HTMLElement>('.reader-reading')!;
  const head = view.container.querySelector<HTMLElement>('[data-reader-header]')!;
  const area = view.container.querySelector<HTMLElement>('[data-reader-content]')!;
  const dayHead = view.container.querySelector<HTMLElement>('[data-day-head]')!;
  const unsubscribe = subscribeScroll(area, (_target, top) => seenTops.push(top), 'read');

  let currentTop = 0;
  let scrollTopReads = 0;
  Object.defineProperties(area, {
    clientHeight: { configurable: true, value: 600 },
    scrollHeight: { configurable: true, value: 3000 },
    scrollTop: {
      configurable: true,
      get: () => { scrollTopReads++; return currentTop; },
      set: (value: number) => { currentTop = value; },
    },
  });

  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { frames.push(cb); return frames.length; });
  const flushFrames = () => { while (frames.length) frames.shift()!(0); };
  const activeObserver = () => observers.at(-1)!;
  const sentinelAt = (naturalTop: number) => {
    const io = activeObserver();
    const inset = io.rootMargin.startsWith('-') ? Number.parseFloat(io.rootMargin.slice(1)) : 0;
    const areaTop = 301;
    const edgeTop = areaTop + inset;
    const sentinel = [...io.targets][0]!;
    // Sentinel sits 1px above the heading (top: -1px; height: 1px): bottom equals naturalTop.
    const bottom = naturalTop;
    const intersecting = bottom >= edgeTop;
    act(() => {
      io.callback([{
        target: sentinel,
        isIntersecting: intersecting,
        boundingClientRect: new DOMRect(0, bottom - 1, 390, 1),
        rootBounds: new DOMRect(0, edgeTop, 390, 600 - inset),
      } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
  };

  // While the header is shown on mount, the sticky boundary sits below the 57px header.
  expect(activeObserver().rootMargin).toBe('-57px 0px 0px 0px');

  // Establish the scrollport baseline after applying stubbed dimensions.
  act(() => { currentTop = 100; area.dispatchEvent(new Event('scroll')); flushFrames(); });
  seenTops.length = 0;

  // Multiple scroll events within one animation frame coalesce into one scrollTop read and hide the header.
  scrollTopReads = 0;
  act(() => {
    currentTop = 120; area.dispatchEvent(new Event('scroll'));
    currentTop = 260; area.dispatchEvent(new Event('scroll'));
    currentTop = 400; area.dispatchEvent(new Event('scroll'));
    flushFrames();
  });
  expect(scrollTopReads).toBe(1);
  expect(seenTops).toEqual([400]);
  expect(head.dataset.readerHeader).toBe('hidden');
  expect(reading.dataset.readingHeader).toBe('hidden');
  // Hidden header moves the sticky boundary to the scrollport top (0px inset).
  expect(activeObserver().rootMargin).toBe('0px');

  // Scrolling down past areaTop (301) sticks the heading immediately without a 1-step lag.
  sentinelAt(300);
  expect(dayHead.hasAttribute('data-stuck')).toBe(true);

  // Scrolling back up reveals the header and restores the 57px sticky boundary under the header.
  act(() => {
    currentTop = 360; area.dispatchEvent(new Event('scroll'));
    flushFrames();
  });
  expect(head.dataset.readerHeader).toBe('shown');
  expect(reading.dataset.readingHeader).toBe('shown');
  expect(activeObserver().rootMargin).toBe('-57px 0px 0px 0px');

  // Returning upward through the 57px band under the shown header (naturalTop 356 < 358): heading stays stuck (not hidden under header).
  sentinelAt(356);
  expect(dayHead.hasAttribute('data-stuck')).toBe(true);

  // Once the heading's natural top clears the shown header's bottom edge (364 >= 358), it unsticks.
  sentinelAt(364);
  expect(dayHead.hasAttribute('data-stuck')).toBe(false);
  unsubscribe();
});
