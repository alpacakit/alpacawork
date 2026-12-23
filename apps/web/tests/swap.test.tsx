import { act, render, renderHook } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import { Swap } from "@/components/ui/swap";
import { useOneAtATime } from "@/lib/motion";
import { readWords } from "./read-words";
import { stillScreen } from "./still-screen";

test("a place in a line says only what stands there now, and what it said before is gone once it has left", async () => {
  const { container, rerender } = render(<Swap name="command">Command 1s</Swap>);
  const line = container.firstElementChild!, words = line.firstElementChild;
  // The same thing said on: it updates where it stands.
  rerender(<Swap name="command">Command 2s</Swap>);
  expect(line.children).toHaveLength(1);
  expect(line.firstElementChild).toBe(words);
  // Another: the first leaves, for the eye alone, while the next stands in its place.
  rerender(<Swap name="read">Reading 2s</Swap>);
  expect(line.textContent).toContain("Command");
  expect(readWords(line)).toBe("Reading 2s");
  // Another while the first is still going: each goes as it stood, the one that stood last as the same element.
  const reading = line.lastElementChild;
  rerender(<Swap name="wait">Waiting</Swap>);
  expect([...line.children].map(readWords)).toEqual(["Command 2s", "Reading 2s", "Waiting"]);
  expect(line.children[1]).toBe(reading);
  await act(async () => {});
  expect(line.textContent).toBe("Waiting");
  // Nothing more to say leaves the place empty.
  rerender(<Swap name="">{null}</Swap>);
  await act(async () => {});
  expect(line.childNodes).toHaveLength(0);
});

test("a line turns to one thing at a time: what only passes by is not said, and what stays is said once the line is done turning", () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const { result, rerender } = renderHook(({ said }) => useOneAtATime(said, said.split(" ")[0]!), { initialProps: { said: "soon" } });
  const say = (said: string, ms: number) => { rerender({ said }); act(() => { vi.advanceTimersByTime(ms); }); return result.current; };
  expect(say("queued", 50)).toBe("soon");
  expect(say("sending", 119)).toBe("soon");
  expect(say("sending", 1)).toBe("sending");
  // Still turning to that: the next waits for its end.
  expect(say("command 1s", 200)).toBe("sending");
  expect(say("command 2s", 220)).toBe("command 2s");
  expect(say("command 3s", 0)).toBe("command 3s");
});

test("less motion asked for: what comes in fades in once, with no brighter copy over it", () => {
  stillScreen();
  const animate = Element.prototype.animate;
  Element.prototype.animate = () => ({ finished: new Promise(() => {}), cancel() {} }) as unknown as Animation;
  onTestFinished(() => { Element.prototype.animate = animate; });
  const { container, rerender } = render(<Swap name="command">Command</Swap>);
  rerender(<Swap name="read">Reading</Swap>);
  expect(container.textContent).toBe("CommandReading");
});
