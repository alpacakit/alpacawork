import { render as mount } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ReactNode } from "react";
import { useLeaveMotion } from "../src/lib/leave-motion";

function Surface({ arrival, children }: { arrival?: string; children?: ReactNode }) {
  const leaving = useLeaveMotion("dialog");
  return <div ref={leaving.ref} role="dialog" data-arrival={arrival}>
    {leaving.departure}<p>words</p>{children}
  </div>;
}

/** Renders, then starts the arrival each surface is drawn with, as the sheet would. */
function render(ui: ReactNode) {
  const view = mount(ui);
  // jsdom has no AnimationEvent, so the name is put on a plain one.
  const start = () => document.querySelectorAll("[data-arrival]").forEach(each => {
    each.dispatchEvent(Object.assign(new Event("animationstart"), { animationName: each.getAttribute("data-arrival") }));
  });
  start();
  return { rerender: (next: ReactNode) => { view.rerender(next); start(); } };
}

const pictures = () => document.querySelectorAll("[data-still-copy]");
// The picture is placed after the commit, and taken away once its motion ends.
const committed = () => Promise.resolve();
const animate = vi.fn();
let finish = () => {};

beforeEach(() => {
  animate.mockImplementation(() => ({ finished: new Promise<void>(resolve => { finish = resolve; }) }));
  HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
});
afterEach(() => {
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  animate.mockReset();
  document.body.replaceChildren();
});

test("a closed surface leaves a picture that is no dialog, goes back the way it came, and is taken away", async () => {
  const view = render(<Surface arrival="motion-rise" />);
  view.rerender(<></>);
  await committed();
  expect(pictures()).toHaveLength(1);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(animate.mock.calls[0]![0]).toEqual([{ opacity: 0, translate: "0 var(--motion-shift)" }]);
  finish();
  await vi.waitFor(() => expect(pictures()).toHaveLength(0));
});

test.each([
  ["that arrived without motion", <Surface />],
  ["with a video inside, which no picture holds", <Surface arrival="motion-rise"><video /></Surface>],
])("a surface %s goes at once", async (_, surface) => {
  const view = render(surface);
  view.rerender(<></>);
  await committed();
  expect(pictures()).toHaveLength(0);
});

test("a surface another of its kind takes the place of swaps at once", async () => {
  const view = render(<Surface key="first" arrival="motion-rise" />);
  await committed();
  view.rerender(<Surface key="second" arrival="motion-rise" />);
  await committed();
  expect(pictures()).toHaveLength(0);
});
