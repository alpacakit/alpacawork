import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { SwipeStamp, useSwipeAnswer } from '../src/features/reader/swipe-answer';
import { CardBehind } from '../src/features/reader/next-card';
import { flyAway } from '../src/features/reader/departure';
import { settle, settleTime } from '../src/lib/motion';
import { notifyManager } from '@tanstack/react-query';
import '../src/data/query-client';

const run = vi.fn(() => 'retired' as 'retained' | 'retired' | 'rejected');
function Swipe({ on = true, identity = 'one', more = true }: { on?: boolean; identity?: string; more?: boolean }) {
  const card = useRef<HTMLElement>(null), content = useRef<HTMLDivElement>(null), stamp = useRef<HTMLDivElement>(null);
  useSwipeAnswer(card, content, stamp, on, { more: () => more, answer: { kind: 'send', verb: 'Send', run }, hold: null }, identity);
  return <aside ref={card}><div ref={content} data-area><button>Question</button></div><SwipeStamp stamp={stamp} box="" right={{ kind: 'send', verb: 'Send' }} left={null} /></aside>;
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

test('what is read while the finger carries the card is drawn once the finger is still', () => {
  vi.useFakeTimers();
  render(<Swipe />);
  pointer('pointerdown', 50); pointer('pointermove', 210);
  const draw = vi.fn();
  notifyManager.schedule(draw);
  vi.advanceTimersByTime(100);
  expect(draw).not.toHaveBeenCalled();
  vi.advanceTimersByTime(100);
  expect(draw).toHaveBeenCalledOnce();
});

/** Past the frame that shows the card let go on its way, when it is answered. */
const drawn = () => act(() => new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve))));

test('a card let go to answer is on its way before it is answered, and is answered once however it is interrupted', async () => {
  const moved = vi.spyOn(Element.prototype, 'animate');
  const view = render(<Swipe />);
  pointer('pointerdown', 50); pointer('pointermove', 210); pointer('pointerup', 210);
  expect(moved.mock.contexts).toContain(document.querySelector('aside'));
  expect(run).not.toHaveBeenCalled();
  await drawn();
  expect(run).toHaveBeenCalledOnce();
  // Timed by the page from that frame, so what takes it over goes on from there, not from the start.
  expect((moved.mock.results[0]!.value as Animation).startTime).toBeTypeOf('number');
  for (const interrupt of [
    () => { vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden'); document.dispatchEvent(new Event('visibilitychange')); },
    () => window.dispatchEvent(new Event('pagehide')),
    () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })),
    () => view.rerender(<Swipe identity="two" />),
  ]) {
    run.mockClear();
    pointer('pointerdown', 50); pointer('pointermove', 210); pointer('pointerup', 210);
    act(() => { interrupt(); });
    expect(run).toHaveBeenCalledOnce();
    await drawn();
    expect(run).toHaveBeenCalledOnce();
  }
});

for (const admission of ['retained', 'retired'] as const)
test(`local ${admission} submission captures the release pose then cleans the live panel immediately`, async () => {
  let pose = '';
  run.mockImplementationOnce(() => { pose = document.querySelector('aside')!.style.transform; return admission; });
  const back = vi.spyOn(Element.prototype, 'animate');
  render(<Swipe />);
  pointer('pointerdown', 50); pointer('pointermove', 210); pointer('pointerup', 210);
  const set = back.mock.calls.length;
  await drawn();
  expect(run).toHaveBeenCalledOnce();
  expect(pose).toContain('translateX(160px)');
  const card = document.querySelector('aside')!;
  expect(card.style.transform).toBe('');
  expect(card.hasAttribute('data-carried')).toBe(false);
  // A card still on screen springs back; a retired one is its departure's to move.
  expect(back.mock.calls.length > set).toBe(admission !== 'retired');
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
    finished: new Promise(() => {}), pause() {}, play() {}, cancel() {} }) as unknown as Animation);
  flyAway('send', 'Sent', true);
  expect(document.querySelector('[data-flying-card]')).toBeTruthy();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(document.querySelector('[data-flying-card]')).toBeNull();
  expect(document.body.children).toHaveLength(1);
  card.remove();
});

test('hiding a flight removes it once and a hidden receipt creates no copy', () => {
  const card = document.createElement('aside'); card.dataset.readerMode = 'sheet'; document.body.append(card);
  vi.spyOn(Element.prototype, 'animate').mockImplementation(() => ({ startTime: null,
    finished: new Promise(() => {}), pause() {}, play() {}, cancel() {} }) as unknown as Animation);
  flyAway('send', 'Sent', true);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('pagehide'));
  expect(document.querySelector('[data-flying-card]')).toBeNull();
  expect(flyAway('send', 'Sent', true)).toBeNull();
  expect(document.body.children).toHaveLength(1);
  card.remove();
});

