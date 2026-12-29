import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { TaskLine } from "@/features/inbox/TaskLine";
import { inboxTip, tipKey, titleTipPlace, TooltipLayer, TooltipProvider } from "@/features/inbox/ui/tooltip";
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

  // Focus a closing surface gives back after Escape brings no tip; walking to it again does.
  fireEvent.focusOut(pinBtn);
  fireEvent.focusIn(pinBtn);
  expect(tipEl()).toBeNull();

  // Removing the anchored element while its tooltip is visible dismisses the tooltip.
  fireEvent.keyDown(document, { key: "Tab" });
  fireEvent.focusOut(pinBtn);
  fireEvent.focusIn(pinBtn);
  expect(tipEl()?.textContent).toBe("Pin rail");
  await act(async () => {
    pinBtn.remove();
    await Promise.resolve();
  });
  expect(tipEl()).toBeNull();
});

test("shows matching native title only when text is truncated (without aria-describedby) and closes on window resize", () => {
  vi.useFakeTimers();
  const view = render(
    <TooltipProvider>
      <h1 data-fit title="All projects">
        <button type="button">
          <span data-fit-text style={{ overflowX: "clip" }}>All projects</span>
        </button>
      </h1>
      <h1 data-cut title="Very long project name">
        <button type="button">
          <span data-cut-text style={{ overflowX: "clip" }}>Very long project name</span>
        </button>
      </h1>
      <button type="button" title="Close panel">
        <span className="sr-only">Close panel</span>
        <svg aria-hidden="true"><title>Close panel</title></svg>
      </button>
    </TooltipProvider>,
  );

  const fitHeading = view.container.querySelector<HTMLElement>("[data-fit]")!;
  const fitText = view.container.querySelector<HTMLElement>("[data-fit-text]")!;
  const cutHeading = view.container.querySelector<HTMLElement>("[data-cut]")!;
  const cutText = view.container.querySelector<HTMLElement>("[data-cut-text]")!;
  Object.defineProperty(fitText, "clientWidth", { value: 120, configurable: true });
  Object.defineProperty(fitText, "scrollWidth", { value: 120, configurable: true });
  Object.defineProperty(cutText, "clientWidth", { value: 80, configurable: true });
  Object.defineProperty(cutText, "scrollWidth", { value: 240, configurable: true });

  const tipEl = () => document.querySelector<HTMLElement>('[role="tooltip"][data-inbox-tooltip]');
  const fitBtn = view.getByRole("button", { name: "All projects" });
  const cutBtn = view.getByRole("button", { name: "Very long project name" });
  const iconBtn = view.getByRole("button", { name: "Close panel" });

  // Uncut name: no tooltip is drawn, browser native title is suppressed while held, and restored on leave.
  fireEvent.pointerOver(fitBtn, { pointerType: "mouse" });
  expect(fitHeading.getAttribute("title")).toBe("");
  act(() => { vi.advanceTimersByTime(600); });
  expect(tipEl()).toBeNull();
  expect(fitHeading.getAttribute("aria-describedby")).toBeNull();
  fireEvent.pointerOver(document.body, { pointerType: "mouse" });
  expect(fitHeading.getAttribute("title")).toBe("All projects");

  // Truncated name: full text appears in the shared tooltip without aria-describedby, and native title stays suppressed.
  fireEvent.pointerOver(cutBtn, { pointerType: "mouse" });
  expect(cutHeading.getAttribute("title")).toBe("");
  act(() => { vi.advanceTimersByTime(600); });
  expect(tipEl()?.textContent).toBe("Very long project name");
  expect(cutHeading.getAttribute("aria-describedby")).toBeNull();
  fireEvent(window, new Event("resize"));
  expect(tipEl()).toBeNull();
  fireEvent.pointerOver(document.body, { pointerType: "mouse" });
  expect(cutHeading.getAttribute("title")).toBe("Very long project name");

  // Keyboard focus: uncut name stays quiet; icon-only button shows with aria-describedby and closes on window resize.
  document.documentElement.dataset.input = "keyboard";
  fireEvent.focusIn(fitBtn);
  expect(tipEl()).toBeNull();
  fireEvent.focusOut(fitBtn);
  fireEvent.focusIn(iconBtn);
  const iconTip = tipEl();
  expect(iconTip?.textContent).toBe("Close panel");
  expect(iconBtn.getAttribute("aria-describedby")).toBe(iconTip?.id);
  fireEvent(window, new Event("resize"));
  expect(tipEl()).toBeNull();
});

