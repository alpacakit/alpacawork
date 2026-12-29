import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MediaRange } from "../src/features/reader/MediaRange";

type Run = { currentTime: number; playbackRate: number; cancel: () => void; updatePlaybackRate: (rate: number) => void };
const proto = Element.prototype as unknown as { animate?: unknown };
const had = proto.animate;
afterEach(() => { cleanup(); proto.animate = had; });

test("a playing video's bar runs on between the times told, from where it stood, and stands still when it stops", () => {
  const runs: Run[] = [];
  const cancel = vi.fn();
  proto.animate = () => { const run: Run = { currentTime: 0, playbackRate: 1, cancel, updatePlaybackRate: rate => { run.playbackRate = rate; } }; runs.push(run); return run; };
  const bar = (value: number, pace: number) => <MediaRange aria-label="seek" value={value} max={10} pace={pace} readOnly />;
  const view = render(bar(0.3, 0));
  expect(runs).toHaveLength(0);
  view.rerender(bar(0.3, 2));
  expect(runs.map(run => [run.currentTime, run.playbackRate])).toEqual([[300, 2], [300, 2]]);
  // A little behind the video, it hurries instead of jumping.
  runs.forEach(run => { run.currentTime = 700; });
  view.rerender(bar(0.8, 2));
  expect(runs.map(run => [run.currentTime, run.playbackRate > 2 && run.playbackRate < 2.2])).toEqual([[700, true], [700, true]]);
  // Left far behind (the PC slept), it goes there at once.
  view.rerender(bar(6, 2));
  expect(runs.map(run => [run.currentTime, run.playbackRate])).toEqual([[6000, 2], [6000, 2]]);
  view.rerender(bar(6, 0));
  expect(runs).toHaveLength(2);
  expect(cancel).toHaveBeenCalledTimes(2);
});
