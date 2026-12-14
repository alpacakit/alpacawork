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

test("shared tooltip layer drives data-inbox-tip rows and buttons without body subtree observation", async () => {
  vi.useFakeTimers();
  const observeSpy = vi.spyOn(MutationObserver.prototype, "observe");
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

  // Row carries plain data attribute rather than Radix Tooltip trigger state.
  expect(rowTipAnchor).toBeTruthy();
  expect(rowTipAnchor.getAttribute("data-state")).toBeNull();

  // Hover waits 600ms before showing, then links aria-describedby and never observes body subtree.
  fireEvent.pointerOver(rowTipAnchor, { pointerType: "mouse" });
  act(() => { vi.advanceTimersByTime(599); });
  expect(tipEl()).toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  const shown = tipEl();
  expect(shown?.textContent).toBe(rowTipAnchor.getAttribute("data-inbox-tip"));
  expect(rowTipAnchor.getAttribute("aria-describedby")).toBe(shown?.id);

  const bodySubtreeCalls = observeSpy.mock.calls.filter(
    ([target, opts]) => target === document.body && Boolean((opts as MutationObserverInit | undefined)?.subtree),
  );
  expect(bodySubtreeCalls).toHaveLength(0);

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