test("a native title stays off the browser until the pointer leaves, whatever ends the tip meanwhile", async () => {
  vi.useFakeTimers();
  const view = render(
    <TooltipProvider>
      <button type="button" title="Plan limits">limits</button>
      <button type="button" title="Refresh">refresh</button>
      <button type="button">save</button>
    </TooltipProvider>,
  );
  const [limits, refresh, save] = view.getAllByRole("button") as [HTMLElement, HTMLElement, HTMLElement];
  const tipText = () => document.querySelector("[data-inbox-tooltip]")?.textContent ?? null;
  const point = (at: Element) => fireEvent.pointerOver(at, { pointerType: "mouse" });

  // A press opens a panel that takes the focus, and the keyboard walks on in it.
  point(limits);
  act(() => { vi.advanceTimersByTime(600); });
  expect(tipText()).toBe("Plan limits");
  fireEvent.pointerDown(limits);
  fireEvent.focusIn(limits);
  fireEvent.focusOut(limits);
  expect(limits.getAttribute("title")).toBe("");
  document.documentElement.dataset.input = "keyboard";
  fireEvent.keyDown(document, { key: "Tab" });
  fireEvent.focusIn(refresh);
  expect(tipText()).toBe("Refresh");
  expect(limits.getAttribute("title")).toBe("");
  fireEvent.focusOut(refresh);
  expect(tipText()).toBeNull();
  expect(refresh.getAttribute("title")).toBe("Refresh");
  expect(limits.getAttribute("title")).toBe("");

  // Another window comes forward.
  fireEvent.blur(window);
  expect(limits.getAttribute("title")).toBe("");
  point(document.body);
  expect(limits.getAttribute("title")).toBe("Plan limits");

  // A title that arrives under the resting pointer is taken at its next move.
  point(save);
  save.setAttribute("title", "Nothing to save");
  fireEvent.pointerMove(save, { pointerType: "mouse" });
  expect(save.getAttribute("title")).toBe("");
  act(() => { vi.advanceTimersByTime(600); });
  expect(tipText()).toBe("Nothing to save");
  // One that changes while held is followed, and is the one given back.
  await act(async () => { save.setAttribute("title", "Saved"); await Promise.resolve(); });
  expect(tipText()).toBe("Saved");
  expect(save.getAttribute("title")).toBe("");
  point(document.body);
  expect(save.getAttribute("title")).toBe("Saved");
});

test("the keyboard's tip outlasts a small move of a resting pointer, and its element going leaves the pointer's title held", async () => {
  vi.useFakeTimers();
  const view = render(
    <TooltipProvider>
      <button type="button" title="Plan limits">limits</button>
      <div><button type="button" title="Refresh">refresh</button></div>
    </TooltipProvider>,
  );
  const [limits, refresh] = view.getAllByRole("button") as [HTMLElement, HTMLElement];
  const tipText = () => document.querySelector("[data-inbox-tooltip]")?.textContent ?? null;
  document.documentElement.dataset.input = "keyboard";
  fireEvent.focusIn(refresh);
  fireEvent.pointerMove(document.body, { pointerType: "mouse" });
  expect(tipText()).toBe("Refresh");
  fireEvent.pointerOver(document.body, { pointerType: "mouse" });
  expect(tipText()).toBeNull();

  fireEvent.pointerOver(limits, { pointerType: "mouse" });
  fireEvent.focusIn(refresh);
  expect(tipText()).toBe("Refresh");
  await act(async () => { refresh.remove(); await Promise.resolve(); });
  expect(tipText()).toBeNull();
  expect(limits.getAttribute("title")).toBe("");
});

test("a window of its own has its own tooltip layer", () => {
  vi.useFakeTimers();
  const frame = document.body.appendChild(document.createElement("iframe"));
  const page = frame.contentDocument!;
  const view = render(<TooltipLayer page={page} />);
  try {
    page.body.innerHTML = '<button title="Attach"><span class="sr-only">Attach</span></button>';
    const button = page.querySelector("button")!;
    fireEvent.pointerOver(button, { pointerType: "mouse" });
    expect(button.getAttribute("title")).toBe("");
    act(() => { vi.advanceTimersByTime(600); });
    expect(page.querySelector("[data-inbox-tooltip]")?.textContent).toBe("Attach");
    expect(document.querySelector("[data-inbox-tooltip]")).toBeNull();
  } finally {
    view.unmount();
    frame.remove();
  }
});

test("a tip ends with its element's key, from a native title and from inboxTip alike", async () => {
  vi.useFakeTimers();
  const view = render(<TooltipProvider>
    <button type="button" aria-label="Back" title="Back" {...tipKey("⌘[")} />
    <button type="button" aria-label="Close tab" {...inboxTip("Close tab")} {...tipKey("⌘W")} />
    <button type="button" aria-label="Plain" title="Plain" />
  </TooltipProvider>);
  const said = (name: string) => {
    fireEvent.pointerOver(view.getByRole("button", { name }), { pointerType: "mouse" });
    act(() => { vi.advanceTimersByTime(600); });
    const tip = document.querySelector("[data-inbox-tooltip]");
    return [tip?.textContent, tip?.querySelector("kbd")?.textContent];
  };
  expect(said("Back")).toEqual(["Back ⌘[", "⌘["]);
  expect(said("Close tab")).toEqual(["Close tab ⌘W", "⌘W"]);
  expect(said("Plain")).toEqual(["Plain", undefined]);

  // A tab that is no longer the one shown stops naming the key, the pointer still on its button.
  const close = view.getByRole("button", { name: "Close tab" });
  said("Close tab");
  await act(async () => { close.removeAttribute("data-inbox-tip-key"); await Promise.resolve(); });
  expect(document.querySelector("[data-inbox-tooltip]")?.textContent).toBe("Close tab");
});
