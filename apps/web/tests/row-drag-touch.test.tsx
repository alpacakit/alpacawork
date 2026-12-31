import { expect, test } from "vitest";
import { useRef } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { useRowDrag } from "../src/lib/row-drag";

test("a finger that came down on the handle's icon still drags the row once the handle takes it", () => {
  const drops: [string, number][] = [];
  function List() {
    const list = useRef<HTMLUListElement>(null);
    const drag = useRowDrag(list, (id, to) => drops.push([id, to]));
    return <ul ref={list}>{["a", "b"].map((id, index) =>
      <li key={id} {...drag.row(id, index)}><button type="button" {...drag.handle(id, index)}><i data-testid={id} /></button></li>)}</ul>;
  }
  const view = render(<List />);
  const rows = [...view.container.querySelectorAll("li")];
  rows.forEach((row, index) => { row.getBoundingClientRect = () => new DOMRect(0, index * 40, 100, 40); });
  const icon = view.getByTestId("b"), handle = icon.parentElement!;
  handle.setPointerCapture = () => {}; handle.hasPointerCapture = () => true; handle.releasePointerCapture = () => {};
  const at = (type: string, target: Element, clientY: number) => act(() => { target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, button: 0, clientY })); });
  fireEvent.pointerDown(icon, { pointerId: 1, isPrimary: true, button: 0, clientY: 60 });
  at("pointermove", icon, 50);
  at("lostpointercapture", icon, 50);
  at("pointermove", handle, 5);
  expect(rows[1]!.hasAttribute("data-dragged")).toBe(true);
  at("pointerup", handle, 5);
  expect(drops).toEqual([["b", 0]]);
});
