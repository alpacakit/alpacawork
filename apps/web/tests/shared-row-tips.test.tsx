import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { TaskLine } from "@/features/inbox/TaskLine";
import { inboxTip, titleTipPlace, TooltipProvider } from "@/features/inbox/ui/tooltip";
import { startI18n } from "@alpacawork/i18n";

beforeAll(() => startI18n());
afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.input;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("one shared tooltip layer shows tips for rows and buttons", async () => {
  vi.useFakeTimers();
  const task = { id: "T42", title: "Shared tip row", state: "doing" as const, ball: null, rowFacts: null };
  const view = render(
    <TooltipProvider>
      <div data-host>
        <TaskLine task={task} />
        <button type="button" aria-describedby="keep-me" {...inboxTip("Pin rail", "right")}>
          pin
        </button>
      </div>
    </TooltipProvider>,
  );

  const tipEl = () => document.querySelector<HTMLElement>('[role="tooltip"][data-inbox-tooltip]');
  const rowTipAnchor = view.container.querySelector<HTMLElement>("[data-inbox-tip]")!;
  const pinBtn = view.getByRole("button", { name: "pin" });

  // Hover waits 600ms before showing, then links aria-describedby.
  fireEvent.pointerOver(rowTipAnchor, { pointerType: "mouse" });
  act(() => { vi.advanceTimersByTime(599); });
  expect(tipEl()).toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  const shown = tipEl();
  expect(shown?.textContent).toBe(rowTipAnchor.getAttribute("data-inbox-tip"));
  expect(rowTipAnchor.getAttribute("aria-describedby")).toBe(shown?.id);

  // Moving to another data-inbox-tip element shows immediately (skip delay) and preserves existing aria-describedby.
  fireEvent.pointerOver(pinBtn, { pointerType: "mouse" });
  const pinTip = tipEl();
  expect(pinTip?.textContent).toBe("Pin rail");
  expect(pinBtn.getAttribute("aria-describedby")).toBe(`keep-me ${pinTip?.id}`);
  expect(rowTipAnchor.getAttribute("aria-describedby")).toBeNull();

  // Four-side placement places right-side tips beside the anchor and flips when no room remains.
  expect(titleTipPlace({ left: 8, top: 100, bottom: 132, width: 36 }, 100, 26, { width: 1440, height: 900 }, "right")).toEqual({ left: 50, top: 103 });
  expect(titleTipPlace({ left: 1380, top: 100, bottom: 132, width: 36 }, 100, 26, { width: 1440, height: 900 }, "right")).toEqual({ left: 1274, top: 103 });
  expect(titleTipPlace({ left: 1380, top: 100, bottom: 132, width: 36 }, 100, 26, { width: 1440, height: 900 }, "left")).toEqual({ left: 1274, top: 103 });

  // Pointer leave restores existing aria-describedby cleanly.
  fireEvent.pointerOver(document.body, { pointerType: "mouse" });
  expect(tipEl()).toBeNull();
  expect(pinBtn.getAttribute("aria-describedby")).toBe("keep-me");

  // Keyboard focus shows immediately and Escape hides it.
  document.documentElement.dataset.input = "keyboard";
  fireEvent.focusIn(pinBtn);
  expect(tipEl()?.textContent).toBe("Pin rail");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(tipEl()).toBeNull();

  // Removing the anchored element while its tooltip is visible dismisses the tooltip.
  fireEvent.focusOut(pinBtn);
  fireEvent.focusIn(pinBtn);
  expect(tipEl()?.textContent).toBe("Pin rail");
  await act(async () => {
    pinBtn.remove();
    await Promise.resolve();
  });
  expect(tipEl()).toBeNull();
});

test("skips a native title that repeats visible text and closes an open tooltip on window resize", () => {
  vi.useFakeTimers();
  const view = render(
    <TooltipProvider>
      <h1 title="All projects">
        <button type="button">
          <span>All projects</span>
        </button>
      </h1>
      <button type="button" title="Close panel">
        <span className="sr-only">Close panel</span>
        <svg aria-hidden="true"><title>Close panel</title></svg>
      </button>
    </TooltipProvider>,
  );

  const tipEl = () => document.querySelector<HTMLElement>('[role="tooltip"][data-inbox-tooltip]');
  const headingBtn = view.getByRole("button", { name: "All projects" });
  const iconBtn = view.getByRole("button", { name: "Close panel" });

  // A title that matches the element's visible text shows no tooltip on hover or keyboard focus.
  fireEvent.pointerOver(headingBtn, { pointerType: "mouse" });
  act(() => { vi.advanceTimersByTime(600); });
  expect(tipEl()).toBeNull();
  document.documentElement.dataset.input = "keyboard";
  fireEvent.focusIn(headingBtn);
  expect(tipEl()).toBeNull();

  // An icon-only button whose visible text is empty still shows its title, and window resize closes it.
  fireEvent.focusIn(iconBtn);
  expect(tipEl()?.textContent).toBe("Close panel");
  fireEvent(window, new Event("resize"));
  expect(tipEl()).toBeNull();
});