test('a flying card\'s copy stands among boxless ancestor shells in the body child it came from, survives its page going, carries the custom values that differ there, and takes the shells away with it', async () => {
  const style = document.createElement('style');
  style.textContent = `
    .still-copy-page { --text-xl: 20px; --ink: black; }
    [data-page] [data-still-copy-pane] [data-still-copy-center] .still-copy-card { --text-xl: 18px; --ink: black; }
  `;
  document.head.append(style);
  const root = document.createElement('div');
  root.className = 'still-copy-page';
  const page = document.createElement('div');
  page.setAttribute('data-page', '');
  page.id = 'page';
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
  root.append(page);
  document.body.append(root);
  vi.spyOn(Element.prototype, 'animate').mockImplementation(() => ({ startTime: null, playState: 'running',
    finished: Promise.resolve(), pause() {}, play() {}, cancel() {} }) as unknown as Animation);
  const flight = flyAway('send', 'Sent', true)!;
  const copy = root.querySelector<HTMLElement>('[data-flying-card]')!;
  expect(root.contains(copy)).toBe(true);
  expect(copy.parentElement).not.toBe(document.body);
  const shells: HTMLElement[] = [];
  for (let at = copy.parentElement; at && at !== root; at = at.parentElement) shells.push(at);
  expect(shells.map(shell => shell.tagName)).toEqual(['DIV', 'SECTION', 'DIV']);
  expect(shells.every(shell => shell.style.display === 'contents')).toBe(true);
  expect(shells[0]!.hasAttribute('data-still-copy-center')).toBe(true);
  expect(shells[1]!.hasAttribute('data-still-copy-pane')).toBe(true);
  expect(shells[2]!.hasAttribute('data-page')).toBe(true);
  expect(shells[0]!.hasAttribute('data-not-styled')).toBe(false);
  expect(shells[0]!.className).toBe('still-copy-center');
  expect(shells[0]!.style.color).toBe('red');
  expect(copy.style.getPropertyValue('--text-xl')).toBe('18px');
  expect(copy.style.getPropertyValue('--ink')).toBe('');
  // The page root replaced while the card flies does not take its copy away.
  page.remove();
  expect(root.contains(copy)).toBe(true);
  expect(copy.isConnected).toBe(true);
  flight.leave();
  await Promise.resolve();
  await Promise.resolve();
  for (const shell of shells) expect(root.contains(shell)).toBe(false);
  expect(root.contains(copy)).toBe(false);
  root.remove();
  style.remove();
});

test('a departing card that shows nothing at all leaves from opacity 0 rather than becoming opaque', () => {
  const card = document.createElement('aside');
  card.dataset.readerMode = 'sheet';
  card.style.opacity = '0';
  card.append(document.createElement('div'));
  document.body.append(card);
  vi.spyOn(Element.prototype, 'animate').mockImplementation(() => ({ finished: new Promise(() => {}), pause() {}, play() {}, cancel() {} }) as unknown as Animation);
  flyAway('send', 'Sent', true, { drawn: 0.5, whole: null });
  expect(document.querySelector<HTMLElement>('[data-flying-card]')!.style.opacity).toBe('0');
  window.dispatchEvent(new Event('pagehide'));
  card.remove();
});

const letGo = { drawn: 1, whole: 0 };
test.each([
  ['let go by a finger goes off a phone\'s screen itself, with no copy of it made', 'done', letGo, 390, 398],
  ['pressed leaves a phone\'s screen the way a swipe takes it', 'send', undefined, 390, 398],
  ['put on hold by a press leaves to the left, as its swipe does', 'hold', undefined, 390, -398],
  ['let go beside other panes fades as a copy where it is', 'done', letGo, 1440, null],
  ['pressed beside other panes fades as a copy where it is', 'done', undefined, 1440, null],
] as const)('a card %s', (_, answer, release, screen, to) => {
  vi.stubGlobal('innerWidth', screen);
  const card = document.createElement('aside'); card.dataset.readerMode = 'pane'; card.style.width = '390px';
  card.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 0 }) as DOMRect;
  document.body.append(card);
  onTestFinished(() => { card.remove(); vi.unstubAllGlobals(); });
  const crossing: [Element, unknown][] = [];
  vi.spyOn(Element.prototype, 'animate').mockImplementation(function (this: Element, frames) {
    const last = (frames as Keyframe[]).at(-1)!.transform;
    if (String(last).startsWith('translateX')) crossing.push([this, last]);
    return { startTime: null, finished: new Promise(() => {}), pause() {}, play() {}, cancel() {} } as unknown as Animation;
  });
  flyAway(answer, 'Answered', true, release);
  expect(!document.querySelector('[data-flying-card]')).toBe(to !== null);
  expect(crossing).toEqual(to === null ? [] : [[card, `translateX(${to}px)`]]);
});

