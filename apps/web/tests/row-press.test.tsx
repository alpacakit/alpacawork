import { fireEvent, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { usePhoneTouchPress } from "../src/features/shell/phone-touch-press";
import { pressOpensRow } from "../src/features/tree/row-press";

test("a press opens a list row's task on its title and its other words, not on its own controls or outside it", () => {
  document.body.innerHTML = `<div data-row-label><button data-read><span id="title">T1</span></button>
    <span id="speed"><svg><rect id="bar"/></svg></span><button id="time">2h</button></div><p id="away">x</p>`;
  const at = (id: string) => document.getElementById(id)!;
  expect([at("title"), at("speed"), at("bar")].map(pressOpensRow)).toEqual([true, true, true]);
  expect([at("time"), at("away")].map(pressOpensRow)).toEqual([false, false]);
});

test("a touched row looks pressed only while the finger stays on the spot", () => {
  document.body.innerHTML = `<div data-inbox-list><ul><li data-row="T1">T1</li></ul></div>`;
  const hook = renderHook(() => usePhoneTouchPress({ current: document.body }));
  const row = document.querySelector("li")!;
  const finger = { pointerId: 1, pointerType: "touch", isPrimary: true, clientX: 100 };
  fireEvent.pointerDown(row, { ...finger, clientY: 100 });
  fireEvent.pointerMove(row, { ...finger, clientY: 104 });
  expect(row.hasAttribute("data-touch-press")).toBe(true);
  fireEvent.pointerMove(row, { ...finger, clientY: 130 });
  expect(row.hasAttribute("data-touch-press")).toBe(false);
  hook.unmount();
});
