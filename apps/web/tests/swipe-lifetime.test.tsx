import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { useSwipeAnswer } from '../src/features/reader/swipe-answer';
import { cardFlying, flyAway } from '../src/features/reader/departure';
import { settle, settleTime } from '../src/lib/motion';

const run = vi.fn(() => 'retired' as 'retained' | 'retired' | 'rejected');
function Swipe({ on = true, identity = 'one' }: { on?: boolean; identity?: string }) {
  const card = useRef<HTMLElement>(null), content = useRef<HTMLDivElement>(null), stamp = useRef<HTMLDivElement>(null);
  useSwipeAnswer(card, content, stamp, on, { answer: { kind: 'send', verb: 'Send', run }, hold: null }, identity);
  return <aside ref={card}><div ref={content} data-area><button>Question</button></div><div ref={stamp} /></aside>;
}
let pointerClock = 0;
const pointer = (type: string, x: number) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: x, clientY: 100 });
  Object.defineProperty(event, 'timeStamp', { value: pointerClock += 16 });
  act(() => document.querySelector('[data-area]')!.dispatchEvent(event));
};
beforeEach(() => {
  run.mockClear(); pointerClock = 0;
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: vi.fn() });
});
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  cleanup(); vi.restoreAllMocks(); vi.useRealTimers();
  Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
});
for (const ending of ['pointercancel', 'lostpointercapture', 'hidden', 'rerender', 'retired'] as const)
  test(`a carried live card returns inside its viewport on ${ending}`, () => {
    const view = render(<Swipe />);
    pointer('pointerdown', 50); pointer('pointermove', 210);
    const card = document.querySelector('aside')!;
    expect(card.style.transform).toContain('translateX(160px)');
    if (ending === 'hidden') {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      act(() => document.dispatchEvent(new Event('visibilitychange')));
    } else if (ending === 'rerender') view.rerender(<Swipe identity="two" />);
    else if (ending === 'retired') view.rerender(<Swipe on={false} />);
    else pointer(ending, 210);
    expect(card.style.transform).toBe('');
    expect(card.hasAttribute('data-carried')).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

for (const admission of ['retained', 'retired', 'rejected'] as const)
test(`local ${admission} submission captures the release pose then cleans the live panel immediately`, () => {
  let pose = '';
  run.mockImplementationOnce(() => { pose = document.querySelector('aside')!.style.transform; return admission; });
  const back = vi.spyOn(Element.prototype, 'animate');
  render(<Swipe />);
  pointer('pointerdown', 50); pointer('pointermove', 210); pointer('pointerup', 210);
  expect(run).toHaveBeenCalledOnce();
  expect(pose).toContain('translateX(160px)');
  const card = document.querySelector('aside')!;
  expect(card.style.transform).toBe('');
  expect(card.hasAttribute('data-carried')).toBe(false);
  // A card still on screen springs back from the release pose; a retired one has its copy leave instead.
  expect(back.mock.calls.length > 0).toBe(admission !== 'retired');
});

test('transferring implicit capture from a choice to the content keeps the gesture', () => {
  render(<Swipe />);
  pointer('pointerdown', 50); pointer('pointermove', 210);
  const event = new Event('lostpointercapture', { bubbles: true });
  Object.assign(event, { pointerId: 1 });
  act(() => document.querySelector('button')!.dispatchEvent(event));
  expect(document.querySelector('aside')!.hasAttribute('data-carried')).toBe(true);
  pointer('pointercancel', 210);
  expect(document.querySelector('aside')!.style.transform).toBe('');
});

test('a paused decorative flight has a deadline and removes its input shield too', async () => {
  vi.useFakeTimers();
  const card = document.createElement('aside'); card.dataset.readerMode = 'sheet'; document.body.append(card);
  vi.spyOn(Element.prototype, 'animate').mockImplementation(() => ({ startTime: null, playState: 'paused',
    finished: new Promise(() => {}), cancel() {} }) as unknown as Animation);
  flyAway('send', 'Sent');
  expect(cardFlying()).toBe(true);
  expect(document.querySelector('[data-flying-card]')).toBeTruthy();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(document.querySelector('[data-flying-card]')).toBeNull();
  expect(cardFlying()).toBe(false);
  expect(document.body.children).toHaveLength(1);
  card.remove();
});

test('hiding a flight removes it once and a hidden receipt creates no copy', () => {
  const card = document.createElement('aside'); card.dataset.readerMode = 'sheet'; document.body.append(card);
  vi.spyOn(Element.prototype, 'animate').mockImplementation(() => ({ startTime: null,
    finished: new Promise(() => {}), cancel() {} }) as unknown as Animation);
  flyAway('send', 'Sent');
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('pagehide'));
  expect(cardFlying()).toBe(false);
  expect(document.querySelector('[data-flying-card]')).toBeNull();
  expect(flyAway('send', 'Sent')).toBeNull();
  expect(document.body.children).toHaveLength(1);
  card.remove();
});

test('a flying card\'s copy stands in its page among boxless ancestor shells, carries the custom values that differ there, and takes the shells away with it', () => {
  const style = document.createElement('style');
  style.textContent = `
    .still-copy-page { --text-xl: 20px; --ink: black; }
    [data-still-copy-pane] [data-still-copy-center] .still-copy-card { --text-xl: 18px; --ink: black; }
  `;
  document.head.append(style);
  const page = document.createElement('div');
  page.className = 'still-copy-page';
  page.setAttribute('data-page', '');
  const pane = document.createElement('section');
  pane.setAttribute('data-still-copy-pane', '');
  pane.id = 'pane';
  const center = document.createElement('div');
  center.setAttribute('data-still-copy-center', '');
  center.setAttribute('data-not-styled', '');
  center.className = 'still-copy-center';
  center.style.color = 'red';
  const card = document.createElement('aside');
  card.className = 'still-copy-card';
  card.dataset.readerMode = 'sheet';
  center.append(card);
  pane.append(center);
  page.append(pane);
  document.body.append(page);
  vi.spyOn(Element.prototype, 'animate').mockImplementation(() => ({ startTime: null, playState: 'paused',
    finished: new Promise(() => {}), cancel() {} }) as unknown as Animation);
  flyAway('send', 'Sent');
  const copy = page.querySelector<HTMLElement>('[data-flying-card]')!;
  expect(page.contains(copy)).toBe(true);
  expect(copy.parentElement).not.toBe(document.body);
  const shells: HTMLElement[] = [];
  for (let at = copy.parentElement; at && at !== page; at = at.parentElement) shells.push(at);
  expect(shells.map(shell => shell.tagName)).toEqual(['DIV', 'SECTION']);
  expect(shells.every(shell => shell.style.display === 'contents')).toBe(true);
  expect(shells[0]!.hasAttribute('data-still-copy-center')).toBe(true);
  expect(shells[1]!.hasAttribute('data-still-copy-pane')).toBe(true);
  expect(shells[0]!.hasAttribute('data-not-styled')).toBe(false);
  expect(shells[0]!.className).toBe('still-copy-center');
  expect(shells[0]!.style.color).toBe('red');
  expect(copy.style.getPropertyValue('--text-xl')).toBe('18px');
  expect(copy.style.getPropertyValue('--ink')).toBe('');
  window.dispatchEvent(new Event('pagehide'));
  for (const shell of shells) expect(page.contains(shell)).toBe(false);
  expect(page.querySelector('[data-flying-card]')).toBeNull();
  page.remove();
  style.remove();
});

test('a card caught on its way back goes on from where it is, and only the finger\'s own way decides', () => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390); // the line at 86px
  render(<Swipe />);
  pointer('pointerdown', 50); pointer('pointermove', 210); pointer('pointercancel', 210);
  // Caught at once, it is still where it was let go (the stand-in animation has not moved it).
  pointer('pointerdown', 100); pointer('pointermove', 115);
  expect(document.querySelector('aside')!.style.transform).toContain('translateX(175px)');
  // 20px of the finger, flicked or not, is short of answering, though the card is drawn past the line.
  pointer('pointermove', 120); pointer('pointerup', 120);
  expect(run).not.toHaveBeenCalled();
});

test('a card let go springs back from where it is, at the speed it was let go, and comes to rest in place', () => {
  const still = settle(150), thrown = settle(150, 2);
  expect(still[0]).toBe(150);
  expect(still.at(-1)).toBe(0);
  // It starts moving the way the finger did, eases into place and passes it by only a few px.
  expect(thrown[1]!).toBeGreaterThan(150);
  expect(Math.min(...still)).toBeGreaterThan(-150 * 0.05);
  expect(settleTime(still)).toBeLessThan(450);
  expect(settle(0)).toEqual([0]);
});
