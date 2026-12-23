/** A long file comes on screen in parts whose heights are guesses until laid out; a reading position in px needs real ones. */
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { LineRows, type Line } from '../src/features/reader/viewer/LineRows';
import { useViewerReading, useViewerScroll, ViewerReadingScope } from '../src/features/reader/viewer/reading';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test('lays out the lines above a reading position before putting it back, then the rest', async () => {
  const rows = Array.from({ length: 250 }, (_, i): Line => ({ kind: 'line', id: `l${i + 1}`, numbers: [i + 1], text: 'x' }));
  const laidOut = () => Array.from(document.querySelectorAll<HTMLElement>('[data-line-part]'),
    (part, at) => at === 0 || part.style.contentVisibility === 'visible');
  // Each part stands 1000px tall.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const at = Array.from(document.querySelectorAll('[data-line-part]')).indexOf(this);
    return { top: at < 0 ? 0 : at * 1000, bottom: at < 0 ? 0 : (at + 1) * 1000 } as DOMRect;
  });
  let atWrite: boolean[] | undefined;
  const watch = (area: HTMLElement) => {
    let top = 0;
    Object.defineProperty(area, 'scrollTop', { get: () => top, set: value => { top = value; atWrite ??= laidOut(); } });
  };
  function Area() {
    const attach = useViewerScroll(useViewerReading());
    return <div ref={area => { if (area && !Object.hasOwn(area, 'scrollTop')) watch(area); attach(area); }}><LineRows rows={rows} /></div>;
  }
  render(<ViewerReadingScope.Provider value={{ read: () => ({ scroll: 1500 }), note: () => {} }}><Area /></ViewerReadingScope.Provider>);

  expect(atWrite).toEqual([true, true, false]);
  await waitFor(() => expect(laidOut()).toEqual([true, true, true]));
});

test.each([
  ['the area', false],
  ['a diff, whose own box scrolls sideways', true],
])('keeps what stands on screen when a jump reaches past what is laid out in %s', (_, diff) => {
  const rows = Array.from({ length: 250 }, (_, i): Line => ({ kind: 'line', id: `l${i + 1}`, numbers: [i + 1], text: 'x' }));
  // The area shows 200px. The first part takes 300px; each of the others is guessed at 100px and takes 300px laid out.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const parts = Array.from(document.querySelectorAll<HTMLElement>('[data-line-part]'));
    const heights = parts.map((part, at) => at === 0 || part.style.contentVisibility === 'visible' ? 300 : 100);
    const at = parts.indexOf(this as HTMLElement);
    if (at < 0) return { top: 0, bottom: 200 } as DOMRect;
    const top = heights.slice(0, at).reduce((sum, height) => sum + height, 0) - document.querySelector('[data-area]')!.scrollTop;
    return { top, bottom: top + heights[at]! } as DOMRect;
  });
  render(<div data-area="" style={{ overflowY: 'auto' }}>
    {diff ? <div data-diff-code="" style={{ overflowY: 'auto' }}><LineRows rows={rows} /></div> : <LineRows rows={rows} />}
  </div>);
  const area = document.querySelector('[data-area]')!;
  const third = () => document.querySelectorAll('[data-line-part]')[2]!.getBoundingClientRect().top;

  area.scrollTop = 420;
  const stood = third();
  fireEvent.scroll(area);

  expect(third()).toBe(stood);
  expect(area.scrollTop).toBe(620);
});
