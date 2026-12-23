import { act, render } from "@testing-library/react";
import { expect, test } from "vitest";
import { Swap } from "@/components/ui/swap";
import { readWords } from "./read-words";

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
  // Said only while the first is going: what comes is the latest, and the first is still what goes.
  rerender(<Swap name="wait">Waiting</Swap>);
  rerender(<Swap name="read">Reading 2s</Swap>);
  expect(line.textContent).toBe("Command 1sReading 2s");
  await act(async () => {});
  expect(line.textContent).toBe("Reading 2s");
  // Nothing more to say leaves the place empty.
  rerender(<Swap name="">{null}</Swap>);
  await act(async () => {});
  expect(line.childNodes).toHaveLength(0);
});