test.each([['pressed', undefined], ['let go by a finger', { drawn: 1, whole: 0 }]])('an answer %s has the next card come only once its stamp has rested and that card is drawn', async (_, letGo) => {
  const card = document.createElement('aside'); card.dataset.readerMode = 'pane';
  document.body.append(card);
  onTestFinished(() => card.remove());
  const starts = new Map<string, number>(), held = new Set<Element>();
  vi.spyOn(Element.prototype, 'animate').mockImplementation(function (this: Element, frames, timing) {
    const last = Number((frames as Keyframe[]).at(-1)!.opacity), { delay } = timing as { delay: number };
    if (this === card && last === 1) starts.set('next', delay);
    if (this.matches('[data-stamp]') && last === 0) starts.set('stamp', delay);
    const element = this;
    return { startTime: null, finished: new Promise(() => {}), pause() { held.add(element); }, play() { held.delete(element); }, cancel() {} } as unknown as Animation;
  });
  flyAway('done', 'Done', true, letGo);
  // What uncovers the next card does not run before that is drawn, however long the drawing takes.
  expect(held.size).toBeGreaterThan(0);
  await vi.waitFor(() => expect(starts.has('next')).toBe(true));
  expect(starts.get('next')!).toBeGreaterThanOrEqual(starts.get('stamp')!);
  await vi.waitFor(() => expect(held.size).toBe(0));
});

test('a press while the stamp stands sends it off, and does not bring back the move that carried the answered card away', async () => {
  vi.stubGlobal('innerWidth', 390);
  const card = document.createElement('aside'); card.dataset.readerMode = 'pane'; card.style.width = '390px';
  document.body.append(card);
  onTestFinished(() => { card.remove(); vi.unstubAllGlobals(); });
  // As in a browser, a cancelled animation plays again once it is given a time.
  const carrying = new Set<object>();
  vi.spyOn(Element.prototype, 'animate').mockImplementation(function (this: Element, frames) {
    const carries = this === card && (frames as Keyframe[]).some(frame => String(frame.transform).startsWith('translateX'));
    let time: number | null = 0;
    const animation = { startTime: null, finished: new Promise(() => {}), pause() {}, play() {},
      cancel() { time = null; carrying.delete(animation); },
      get currentTime() { return time; }, set currentTime(to) { time = to; if (carries) carrying.add(animation); } };
    if (carries) carrying.add(animation);
    return animation as unknown as Animation;
  });
  const flight = flyAway('done', 'Done', true, { drawn: 1, whole: 0 })!;
  expect(carrying.size).toBe(1);
  flight.leave();
  expect(carrying.size).toBe(0);
});

test.each([['another card', true], ['the end when it is the last', false]])('a carried card hides what is behind it, which looks like %s', (_, more) => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390);
  // Beside other panes the reader has no ground of its own: the pane's is seen through it.
  const view = render(<div style={{ backgroundColor: 'rgb(250, 250, 250)' }}><CardBehind /><Swipe more={more} /></div>);
  const card = view.container.querySelector('aside')!, behind = view.container.querySelector<HTMLElement>('[data-card-behind]')!;
  pointer('pointerdown', 50); pointer('pointermove', 150);
  expect(behind.hidden).toBe(false);
  expect([...behind.querySelectorAll<HTMLElement>('[data-next-shapes]')].filter(each => !each.hidden).map(each => each.dataset.nextShapes)).toEqual([more ? 'card' : 'answered']);
  expect(card.style.backgroundColor).toBe('rgb(250, 250, 250)');
  // Turned away from, it is as it was.
  view.unmount();
  expect(card.style.backgroundColor).toBe('');
});

test('a card caught on its way back goes on from where it is, and only the finger\'s own way decides', async () => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390); // the line at 150px
  render(<Swipe />);
  pointer('pointerdown', 50); pointer('pointermove', 210); pointer('pointercancel', 210);
  // Caught at once, it is still where it was let go (the stand-in animation has not moved it).
  pointer('pointerdown', 100); pointer('pointermove', 115);
  expect(document.querySelector('aside')!.style.transform).toContain('translateX(175px)');
  // 20px of the finger, flicked or not, is short of answering, though the card is drawn past the line.
  pointer('pointermove', 120); pointer('pointerup', 120);
  await drawn();
  expect(run).not.toHaveBeenCalled();
});

for (const [name, to, answers] of [
  ['held at the line', [210, 210], true],
  ['short of the line', [180, 180], false],
  ['back a little from the line', [210, 206], true],
  ['back further from the line', [210, 180], false],
] as const) test(`a finger let go ${name} ${answers ? 'answers' : 'takes nothing'}`, async () => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390); // the line at 150px
  render(<Swipe />);
  pointer('pointerdown', 50); for (const x of to) pointer('pointermove', x);
  pointerClock += 400; // Held still before it is let go.
  pointer('pointerup', to[1]);
  await drawn();
  expect(run).toHaveBeenCalledTimes(answers ? 1 : 0);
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

test('the veil is handed back to its style once a pull is over', () => {
  const view = render(<Swipe />);
  const veil = document.querySelector<HTMLElement>('[data-swipe-veil]')!;
  pointer('pointerdown', 50); pointer('pointermove', 210);
  expect(Number(veil.style.opacity)).toBeGreaterThan(0);
  view.rerender(<Swipe identity="two" />);
  expect(veil.style.opacity).toBe('');
});
