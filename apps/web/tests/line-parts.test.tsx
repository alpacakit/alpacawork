/** A long file comes on screen in parts whose heights are guesses until laid out; a reading position in px needs real ones. */
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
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
    return { top: at < 0 ? 0 : at * 1000 } as DOMRect;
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
