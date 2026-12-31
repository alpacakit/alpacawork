import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// The compositor, as the page sees it: a flight moves on the timeline whether or not the page gets a frame, and holds
// its last pose. Frames come only when the test gives them.
type Flight = { on: Element; poses: Keyframe[]; span: number; startTime: number | null; live: boolean };
let flights: Flight[], frames: Map<number, FrameRequestCallback>, now: number, ids: number;

const button = document.createElement('button'), input = document.createElement('div');
const animate = Element.prototype.animate;
const place = (element: Element, left: number, top: number) => { element.getBoundingClientRect = () => new DOMRect(left, top, 100, 20); };

beforeEach(() => {
  vi.resetModules();
  flights = []; frames = new Map(); now = 1000; ids = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++ids, callback); return ids; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  Object.defineProperty(document, 'timeline', { configurable: true, value: { get currentTime() { return now; } } });
  Element.prototype.animate = function (this: Element, poses: Keyframe[], { duration }: KeyframeAnimationOptions) {
    const flight = { on: this, poses, span: Number(duration), startTime: null as number | null, live: true };
    flights.push(flight);
    return Object.assign(flight, { pause() {}, cancel() { flight.live = false; } }) as unknown as Animation;
  } as typeof Element.prototype.animate;
  input.dataset.labelEditor = '';
  input.innerHTML = '<span data-answer-task="T1" data-answer-question="Q1" data-answer-n="1" data-answer-answer="Option1"><span class="label-line"><span data-label-face>Option1</span></span></span>';
  document.body.append(button, input);
  place(button, 600, 100); place(input.querySelector('[data-label-face]')!, 100, 600);
});
afterEach(() => { cleanup(); button.remove(); input.remove(); Element.prototype.animate = animate; vi.unstubAllGlobals(); Reflect.deleteProperty(document, 'timeline'); });

const frame = (wait = 1000 / 60) => { now += wait; const due = [...frames.values()]; frames.clear(); for (const callback of due) callback(now); };
const shape = () => document.querySelector('[data-cue-copy]');
/** Where the compositor shows the shape at this moment: 0 on the pressed choice, 1 on the chip. */
const shown = () => {
  const { poses, span, startTime } = flights.find(flight => flight.live && flight.on === shape())!;
  const at = startTime === null ? 0 : Math.min(1, Math.max(0, (now - startTime) / span)) * (poses.length - 1);
  return (650 - Number(/translate\((.*?)px/.exec(String(poses[Math.floor(at)]!.transform))![1])) / 500;
};
async function reader() {
  const { useCueAnswer } = await import('../src/features/reader/answer-cue');
  let press!: ReturnType<typeof useCueAnswer>;
  function Reader() { press = useCueAnswer(false); return null; }
  render(<Reader />);
  return () => { press({ button, task: 'T1', question: 'Q1', n: '1', answer: 'Option1', adds: true }); frame(); };
}
const land = () => { let count = 0; while (shape() && count < 200) { frame(); count++; } return count; };

it("a page's first flight waits through a screen that stops, and goes on from there without going back", async () => {
  const press = await reader();
  press(); frame(); frame();
  now += 600;
  const waiting = shown();
  expect(waiting).toBeLessThan(0.2);
  let last = waiting;
  for (let i = 0; i < 10; i++) { frame(i ? undefined : 0); expect(shown()).toBeGreaterThanOrEqual(last); last = shown(); }
  expect(last).toBeLessThan(0.9);
  expect(land()).toBeGreaterThan(5);
});

it('a first flight on a steady screen lands as soon as a later one', async () => {
  const press = await reader();
  press(); const first = land();
  expect(first).toBeGreaterThan(20);
  press(); expect(Math.abs(land() - first)).toBeLessThanOrEqual(1);
});

it('a later flight is moved on by the compositor while the page is busy', async () => {
  const press = await reader();
  press(); land();
  press(); frame(); frame();
  const before = shown();
  now += 300;
  expect(shown()).toBeGreaterThan(before + 0.3);
});
