import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Button } from "../src/components/ui/button";
import { Words } from "../src/components/ui/words";

afterEach(cleanup);

it("a button writes text that stands together as one run of Words, and leaves its elements as they are", () => {
  const { container } = render(<Button><i />{"残り"}{3}<b>x</b></Button>);
  const [icon, words, own] = container.querySelector("button")!.children;
  expect(icon!.outerHTML).toBe("<i></i>");
  expect(words!.outerHTML).toBe(render(<Words>残り3</Words>).container.innerHTML);
  expect(own!.outerHTML).toBe("<b>x</b>");
});

it("words centre on Han characters and kana only where they have some", () => {
  const boxed = (words: string) => render(<Words>{words}</Words>).container.firstElementChild!.classList;
  expect(boxed("T2")).toContain("line-room");
  for (const words of ["T2 を開く", "変更", "カナ"]) expect(boxed(words)).toContain("line-room-han");
});
