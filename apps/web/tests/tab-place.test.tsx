import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useTabWaited } from "@/components/ui/loadable";
import { TabPlace } from "@/features/inbox/TaskTabs";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const place = (id: string, drawable: boolean, within = "T1") =>
  <TabPlace id={id} within={within} drawable={drawable}><p>{`${id} ${drawable ? "whole" : "wait"}`}</p></TabPlace>;

test("a tab's place keeps the tab it was on until the next one can be drawn, and gives way to its wait only when that is long", () => {
  const { container, rerender } = render(place("report", true));
  rerender(place("check", false));
  act(() => { vi.advanceTimersByTime(600); });
  expect(container.textContent).toBe("report whole");
  rerender(place("check", true));
  expect(container.textContent).toBe("check whole");
  // What a drawn tab reads again is its own to show.
  rerender(place("check", false));
  expect(container.textContent).toBe("check wait");

  rerender(place("slow", false));
  act(() => { vi.advanceTimersByTime(3_000); });
  expect(container.textContent).toBe("slow wait");
});

test("a tab of another task is never kept", () => {
  const { container, rerender } = render(place("report", true));
  rerender(place("check", false, "T2"));
  expect(container.textContent).toBe("check wait");
});

test("what comes later into an opening waits only for the rest of that opening's wait", () => {
  const Part = () => <p>{useTabWaited(true) ? "as it is" : "wait"}</p>;
  const opening = (read: boolean) => <TabPlace id="check" within="T1" drawable={false}>{read && <Part />}</TabPlace>;
  const { container, rerender } = render(opening(false));
  act(() => { vi.advanceTimersByTime(600); });
  rerender(opening(true));
  expect(container.textContent).toBe("wait");
  act(() => { vi.advanceTimersByTime(100); });
  expect(container.textContent).toBe("as it is");
});
